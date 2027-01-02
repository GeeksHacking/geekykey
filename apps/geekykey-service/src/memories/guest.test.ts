import { memoryRoutes, type MemoryPolicy } from "./routes.ts";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import { accounts } from "./accounts.ts";
import { saveSpace } from "./space.ts";
import { roomRoutes } from "./room-routes.ts";
import { roomFeed, liveRoom, type GuestArtwork } from "./guest.ts";

const { TEST_MEMORIES_DB: db, TEST_MEMORY_MIGRATIONS: migrations } = env as typeof env & {
  TEST_MEMORIES_DB: D1Database;
  TEST_MEMORY_MIGRATIONS: D1Migration[];
};
beforeAll(async () => {
  await applyD1Migrations(db, migrations);
});

const left = { event_id: "away", release_id: "v1", item_id: "leaf" };
const space = {
  theme_event_id: "home",
  avatar: { ...left, event_id: "home" },
  layout: { left, right: null },
};
const hidden = {
  theme: { asset: "garden", origin: null },
  avatar: { asset: "default", origin: null },
  left: { asset: "plant", origin: null },
  right: null,
};

async function fixture() {
  const environment = crypto.randomUUID();
  const owner = { environment, issuer: "https://portal.test", subject: "private-owner" };
  for (const event_id of ["home", "away"]) {
    const release = {
      version: 1,
      viewer_version: 1,
      event_id,
      release_id: "v1",
      assets: [{ asset_id: "private-model", sha256: "a".repeat(64), bytes: 10 }],
      items: ["leaf", "secret"].map((item_id) => ({ item_id, asset_id: "private-model" })),
    };
    await db
      .prepare("INSERT INTO memory_releases VALUES (?,?,?,?)")
      .bind(environment, event_id, "v1", JSON.stringify(release))
      .run();
    await accounts(db).commit(
      owner,
      {
        version: 1,
        event_id,
        release_id: "v1",
        operation_id: crypto.randomUUID(),
        evidence_ref: crypto.randomUUID(),
        grant: { type: "activate", item_ids: ["leaf", "secret"] },
      },
      "Private title",
    );
  }
  const art: GuestArtwork = {
    revision: 1,
    compatible: (_, source, item, kind) =>
      item === "leaf" && (source.event_id === "home" ? kind === "avatar" : kind === "decoration"),
    approved: (source, item) =>
      item === null
        ? { asset: "garden", origin: "Spring" }
        : source.event_id === "away"
          ? { asset: "plant", origin: "Autumn", url: "private/r2" }
          : null,
  };
  expect(await saveSpace(db, owner, { revision: 0, space }, art.compatible)).toEqual({
    revision: 1,
  });
  return { owner, art };
}

test("the committed mixed room exposes only approved displayed artwork", async () => {
  const { owner, art } = await fixture();
  expect(await liveRoom(db, owner, art)).toEqual(hidden);
});

const origin = "https://key.test";
function client(
  { owner, art }: Awaited<ReturnType<typeof fixture>>,
  now = () => Date.now(),
  allowed = true,
) {
  const app = roomRoutes(db, {
    environment: owner.environment,
    issuer: owner.issuer,
    origin,
    art,
    userLimit: {
      async limit() {
        return { success: allowed };
      },
    },
    async session(request) {
      return request.headers.has("cookie") ? owner : null;
    },
    now,
    async changed() {},
  });
  return (
    path: string,
    body?: unknown,
    headers: Record<string, string> = { origin, cookie: "session" },
  ) =>
    app.request(path, {
      method: body === undefined ? "GET" : path === "/settings" ? "PUT" : "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
}
const sharing = { revision: 0, offline_visits: true, show_origins: true };
const visible = {
  ...hidden,
  theme: { asset: "garden", origin: "Spring" },
  left: { asset: "plant", origin: "Autumn" },
};

test("only the owner can confirm a five minute preview of the proposed live view", async () => {
  const room = await fixture();
  const now = Date.now();
  const call = client(room, () => now);
  expect(await (await call("/settings")).json()).toEqual({
    revision: 0,
    offline_visits: false,
    show_origins: false,
  });
  const response = await call("/previews", { show_origins: true });
  expect(response.status).toBe(201);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  const preview = await response.json<{ id: string }>();
  expect(preview).toEqual({
    id: expect.any(String),
    scene: visible,
    expires_at: new Date(now + 300000).toISOString(),
  });
  expect(await liveRoom(db, room.owner, room.art)).toEqual(hidden);
  expect((await call("/settings", sharing)).status).toBe(409);
  const confirm = { ...sharing, preview_id: preview.id };
  const replies = await Promise.all([call("/settings", confirm), call("/settings", confirm)]);
  expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(await replies.find((r) => r.status === 200)?.json()).toEqual({ ...sharing, revision: 1 });
  expect(await liveRoom(db, room.owner, room.art)).toEqual(visible);
  expect((await call("/settings", { ...sharing, revision: 1, show_origins: false })).status).toBe(
    200,
  );
  expect(await liveRoom(db, room.owner, room.art)).toEqual(hidden);
});

test("only committed owner saves refresh the feed, and duplicate refreshes are discarded", async () => {
  const { owner, art } = await fixture();
  const frames: unknown[] = [];
  const feed = roomFeed(db, owner, art, (scene) => frames.push(scene));
  let session = owner;
  const policy: MemoryPolicy = {
    session: async () => session,
    compatible: art.compatible,
    changed: feed.refresh,
    authenticate: async () => null,
    evidence: async () => null,
    approve: async () => false,
    referencedItems: () => null,
  };
  const app = memoryRoutes(db, owner.environment, policy);
  const save = (revision: number) =>
    app.request("/me/space", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision, space: { ...space, layout: { left: null, right: left } } }),
    });
  await feed.refresh();
  session = { ...owner, subject: "guest" };
  expect((await save(1)).status).toBe(404);
  expect(await (await app.request("/me/space")).json()).toEqual({ revision: 0, space: null });
  session = owner;
  expect((await save(0)).status).toBe(409);
  expect(frames).toEqual([hidden]);
  expect((await save(1)).status).toBe(200);
  await feed.refresh();
  expect(frames).toEqual([hidden, { ...hidden, left: null, right: hidden.left }]);
});

test("revocation substitutes neutral art, and deleting the source collection ends the feed", async () => {
  const room = await fixture();
  const { owner, art } = room;
  const frames: unknown[] = [];
  const feed = roomFeed(db, owner, art, (scene) => frames.push(scene));
  const call = client(room);
  const preview = await (await call("/previews", { show_origins: true })).json<{ id: string }>();
  await feed.refresh();
  art.revision++;
  art.approved = () => null;
  await feed.refresh();
  expect(frames.at(-1)).toEqual({
    ...hidden,
    theme: { asset: "default", origin: null },
    left: { asset: "placeholder", origin: null },
  });
  expect((await call("/settings", { ...sharing, preview_id: preview.id })).status).toBe(409);
  await db.batch(
    ["memory_items", "memory_collections"].map((table) =>
      db
        .prepare(`DELETE FROM ${table} WHERE environment=? AND event_id='away'`)
        .bind(owner.environment),
    ),
  );
  await feed.refresh();
  await feed.refresh();
  expect(frames).toHaveLength(3);
  expect(frames.at(-1)).toBeNull();
  expect(await (await call("/previews", { show_origins: false })).json()).toEqual({
    error: "space_unavailable",
  });
});

test("a preview cannot be transferred, used for a different choice, used at expiry or after a save", async () => {
  const room = await fixture();
  let now = Date.now();
  const call = client(room, () => now);
  const preview = async () =>
    (await (await call("/previews", { show_origins: true })).json<{ id: string }>()).id;
  const confirm = { ...sharing, preview_id: await preview() };
  expect((await client(await fixture())("/settings", confirm)).status).toBe(409);
  expect((await call("/settings", { ...confirm, show_origins: false })).status).toBe(409);
  now += 300000;
  expect((await call("/settings", confirm)).status).toBe(409);
  confirm.preview_id = await preview();
  await saveSpace(db, room.owner, { revision: 1, space }, room.art.compatible);
  expect((await call("/settings", confirm)).status).toBe(409);
});

test.each(["ownership", "pin", "catalogue", "compatibility", "path", "unknown"] as const)(
  "withhold the whole room on failed %s verification",
  async (failure) => {
    const room = await fixture();
    const { art, owner } = room;
    const sql = {
      ownership:
        "DELETE FROM memory_items WHERE environment=? AND event_id='away' AND item_id='leaf'",
      pin: "UPDATE memory_collections SET release_id='v2' WHERE environment=? AND event_id='away'",
      catalogue: "DELETE FROM memory_releases WHERE environment=? AND event_id='away'",
    };
    if (failure === "compatibility") art.compatible = () => false;
    else if (failure === "path")
      art.approved = () => ({ asset: "https://private/r2", origin: null });
    else if (failure === "unknown")
      art.approved = () => {
        throw new Error("private/r2");
      };
    else await db.prepare(sql[failure]).bind(owner.environment).run();
    expect(await liveRoom(db, owner, art)).toBeNull();
    const response = await client(room)("/previews", { show_origins: true });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "social_unavailable" });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  },
);

test("hosted routes stay closed and local routes require a scoped session and browser origin", async () => {
  const room = await fixture();
  const call = client(room);
  expect(
    (await exports.default.fetch("https://example.test/api/v1/me/social/settings")).status,
  ).toBe(404);
  expect((await call("/settings", undefined, { origin })).status).toBe(401);
  expect(
    (await call("/settings", undefined, { origin: "https://evil.test", cookie: "session" })).status,
  ).toBe(403);
  const readHeaders = { "Sec-Fetch-Site": "same-origin", cookie: "session" };
  expect((await call("/settings", undefined, readHeaders)).status).toBe(200);
  expect((await call("/previews", { show_origins: true }, readHeaders)).status).toBe(403);
  expect((await call("/previews", { show_origins: true, owner: "other" })).status).toBe(400);
  expect((await call("/settings?owner=other")).status).toBe(400);
  const limited = await client(room, Date.now, false)("/settings");
  expect(limited.status).toBe(429);
  expect(limited.headers.get("Retry-After")).toBe("60");
  room.owner.issuer = "https://other.test";
  expect((await call("/settings")).status).toBe(403);
});

test("the feed ignores a regressed layout revision and withholds an unverifiable artwork revision", async () => {
  const { owner, art } = await fixture();
  const frames: unknown[] = [];
  const feed = roomFeed(db, owner, art, (scene) => frames.push(scene));
  expect(await saveSpace(db, owner, { revision: 1, space }, art.compatible)).toEqual({
    revision: 2,
  });
  await feed.refresh();
  await db
    .prepare("UPDATE memory_spaces SET revision=1 WHERE environment=?")
    .bind(owner.environment)
    .run();
  await feed.refresh();
  expect(frames).toEqual([hidden]);
  art.revision = Number.NaN;
  await feed.refresh();
  expect(frames).toEqual([hidden, null]);
});

test("the owner can switch sharing off even when artwork verification fails", async () => {
  const room = await fixture();
  const call = client(room);
  const preview = await (await call("/previews", { show_origins: true })).json<{ id: string }>();
  expect((await call("/settings", { ...sharing, preview_id: preview.id })).status).toBe(200);
  room.art.approved = () => {
    throw new Error("Unavailable");
  };
  expect(
    (await call("/settings", { revision: 1, offline_visits: false, show_origins: false })).status,
  ).toBe(200);
});

test("a privacy change clears the guest view even if the layout regresses", async () => {
  const room = await fixture();
  const call = client(room);
  const preview = await (await call("/previews", { show_origins: true })).json<{ id: string }>();
  expect((await call("/settings", { ...sharing, preview_id: preview.id })).status).toBe(200);
  await saveSpace(db, room.owner, { revision: 1, space }, room.art.compatible);
  const frames: unknown[] = [];
  const feed = roomFeed(db, room.owner, room.art, (scene) => frames.push(scene));
  await feed.refresh();
  await db
    .prepare("UPDATE memory_spaces SET revision=1 WHERE environment=?")
    .bind(room.owner.environment)
    .run();
  expect(
    (await call("/settings", { revision: 1, offline_visits: false, show_origins: false })).status,
  ).toBe(200);
  await feed.refresh();
  expect(frames).toEqual([visible, null]);
});
