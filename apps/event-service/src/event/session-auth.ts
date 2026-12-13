import type { portalRoles } from "./portal-roles.ts";
import type { AvatarLook } from "@geekykey/handoff";
import { eq } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import type { Db } from "../db/pool.ts";
import { log } from "../lib/log.ts";
import { hasName } from "./display-names.ts";
import { userKinds, users } from "./schema.ts";
import type { UserLimit } from "./user-limit.ts";

export const SESSION_COOKIE = "event_session";

/**
 * One event day. Long enough that nobody is signed out mid-event, short enough
 * that a shared organiser laptop does not stay signed in overnight.
 */
export const SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;

export type Role = "participant" | "organizer" | "volunteer";

export interface SessionUser {
  id: string;
  displayName: string;
  /** False while the user has the default name (display-names.ts). */
  hasName: boolean;
  role: Role;
  /** The first kind the GeekyKey Service gave with them (user-kinds.ts), or null for none yet. */
  kind: string | null;
  /** What the user wrote about themselves (profiles.ts), or null for none. */
  bio: string | null;
  /** How to reach the user (profiles.ts), or null for none. */
  contactLine: string | null;
  /** The user's avatar look (profiles.ts), or null for none saved. */
  avatar: AvatarLook | null;
}

/** Reads the request's `db`, and sets `user` for the handlers after it. */
export type SessionEnv = { Variables: { db: Db; user: SessionUser } };

export interface SessionOptions {
  roles?: ReturnType<typeof portalRoles>;
  /** From config.sessionSecret. */
  secret: string;
  /** From config.sessionCookieSecure. */
  secure: boolean;
  maxAgeSeconds?: number;
  /** From config.organizers: who is an organizer. Everyone else is a participant. */
  organizers: ReadonlySet<string>;
  /**
   * From config.mapScreens: who may read the map besides organizers. A map
   * screen is still a participant.
   */
  mapScreens: ReadonlySet<string>;
  /** Counts each user's requests that requireSession lets through (user-limit.ts). */
  userLimit: UserLimit;
}

/*
  Browser sessions for participants and organizers. Stations do not use this;
  they call the GeekyKey Service with a bearer key (apps/geekykey-service).

  The session is the cookie. There is no sessions table: the cookie holds an
  expiry and a user ID, signed with the configured secret, so a forged or edited
  cookie fails to verify. Portal roles also require a current grant in the user row.
  Signing out cannot invalidate a cookie already in
  someone's hands, it can only remove it from that browser. Acceptable while a
  session lasts one event day. Revisit if sessions ever outlive an event.
*/

/**
 * Signs in `userId` by setting event_session. The one place cookie attributes are
 * chosen, so POST /auth/dev-login and GET /auth/callback cannot drift apart.
 */
export async function issueSession(
  c: Context,
  userId: string,
  options: SessionOptions,
  grantExpiry?: number,
): Promise<void> {
  const now = Date.now();
  const expiresAt = Math.min(
    now + (options.maxAgeSeconds ?? SESSION_MAX_AGE_SECONDS) * 1000,
    grantExpiry ?? Infinity,
  );
  const maxAge = Math.ceil((expiresAt - now) / 1000);
  await setSignedCookie(
    c,
    options.secure ? "__Host-event_session" : SESSION_COOKIE,
    `${expiresAt}:${userId}`,
    options.secret,
    {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      secure: options.secure,
      maxAge,
    },
  );
}

/** Signs out the browser holding the cookie. Used by POST /auth/logout. */
export function clearSession(c: Context, options: Pick<SessionOptions, "secure">): void {
  deleteCookie(c, options.secure ? "__Host-event_session" : SESSION_COOKIE, {
    path: "/",
    secure: options.secure,
  });
}

/**
 * The user ID the cookie names, or null when there's no cookie, it fails its
 * signature or it has expired. Reads no database, so a request can be counted
 * before the database is asked for anything.
 */
async function sessionUserId(c: Context, options: SessionOptions): Promise<string | null> {
  // false means the signature did not verify, undefined means there was no cookie.
  const value = await getSignedCookie(
    c,
    options.secret,
    options.secure ? "__Host-event_session" : SESSION_COOKIE,
  );
  if (!value) return null;

  // `expiry:userId`. Split on the first colon only: portal user IDs may contain one.
  const separator = value.indexOf(":");
  if (separator < 0) return null;
  const expiresAt = Number(value.slice(0, separator));
  const userId = value.slice(separator + 1);
  if (!userId || !Number.isFinite(expiresAt)) return null;
  // The browser already drops the cookie at max-age. This is what expires a copy of it.
  if (expiresAt <= Date.now()) return null;
  return userId;
}

/**
 * The session's user, from the users table, or null when they no longer
 * exist. Check the event's configured role source before allowing this request.
 */
async function loadSessionUser(
  c: Context<SessionEnv>,
  userId: string,
  options: SessionOptions,
): Promise<SessionUser | null> {
  const [user] = await c.var.db
    .select({
      id: users.id,
      permissions: users.permissions,
      displayName: users.displayName,
      nameSetAt: users.nameSetAt,
      bio: users.bio,
      contactLine: users.contactLine,
      avatar: users.avatar,
      kind: userKinds.kind,
    })
    .from(users)
    // In the same read, so /me costs no more.
    .leftJoin(userKinds, eq(userKinds.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);
  if (!user) return null;
  const role = options.roles
    ? await options.roles.resolve(c.var.db, user.id, user.permissions)
    : options.organizers.has(user.id)
      ? "organizer"
      : "participant";
  if (!role) return null;
  return {
    id: user.id,
    displayName: user.displayName,
    hasName: hasName(user),
    role,
    kind: user.kind,
    bio: user.bio,
    contactLine: user.contactLine,
    avatar: user.avatar,
  };
}

/**
 * Requires a signed-in user and sets `c.var.user`. Answers 401 with
 * `unauthenticated` otherwise, which the frontend reads as "signed out" rather
 * than as a failure.
 *
 * It counts the request against `options.userLimit` by the cookie's user ID,
 * before the users table is read, and answers `429 rate_limited` with
 * `Retry-After: 60` once the user is over it (the API agreement's section 2,
 * "Rate limits"), writing a `rate_limited` log line with their ID. So every
 * request with a session counts, before its path and body are checked, and
 * one turned away costs the database nothing. A request with no session, or
 * a cookie that fails its signature or has expired, isn't counted, since
 * there's no user ID to count it by. /auth/* never mounts this, so it isn't
 * counted either. A route with a limit of its own, such as the relay's map
 * poll (the API agreement's 9.13), passes it as `limit`, and its
 * requests count there instead.
 */
export function requireSession(
  options: SessionOptions,
  { limit = options.userLimit }: { limit?: UserLimit } = {},
): MiddlewareHandler<SessionEnv> {
  return async (c, next) => {
    const userId = await sessionUserId(c, options);
    if (userId === null) return c.json({ error: "unauthenticated" }, 401);
    if (!limit.allow(userId)) {
      log("rate_limited", { user_id: userId });
      return c.json({ error: "rate_limited" }, 429, { "Retry-After": "60" });
    }
    const user = await loadSessionUser(c, userId, options);
    if (!user) return c.json({ error: "unauthenticated" }, 401);
    c.set("user", user);
    return next();
  };
}

/** Restricts a route to the listed roles. Mount it after requireSession, never alone. */
export function requireRole(...roles: Role[]): MiddlewareHandler<SessionEnv> {
  return async (c, next) => {
    if (!roles.includes(c.var.user.role)) return c.json({ error: "forbidden" }, 403);
    return await next();
  };
}

/**
 * Restricts a route to staff and the map screens (the API agreement's
 * 9.10). Mount it after requireSession, never alone.
 */
export function requireMapReader(options: SessionOptions): MiddlewareHandler<SessionEnv> {
  return async (c, next) => {
    const { user } = c.var;
    if (user.role === "participant" && !options.mapScreens.has(user.id)) {
      return c.json({ error: "forbidden" }, 403);
    }
    return await next();
  };
}
