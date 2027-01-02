import { rateLimited } from "../rate-limit.ts";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { jsonBody, queryParams } from "../lib/validate.ts";
import type { Account } from "./accounts.ts";
import { projectRoom, type GuestArtwork } from "./guest.ts";

interface RoomPolicy {
  environment: string;
  issuer: string;
  origin: string;
  art: GuestArtwork;
  // Only a current Portal session with an unambiguous binding qualifies.
  userLimit: RateLimit;
  session(request: Request): Promise<Account | "ineligible" | null>;
  now(): number;
  changed(owner: Account): Promise<void>;
}

const choice = z.strictObject({ show_origins: z.boolean() });
const settings = choice.extend({
  revision: z.int().nonnegative(),
  offline_visits: z.boolean(),
  preview_id: z.uuid().optional(),
});
const scope = "environment=?1 AND issuer=?2 AND subject=?3";
const key = (owner: Account) => [owner.environment, owner.issuer, owner.subject];

async function current(db: D1Database, owner: Account) {
  const row = await db
    .prepare(`SELECT revision,offline_visits,show_origins FROM room_settings WHERE ${scope}`)
    .bind(...key(owner))
    .first<{ revision: number; offline_visits: number; show_origins: number }>();
  return {
    revision: row?.revision ?? 0,
    offline_visits: row?.offline_visits === 1,
    show_origins: row?.show_origins === 1,
  };
}

// Unmounted. The live Worker cannot yet supply the session or artwork policy.
export function roomRoutes(db: D1Database, policy: RoomPolicy) {
  const app = new Hono<{ Variables: { owner: Account } }>();
  app.onError((error, c) => {
    if (error instanceof HTTPException && error.status === 400)
      return c.json(
        { error: "validation_failed", issues: [{ path: [], message: "Invalid JSON" }] },
        400,
      );
    return c.json({ error: "social_unavailable" }, 503);
  });
  for (const path of ["/settings", "/previews"])
    app.use(
      path,
      async (c, next) => {
        c.header("Cache-Control", "private, no-store");
        const origin = c.req.header("Origin");
        if (
          !policy.origin ||
          (origin === undefined
            ? c.req.method !== "GET" || c.req.header("Sec-Fetch-Site") !== "same-origin"
            : origin !== policy.origin)
        )
          return c.json({ error: "forbidden" }, 403);
        const owner = await policy.session(c.req.raw);
        if (!owner) return c.json({ error: "unauthenticated" }, 401);
        if (
          owner === "ineligible" ||
          !owner.subject?.trim() ||
          !owner.environment ||
          !owner.issuer ||
          owner.environment !== policy.environment ||
          owner.issuer !== policy.issuer
        )
          return c.json({ error: "forbidden" }, 403);
        if (!(await policy.userLimit.limit({ key: owner.subject })).success)
          return rateLimited(c, { user_id: owner.subject });
        c.set("owner", owner);
        return next();
      },
      queryParams(z.strictObject({})),
    );
  app.get("/settings", async (c) => c.json(await current(db, c.var.owner)));
  app.post("/previews", jsonBody(choice), async (c) => {
    const { show_origins } = c.req.valid("json");
    const owner = c.var.owner;
    const room = await projectRoom(db, owner, policy.art, show_origins);
    if (!room) return c.json({ error: "space_unavailable" }, 409);
    const id = crypto.randomUUID();
    const now = policy.now();
    const expires = now + 300000;
    await db.batch([
      db.prepare("DELETE FROM room_previews WHERE expires_at<=?").bind(now),
      db
        .prepare("INSERT INTO room_previews VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(id, ...key(owner), room.settings, room.layout, room.artwork, show_origins, expires),
    ]);
    return c.json({ id, scene: room.scene, expires_at: new Date(expires).toISOString() }, 201);
  });
  app.put("/settings", jsonBody(settings), async (c) => {
    const owner = c.var.owner;
    const { revision, offline_visits, show_origins, preview_id } = c.req.valid("json");
    const before = await current(db, owner);
    if (before.revision !== revision) return c.json({ error: "stale_revision" }, 409);
    const enabling =
      (offline_visits && !before.offline_visits) || (show_origins && !before.show_origins);
    if (enabling && !preview_id) return c.json({ error: "stale_revision" }, 409);
    if (enabling && !(await projectRoom(db, owner, policy.art, show_origins)))
      return c.json({ error: "space_unavailable" }, 409);

    // Check both revisions and the preview in the same write. Turning off
    // sharing must work even when the room cannot be rendered.
    const saved = await db
      .prepare(`INSERT INTO room_settings
      SELECT ?1,?2,?3,?4+1,?5,?6
      WHERE COALESCE((SELECT revision FROM room_settings WHERE ${scope}),0)=?4
      AND (?7=0 OR EXISTS (
        SELECT 1 FROM room_previews WHERE ${scope} AND id=?8 AND settings_revision=?4
          AND show_origins=?6 AND artwork_revision=?9 AND expires_at>?10
          AND layout_revision=(SELECT revision FROM memory_spaces WHERE ${scope} AND space!='null')
      ))
      ON CONFLICT(environment,issuer,subject) DO UPDATE SET revision=excluded.revision,
        offline_visits=excluded.offline_visits,show_origins=excluded.show_origins
      RETURNING revision`)
      .bind(
        ...key(owner),
        revision,
        offline_visits,
        show_origins,
        enabling,
        preview_id ?? null,
        enabling ? policy.art.revision : 0,
        policy.now(),
      )
      .first<{ revision: number }>();
    if (!saved) return c.json({ error: "stale_revision" }, 409);
    await policy.changed(owner);
    return c.json({ revision: saved.revision, offline_visits, show_origins });
  });
  return app;
}
