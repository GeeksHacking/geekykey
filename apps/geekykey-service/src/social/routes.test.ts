import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import { socialRoutes, type SocialPolicy } from "./routes.ts";
import {
  accountKey,
  recordEncounter,
  purgeExpired,
  currentFriendship,
  socialAccountChange,
} from "./store.ts";

const { TEST_MEMORIES_DB: db, TEST_SOCIAL_MIGRATIONS: migrations } = env as typeof env & {
  TEST_MEMORIES_DB: D1Database;
  TEST_SOCIAL_MIGRATIONS: D1Migration[];
};
beforeAll(() => applyD1Migrations(db, migrations, "social_migrations"));
const origin = "https://gk.test",
  base = origin + "/api/v1/me/social";
const intro = "/introductions",
  preview = intro + "/preview",
  requests = "/requests",
  friends = "/friends",
  blocks = "/blocks";
async function fixture() {
  const scope = { environment: crypto.randomUUID(), issuer: "https://portal.test" };
  const user = (subject: string) => ({ ...scope, subject });
  const key = (s: string) => accountKey(user(s));
  await db.batch(["a", "b", "c"].map((s) => socialAccountChange(db, user(s), "activate")));
  const policy: SocialPolicy = {
    ...scope,
    origin,
    cursorKey: await crypto.subtle.importKey(
      "raw",
      crypto.getRandomValues(new Uint8Array(32)),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    ),
    userLimit: {
      async limit() {
        return { success: true };
      },
    },
    async session(req) {
      const cookie = req.headers.get("Cookie");
      if (cookie === "guest") return "ineligible";
      return cookie ? user(cookie) : null;
    },
  };
  const app = socialRoutes(db, policy);
  function send(
    actor: string,
    path: string,
    method = "GET",
    body?: unknown,
    headers: Record<string, string> = { Origin: origin },
  ) {
    return app.request(base + path, {
      method,
      headers: { Cookie: actor, "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function call(actor: string, path: string, method = "GET", body?: unknown, status = 200) {
    const res = await send(actor, path, method, body);
    const data = await res.text();
    expect(res.status, method + " " + path + " " + data).toBe(status);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    return data ? JSON.parse(data) : null;
  }
  const create = (s = "a") => call(s, intro, "POST", { name: " Alice " }, 201);
  const ask = async () =>
    call("b", requests, "POST", { code: (await create()).code, name: "Bob" }, 201);
  const accept = (id: string, status = 200) =>
    call("a", requests + "/" + id + "/accept", "POST", undefined, status);
  const remove = (actor: string, path: string, status = 204) =>
    call(actor, path, "DELETE", undefined, status);
  return { scope, policy, user, key, send, call, create, ask, accept, remove };
}

test("private code is digest-only, replaceable and single use. Both people confirm", async () => {
  const { create, call, accept, remove, key, send } = await fixture();
  const old = await create(),
    { code, id, expires_at } = await create();
  expect(code).toMatch(/^[\w-]{43}$/);
  expect(
    await db
      .prepare("SELECT digest FROM social_codes WHERE creator=?")
      .bind(key("a"))
      .first("digest"),
  ).not.toBe(code);
  await call("b", preview, "POST", { code: old.code }, 404);
  await call("a", preview, "POST", { code }, 404);
  await remove("c", intro + "/" + id, 404);
  for (const s of ["b", "c"])
    expect(await call(s, preview, "POST", { code })).toEqual({ name: "Alice", expires_at });
  const attempts = await Promise.all(["b", "c"].map((s) => callAttempt(s)));
  async function callAttempt(s: string) {
    const res = await send(s, requests, "POST", { code, name: "Bob" });
    return { s, status: res.status, row: await res.json<{ id: string; peer_id: string }>() };
  }
  expect(attempts.map((x) => x.status).sort()).toEqual([201, 404]);
  const { s, row } = attempts.find((x) => x.status === 201)!;
  expect(row).toMatchObject({ name: "Alice", direction: "outgoing" });
  await call(s, requests + "/" + row.id + "/accept", "POST", undefined, 404);
  expect((await call("a", friends)).friends).toEqual([]);
  const incoming = (await call("a", requests)).requests[0];
  expect(incoming).toMatchObject({ name: "Bob", direction: "incoming", id: row.id });
  expect(incoming.peer_id).not.toBe(row.peer_id);
  const friend = await accept(row.id);
  expect(friend).toEqual({ id: expect.any(String), name: "Bob", peer_id: incoming.peer_id });
  expect(await accept(row.id)).toEqual(friend);
  expect((await call(s, friends)).friends).toEqual([
    { id: friend.id, name: "Alice", peer_id: row.peer_id },
  ]);
  await call(s, requests, "POST", { code, name: "Bob" }, 404);
  await remove("a", requests + "/" + row.id, 404);
});

test("crossed requests conflict without accepting. Withdrawal, decline and expiry end consent", async () => {
  const { create, send, call, remove, ask, accept } = await fixture();
  const a = await create(),
    b = await create("b");
  const results = await Promise.all([
    send("a", requests, "POST", { code: b.code, name: "A" }),
    send("b", requests, "POST", { code: a.code, name: "B" }),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  expect((await call("a", friends)).friends).toEqual([]);
  await remove("a", requests + "/" + (await call("a", requests)).requests[0].id);
  for (const who of ["a", "b"]) {
    const request = await ask();
    await remove("c", requests + "/" + request.id, 404);
    await remove(who, requests + "/" + request.id);
    await accept(request.id, 404);
  }
  const request = await ask();
  await db.prepare("UPDATE social_pairs SET expires=0 WHERE request_id=?").bind(request.id).run();
  await accept(request.id, 404);
  expect((await call("a", requests)).requests).toEqual([]);
  const code = await create();
  await db.prepare("UPDATE social_codes SET expires=0 WHERE id=?").bind(code.id).run();
  await call("b", requests, "POST", { code: code.code, name: "B" }, 404);
  await purgeExpired(db);
  expect(
    await db.prepare("SELECT 1 FROM social_codes WHERE id=?").bind(code.id).first(),
  ).toBeNull();
  await ask();
});

test("removal invalidates both codes, preserves private block handles and never reopens an old generation", async () => {
  const { ask, accept, call, create, remove } = await fixture();
  const pending = await ask();
  const friend = await accept(pending.id);
  const a = await create(),
    b = await create("b");
  await call("b", requests, "POST", { code: a.code, name: "Bob" }, 409);
  await remove("c", friends + "/" + friend.id, 404);
  await remove("a", friends + "/" + friend.id);
  await remove("b", friends + "/" + friend.id, 404);
  await accept(pending.id, 404);
  await call("a", preview, "POST", { code: b.code }, 404);
  await call("b", preview, "POST", { code: a.code }, 404);
  const handle = { peer_id: friend.peer_id };
  await call("b", blocks, "POST", handle, 404);
  await call("c", blocks, "POST", handle, 404);
  const block = await call("a", blocks, "POST", handle, 201);
  expect(block).toEqual({ name: "Bob", id: expect.any(String) });
  expect(await call("a", blocks, "POST", handle)).toEqual(block);
  expect((await call("b", blocks)).blocks).toEqual([]);
  await remove("b", blocks + "/" + block.id, 404);
  for (const [s, t] of [
    ["b", "a"],
    ["a", "b"],
  ]) {
    const { code } = await create(s);
    await call(t, preview, "POST", { code }, 404);
    await call(t, requests, "POST", { code, name: "X" }, 404);
  }
  const other = await call("b", blocks, "POST", { peer_id: pending.peer_id }, 201);
  await remove("a", blocks + "/" + block.id);
  await call("b", preview, "POST", { code: (await create()).code }, 404);
  await remove("b", blocks + "/" + other.id);
  expect((await call("a", friends)).friends).toEqual([]);
  const fresh = await accept((await ask()).id);
  expect(fresh.id).not.toBe(friend.id);
  await accept(pending.id, 404);
  await remove("a", friends + "/" + friend.id, 404);
  await call("a", blocks, "POST", { peer_id: fresh.peer_id }, 201);
  expect((await call("b", friends)).friends).toEqual([]);
});

test("block wins against acceptance and deletion cascades without any collection", async () => {
  const { ask, send, accept, call, key, remove, user } = await fixture();
  const req = await ask();
  const [block, accepted] = await Promise.all([
    send("b", blocks, "POST", { peer_id: req.peer_id }),
    send("a", requests + "/" + req.id + "/accept", "POST"),
  ]);
  expect(block.status).toBe(201);
  expect([200, 404]).toContain(accepted.status);
  await accept(req.id, 404);
  expect((await call("a", friends)).friends).toEqual([]);
  await remove("b", blocks + "/" + (await block.json<{ id: string }>()).id);
  const friend = await accept((await ask()).id);
  expect(await currentFriendship(db, user("a"), user("b"), friend.id)).toBe(true);
  expect(await currentFriendship(db, user("a"), user("c"), friend.id)).toBe(false);
  await socialAccountChange(db, user("b"), "delete").run();
  expect(await currentFriendship(db, user("a"), user("b"), friend.id)).toBe(false);
  await call("b", friends, "GET", undefined, 403);
  expect((await call("a", friends)).friends).toEqual([]);
  expect(
    await db
      .prepare("SELECT 1 FROM social_grace WHERE author=? OR peer=?")
      .bind(key("b"), key("b"))
      .first(),
  ).toBeNull();
});

test("only a trusted fresh encounter enables scoped NFC offers. Reassignment cannot redirect consent", async () => {
  const { scope, user, policy, call, accept } = await fixture();
  let currentHolder = "b";
  const meeting = {
    meeting: "one",
    first: user("a"),
    second: user(currentHolder),
    occurredAt: Date.now(),
  };
  const reader = {
    async verify(input: unknown) {
      return input === "attested" ? meeting : null;
    },
  };
  const ingest = () => recordEncounter(db, scope, reader, "attested");
  expect(await recordEncounter(db, scope, undefined, "attested")).toBe(false);
  expect(await recordEncounter(db, scope, reader, "https://gk.test/card/123")).toBe(false);
  for (const invalid of [
    { occurredAt: Date.now() - 300000 },
    { occurredAt: Date.now() + 60000 },
    { second: user("a") },
    { second: { ...user("b"), issuer: "other" } },
    { second: user("unknown") },
  ]) {
    expect(
      await recordEncounter(
        db,
        scope,
        {
          async verify() {
            return { ...meeting, ...invalid };
          },
        },
        "fake",
      ),
    ).toBe(false);
  }
  expect(await ingest()).toBe(true);
  expect(await ingest()).toBe(false);
  expect((await call("a", intro)).introductions).toEqual([]);
  policy.reader = reader;
  async function handle(actor: string) {
    return (await call(actor, intro)).introductions[0];
  }
  const a = await handle("a"),
    b = await handle("b");
  expect(a.id).not.toBe(b.id);
  expect(b.state).toBe("available");
  await call("b", preview, "POST", { introduction_id: b.id }, 404);
  const offer = intro + "/" + a.id + "/offer";
  await call("b", offer, "POST", { name: "B" }, 404);
  const result = await call("a", offer, "POST", { name: "A" });
  expect(await call("a", offer, "POST", { name: "A" })).toEqual(result);
  await call("a", offer, "POST", { name: "changed" }, 409);
  await call("b", intro + "/" + b.id + "/offer", "POST", { name: "B" }, 409);
  expect((await handle("a")).state).toBe("offered");
  expect((await handle("b")).state).toBe("received");
  const input = { introduction_id: b.id };
  await call("a", preview, "POST", { introduction_id: a.id }, 404);
  expect(await call("b", preview, "POST", input)).toEqual({
    name: "A",
    expires_at: result.expires_at,
  });
  currentHolder = "c";
  await call(currentHolder, requests, "POST", { ...input, name: "C" }, 404);
  const req = await call("b", requests, "POST", { ...input, name: "B" }, 201);
  await call("b", requests, "POST", { ...input, name: "B" }, 404);
  expect(await ingest()).toBe(false);
  await accept(req.id);
  expect((await call(currentHolder, friends)).friends).toEqual([]);
  expect((await call("b", friends)).friends[0].name).toBe("A");
});

test("session, origin, scope, rate and strict bodies apply before disclosure. Hosted routes stay closed", async () => {
  const { send, call, create, policy } = await fixture();
  expect((await exports.default.fetch(base + friends)).status).toBe(404);
  expect((await socialRoutes(db).request(base + friends)).status).toBe(503);
  await call("", friends, "GET", undefined, 401);
  await call("guest", friends, "GET", undefined, 403);
  expect((await send("a", friends, "GET", undefined, {})).status).toBe(403);
  expect(
    (await send("a", friends, "GET", undefined, { "Sec-Fetch-Site": "same-origin" })).status,
  ).toBe(200);
  expect(
    (await send("a", intro, "POST", { name: "x" }, { "Sec-Fetch-Site": "same-origin" })).status,
  ).toBe(403);
  expect(
    (
      await send("a", friends, "GET", undefined, {
        Origin: "https://evil.test",
        "Sec-Fetch-Site": "same-origin",
      })
    ).status,
  ).toBe(403);
  for (const name of [" ", "a\u0000b", "🌲".repeat(33)])
    await call("a", intro, "POST", { name }, 400);
  await call("a", intro, "POST", { name: "🌲".repeat(32) }, 201);
  await call("a", intro, "POST", { name: "A", uid: "1" }, 400);
  await call("a", requests + "/fake/accept", "POST", {}, 400);
  await call("a", requests + "?code=x", "GET", undefined, 400);
  await call("a", preview, "POST", { code: "x", introduction_id: "y" }, 400);
  const { code } = await create();
  await (await fixture()).call("b", preview, "POST", { code }, 404);
  policy.userLimit = {
    async limit() {
      return { success: false };
    },
  };
  const limited = await send("a", requests, "POST", {});
  expect(limited.status).toBe(429);
  expect(limited.headers.get("Retry-After")).toBe("60");
  policy.session = async () => {
    throw new Error("private");
  };
  expect(await call("a", friends, "GET", undefined, 503)).toEqual({ error: "social_unavailable" });
});

test("cursor is bound to caller and route and orders creation ties", async () => {
  const { key, call } = await fixture();
  await db.batch(
    Array.from({ length: 51 }, (_, index) => {
      const peer = key("peer" + index);
      return [
        db.prepare("INSERT INTO social_accounts VALUES (?)").bind(peer),
        db
          .prepare("INSERT INTO social_blocks VALUES (?,?,?,?,?,1)")
          .bind(crypto.randomUUID(), key("a"), peer, crypto.randomUUID(), "peer"),
      ];
    }).flat(),
  );
  const first = await call("a", blocks);
  expect(first.blocks).toHaveLength(50);
  const query = "?cursor=" + first.next_cursor;
  const last = await call("a", blocks + query);
  expect(last.blocks).toHaveLength(1);
  expect(last.next_cursor).toBeNull();
  expect(first.blocks[49].id < last.blocks[0].id).toBe(true);
  await call("b", blocks + query, "GET", undefined, 400);
  await call("a", friends + query, "GET", undefined, 400);
  await call("a", blocks + query + "x", "GET", undefined, 400);
});

test("delayed NFC evidence cannot bypass removal. Block handles expire after ten minutes", async () => {
  const { scope, user, policy, call, ask, accept, remove } = await fixture();
  const proof = {
    first: user("a"),
    second: user("b"),
    occurredAt: Date.now() - 1000,
    meeting: "before",
  };
  const reader = {
    async verify() {
      return proof;
    },
  };
  policy.reader = reader;
  expect(await recordEncounter(db, scope, reader, proof)).toBe(true);
  const { id } = (await call("a", intro)).introductions[0];
  const friend = await accept((await ask()).id);
  await remove("b", friends + "/" + friend.id);
  await call("a", intro + "/" + id + "/offer", "POST", { name: "A" }, 404);
  proof.meeting = "delayed";
  expect(await recordEncounter(db, scope, reader, proof)).toBe(false);
  const deadline = await db
    .prepare("SELECT expires FROM social_grace WHERE handle=?")
    .bind(friend.peer_id)
    .first<number>("expires");
  expect(deadline).toBeGreaterThan(Date.now() + 590000);
  await db.prepare("UPDATE social_grace SET expires=0 WHERE handle=?").bind(friend.peer_id).run();
  await call("a", blocks, "POST", { peer_id: friend.peer_id }, 404);
});

test("creator cancellation and a failed consumption leave no partial request", async () => {
  const { create, remove, call, send } = await fixture();
  const first = await create();
  await remove("a", intro + "/" + first.id);
  await remove("a", intro + "/" + first.id, 404);
  await call("b", preview, "POST", { code: first.code }, 404);
  const { code } = await create();
  await db
    .prepare(`CREATE TRIGGER fail_consumption BEFORE DELETE ON social_codes
    BEGIN SELECT RAISE(ABORT,'cannot consume'); END`)
    .run();
  try {
    const result = await send("b", requests, "POST", { code, name: "B" });
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ error: "social_unavailable" });
    expect((await call("a", requests)).requests).toEqual([]);
  } finally {
    await db.prepare("DROP TRIGGER fail_consumption").run();
  }
  await call("b", requests, "POST", { code, name: "B" }, 201);
});
