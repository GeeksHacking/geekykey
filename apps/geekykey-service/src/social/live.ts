import { Hono } from "hono";
import { presence, now, socketNotifications } from "./presence.ts";
import { accountKey, bound } from "./store.ts";
import { visitRoutes, type VisitPolicy } from "./visit-routes.ts";
import type { AccountSockets, VisitSockets } from "./sockets.ts";
import type { Activity } from "./visits.ts";
import type { Role } from "./play.ts";

export type Resource = "friends" | "requests" | "visits" | "guestbook";
export interface Channels {
  accounts: DurableObjectNamespace<AccountSockets>;
  games: DurableObjectNamespace<VisitSockets>;
}
export type Device = { session: string; device: string; actor: string };
export function admission(db: D1Database, id: string, actor: string, session: string) {
  return db
    .prepare(`SELECT activity, iif(host=?2,'host','guest') role FROM current_visits
 WHERE id=?1 AND state='active' AND mode!='offline' AND host_session IS NOT NULL AND guest_session IS NOT NULL
 AND ((host=?2 AND host_session=?3) OR (guest=?2 AND guest_session=?3))`)
    .bind(id, actor, session)
    .first<{ activity: Activity; role: Role }>();
}

export function coordination(db: D1Database, { accounts, games }: Channels) {
  const notify = socketNotifications({
    account: async (key, frame) => accounts.getByName(key).changed(frame.resource),
    refresh: async (id) => games.getByName(id).refresh(),
    close: async (id, frame) => games.getByName(id).end(frame.reason),
  });
  const devices = presence(db, notify);
  async function flush() {
    await devices.flush();
    let cursor = 0;
    for (;;) {
      const { results } = await db
        .prepare("SELECT * FROM account_changes WHERE seq>? ORDER BY seq LIMIT 50")
        .bind(cursor)
        .all<{ seq: number; account: string; resource: Resource | null }>();
      if (!results.length) return;
      const sent = await Promise.allSettled(
        results.map((r) => accounts.getByName(r.account).changed(r.resource)),
      );
      const done = results.filter((_, i) => sent[i].status === "fulfilled").map((r) => r.seq);
      if (done.length)
        await db
          .prepare("DELETE FROM account_changes WHERE seq IN (SELECT value FROM json_each(?))")
          .bind(JSON.stringify(done))
          .run();
      cursor = results[results.length - 1].seq;
    }
  }
  const live = {
    ...devices,
    flush,
    async logout(id: string) {
      await devices.logout(id);
      await flush();
    },
    async purge() {
      await devices.purge();
      await flush();
    },
  };
  return { notify, live, flush };
}

// Only compose with a trusted Portal verifier and an approved artwork catalogue.
export function liveRoutes(
  db: D1Database,
  policy: Omit<VisitPolicy, "notify">,
  channels: Channels,
) {
  const app = new Hono();
  const { notify, live, flush } = coordination(db, channels);
  const base = "/api/v1/me/social";
  app.onError((_, c) =>
    c.json({ error: "social_unavailable" }, 503, { "Cache-Control": "private, no-store" }),
  );
  app.use(base + "/*", async (c, next) => {
    await next();
    if (c.req.method !== "GET") await flush();
  });
  for (const path of ["/socket", "/visits/:id/socket"]) {
    app.get(base + path, async (c) => {
      c.header("Cache-Control", "private, no-store");
      if (!policy.origin || c.req.header("Origin") !== policy.origin)
        return c.json({ error: "forbidden" }, 403);
      const user = await policy.session(c.req.raw);
      if (!user) return c.json({ error: "unauthenticated" }, 401);
      if (user === "ineligible" || !bound(policy, user)) return c.json({ error: "forbidden" }, 403);
      const actor = accountKey(user),
        session = user.sessionId;
      if (
        !(await db
          .prepare(`SELECT 1 FROM visit_sessions WHERE account=? AND id=? AND expires>${now}`)
          .bind(actor, session)
          .first())
      )
        return c.json({ error: "unauthenticated" }, 401);
      if (!(await policy.userLimit.limit({ key: user.subject })).success)
        return c.json({ error: "rate_limited" }, 429, { "Retry-After": "60" });
      if (c.req.method !== "GET" || new URL(c.req.url).search || c.req.raw.body)
        return c.json(
          { error: "validation_failed", issues: [{ path: [], message: "Invalid request" }] },
          400,
        );
      if (c.req.header("Upgrade")?.toLowerCase() !== "websocket")
        return c.json({ error: "upgrade_required" }, 426);
      const id = c.req.param("id");
      if (id && !(await admission(db, id, actor, session)))
        return c.json({ error: "not_found" }, 404);
      const device = crypto.randomUUID();
      let opened = false;
      try {
        if (!(await live.connect(session, device, id ? "visit" : "account")))
          return c.json({ error: "social_unavailable" }, 503);
        const stub = id ? channels.games.getByName(id) : channels.accounts.getByName(actor);
        const response = await stub.fetch("https://internal/socket", {
          headers: {
            Upgrade: "websocket",
            "X-Device": encodeURIComponent(JSON.stringify({ actor, session, device, id })),
          },
        });
        opened = response.status === 101;
        return response;
      } finally {
        if (!opened) await live.disconnect(device);
      }
    });
  }
  app.route("/", visitRoutes(db, { ...policy, notify }));
  return app;
}
