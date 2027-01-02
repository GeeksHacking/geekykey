import { Hono, type MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { jsonBody } from "../lib/validate.ts";
import type { Account } from "../memories/accounts.ts";
import type { GuestArtwork } from "../memories/guest.ts";
import { roomRoutes } from "../memories/room-routes.ts";
import { rateLimited } from "../rate-limit.ts";
import { accountKey, bound } from "./store.ts";
import { socialRoutes, cursor, pageStart, type SocialPolicy } from "./routes.ts";
import { presence, now, type Notify } from "./presence.ts";
import { guestbook, mark, type GuestbookNotify } from "./guestbook.ts";
import { visits, wireVisit } from "./visits.ts";

export interface VisitPolicy extends SocialPolicy {
  session(request: Request): Promise<(Account & { sessionId: string }) | "ineligible" | null>;
  art: GuestArtwork;
  notify: Notify;
  flushChanges?(): Promise<void>;
  guestbookChanged?: GuestbookNotify;
  changed(owner: Account): Promise<void>;
}
const base = "/api/v1/me/social";
const fields = { friend_id: z.string().min(1), activity: z.enum(["room", "greenhouse"]) };
const create = z.discriminatedUnion("mode", [
  z.strictObject({ ...fields, mode: z.literal("invite"), preview_id: z.uuid() }),
  z.strictObject({ ...fields, mode: z.literal("doorbell") }),
  z.strictObject({ ...fields, mode: z.literal("offline"), activity: z.literal("room") }),
]);
const accept = z.strictObject({ preview_id: z.uuid() });

// Local composition only. No production session, artwork or socket bindings.
export function visitRoutes(db: D1Database, policy: VisitPolicy) {
  type Context = {
    Variables: {
      actor: string;
      book: ReturnType<typeof guestbook>;
      visits: ReturnType<typeof visits>;
    };
  };
  const app = new Hono<Context>();
  const live = presence(db, policy.notify);
  const verified: VisitPolicy = {
    ...policy,
    async session(req) {
      const user = await policy.session(req);
      if (!user || user === "ineligible") return user;
      if (!bound(policy, user)) return "ineligible";
      return (await db
        .prepare(`SELECT 1 FROM visit_sessions WHERE id=? AND account=? AND expires>${now}`)
        .bind(user.sessionId, accountKey(user))
        .first())
        ? user
        : null;
    },
  };
  const invalid = {
    error: "validation_failed",
    issues: [{ path: [], message: "Invalid request" }],
  };
  const missing = { error: "not_found" };
  app.onError((e, c) =>
    e instanceof HTTPException && e.status === 400
      ? c.json(invalid, 400)
      : c.json({ error: "social_unavailable" }, 503),
  );
  app.use(base + "/*", async (c, next) => {
    await next();
    if (c.req.method !== "GET" && (c.res.ok || c.res.status === 503))
      await (policy.flushChanges ?? live.flush)();
  });
  app.route("/", socialRoutes(db, verified));
  app.route(base, roomRoutes(db, { ...verified, now: Date.now }));
  const path = base + "/visits";
  const book = base + "/guestbook";
  const authorize: MiddlewareHandler<Context> = async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    const origin = c.req.header("Origin");
    const read = c.req.method === "GET";
    if (
      !policy.origin ||
      (origin !== policy.origin &&
        !(origin === undefined && read && c.req.header("Sec-Fetch-Site") === "same-origin"))
    )
      return c.json({ error: "forbidden" }, 403);
    const user = await verified.session(c.req.raw);
    if (!user) return c.json({ error: "unauthenticated" }, 401);
    if (user === "ineligible") return c.json({ error: "forbidden" }, 403);
    if ((await policy.userLimit.limit({ key: user.subject })).success !== true)
      return rateLimited(c, { user_id: user.subject });
    const keys = [...new URL(c.req.url).searchParams.keys()];
    if (keys.length && (!read || c.req.path !== path || keys.length !== 1 || keys[0] !== "cursor"))
      return c.json(invalid, 400);
    if (c.req.method !== "POST" && c.req.raw.body !== null) return c.json(invalid, 400);
    const actor = accountKey(user);
    c.set("actor", actor);
    c.set("book", guestbook(db, actor, user.sessionId, policy.art, policy.guestbookChanged));
    c.set("visits", visits(db, actor, user.sessionId, policy.art));
    return next();
  };
  app.use(path + "/*", authorize);
  app.use(book, authorize);
  app.get(book, async (c) => c.json({ entries: await c.var.book.list() }));
  app.delete(book, async (c) => {
    await c.var.book.clear();
    return c.body(null, 204);
  });
  app.post(path + "/:id/guestbook", jsonBody(mark), async (c) => {
    const result = await c.var.book.add(c.req.param("id") ?? "", c.req.valid("json"));
    if (!result) return c.json(missing, 404);
    return typeof result === "string"
      ? c.json({ error: result }, 409)
      : c.json(result.entry, result.status);
  });
  app.get(path, async (c) => {
    const start = await pageStart(policy.cursorKey, c.var.actor, "visits", c.req.query("cursor"));
    if (!start) return c.json(invalid, 400);
    const rows = await c.var.visits.list(start.time, start.id);
    const last = rows[49];
    return c.json({
      visits: rows.slice(0, 50).map((v) => wireVisit(v, c.var.actor)),
      next_cursor:
        rows.length > 50
          ? await cursor(policy.cursorKey, c.var.actor, "visits", last.created, last.id)
          : null,
    });
  });
  app.post(path, jsonBody(create), async (c) => {
    const input = c.req.valid("json");
    const row = await c.var.visits.create(
      input.friend_id,
      input.mode,
      input.activity,
      input.mode === "invite" ? input.preview_id : null,
    );
    if (!row) return c.json(missing, 404);
    return typeof row === "string"
      ? c.json({ error: row }, 409)
      : c.json(wireVisit(row, c.var.actor), 201);
  });
  app.post(path + "/:id/accept", async (c) => {
    let token = null;
    if (c.req.raw.body !== null) {
      const parsed = accept.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json(invalid, 400);
      token = parsed.data.preview_id;
    }
    const row = await c.var.visits.accept(c.req.param("id") ?? "", token);
    if (!row) return c.json(missing, 404);
    if (row === "validation_failed") return c.json(invalid, 400);
    return typeof row === "string"
      ? c.json({ error: row }, 409)
      : c.json(wireVisit(row, c.var.actor));
  });
  app.get(path + "/:id/scene", async (c) => {
    const view = await c.var.visits.scene(c.req.param("id") ?? "");
    return view ? c.json(view) : c.json(missing, 404);
  });
  app.delete(path + "/:id", async (c) =>
    (await c.var.visits.remove(c.req.param("id") ?? "")) ? c.body(null, 204) : c.json(missing, 404),
  );
  return app;
}
