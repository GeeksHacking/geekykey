import {
  LOGIN_TRANSACTION_SECONDS,
  loginLinks,
  loginReturnPath,
  loginTransactionId,
  newLoginTransactionId,
} from "@geekshacking/login-link";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import type { Config } from "../config.ts";
import { jsonBody } from "../lib/validate.ts";
import { saveLogin } from "./display-names.ts";
import { users } from "./schema.ts";
import { clearSession, issueSession, type SessionOptions } from "./session-auth.ts";
import { keepKinds } from "./user-kinds.ts";
import { useLoginLink } from "./used-login-links.ts";

const devLoginSchema = z.object({ user_id: z.string().min(1).max(128) });
const loginLinkSchema = z.object({ login_link: z.string().min(1).max(4096) });
const transactionSchema = z.object({
  id: loginTransactionId,
  returnTo: loginReturnPath.optional(),
  launch: loginTransactionId.optional(),
  expiresAt: z.number(),
});

/** Browser sign-in and sign-out, mounted at /auth. */
export function authRoutes(
  session: SessionOptions,
  config: Config,
  groups = true,
  kindOf: (ref?: string, legacy?: string) => string | null | undefined = (_, kind) => kind,
) {
  const app = new Hono<AppEnv>();
  const { portal } = config;

  if (portal) {
    const links = loginLinks(config.eventServiceKey, portal.eventId);
    const cookieName = `${session.secure ? "__Host-" : ""}event_login`;
    const cookieOptions = { path: "/", secure: session.secure } as const;

    app.get("/login", async (c) => {
      c.header("Referrer-Policy", "no-referrer");
      const returnTo = loginReturnPath.optional().safeParse(c.req.query("return_to"));
      const launch = loginTransactionId.optional().safeParse(c.req.query("launch"));
      if (
        !launch.success ||
        (launch.data !== undefined && c.req.query("return_to") !== undefined)
      ) {
        return c.json(
          {
            error: "validation_failed",
            issues: [
              { path: ["launch"], message: "expected an event launch without a return path" },
            ],
          },
          400,
        );
      }
      if (!returnTo.success)
        return c.json(
          {
            error: "validation_failed",
            issues: [{ path: ["return_to"], message: "must be a local screen path" }],
          },
          400,
        );

      const id = newLoginTransactionId();
      const transaction = {
        id,
        returnTo: returnTo.data,
        launch: launch.data,
        expiresAt: Date.now() + LOGIN_TRANSACTION_SECONDS * 1000,
      };
      await setSignedCookie(c, cookieName, JSON.stringify(transaction), session.secret, {
        ...cookieOptions,
        httpOnly: true,
        sameSite: "Lax",
        maxAge: LOGIN_TRANSACTION_SECONDS,
      });

      const next = new URL("/auth/login", portal.geekykeyOrigin);
      next.searchParams.set("event_id", portal.eventId);
      next.searchParams.set("transaction", id);
      if (launch.data) next.searchParams.set("launch", launch.data);
      return c.redirect(next.href, 303);
    });

    // The screens remove the fragment and POST the link before reading /me.
    app.post("/login-link", jsonBody(loginLinkSchema), async (c) => {
      const cookie = await getSignedCookie(c, session.secret, cookieName);
      const link = await links.read(c.req.valid("json").login_link);
      if (!cookie || !link) return c.json({ error: "invalid_login_link" }, 401);

      const transaction = transactionSchema.parse(JSON.parse(cookie));
      if (
        transaction.expiresAt <= Date.now() ||
        transaction.id !== link.jti ||
        transaction.launch !== link.launch
      ) {
        return c.json({ error: "invalid_login_link" }, 401);
      }

      // Keep the transaction spent until both it and this link have expired.
      const expiresAt = new Date(Math.max(transaction.expiresAt, link.expiresAt.getTime()));
      const accepted = await c.var.db.transaction(async (tx) => {
        if (!(await useLoginLink(tx, { jti: link.jti, expiresAt }))) return false;
        await saveLogin(tx, link.userId, link.name);
        const kind = kindOf(link.tokenRef, link.kind);
        if (kind) await keepKinds(tx, [{ userId: link.userId, kind }]);
        return true;
      });
      if (!accepted) return c.json({ error: "invalid_login_link" }, 401);

      deleteCookie(c, cookieName, cookieOptions);
      await issueSession(c, link.userId, session);
      const organizer = session.organizers.has(link.userId);
      return c.json({
        join_group_for: groups && link.joinGroup === true && !organizer ? link.userId : null,
        return_to: transaction.returnTo ?? (organizer ? "/admin/stations" : "/"),
      });
    });
  }

  if (config.devAuthEnabled) {
    app.post("/dev-login", jsonBody(devLoginSchema), async (c) => {
      const { user_id } = c.req.valid("json");
      const [user] = await c.var.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, user_id))
        .limit(1);
      if (!user) return c.json({ error: "not_found" }, 404);

      await issueSession(c, user.id, session);
      return c.body(null, 204);
    });
  }

  app.post("/logout", (c) => {
    clearSession(c, session);
    return c.body(null, 204);
  });

  return app;
}
