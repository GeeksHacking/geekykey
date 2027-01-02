import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import { guestRoom } from "../../test-support/guest-room.ts";
import { accountKey, socialAccountChange } from "./store.ts";
import { visitRoutes } from "./visit-routes.ts";
import { presence, socketNotifications, type Change } from "./presence.ts";
const bindings = env as typeof env & {
  TEST_MEMORIES_DB: D1Database;
  TEST_MEMORY_MIGRATIONS: D1Migration[];
  TEST_SOCIAL_MIGRATIONS: D1Migration[];
  TEST_VISIT_MIGRATIONS: D1Migration[];
};
const db = bindings.TEST_MEMORIES_DB;
beforeAll(async () => {
  await applyD1Migrations(db, bindings.TEST_MEMORY_MIGRATIONS);
  await applyD1Migrations(db, bindings.TEST_SOCIAL_MIGRATIONS, "social_migrations");
  await applyD1Migrations(db, bindings.TEST_VISIT_MIGRATIONS, "visit_migrations");
});
async function fixture() {
  const { owner, art } = await guestRoom(db);
  const user = (s: string) => (s === "h" ? owner : { ...owner, subject: s });
  const key = (s: string) => accountKey(user(s));
  const changes: Change[] = [];
  const notify = async (change: Change) => {
    changes.push(change);
  };
  const live = presence(db, notify);
  const sid = (s: string) => owner.environment + s;
  for (const s of ["h", "g", "x"]) {
    await socialAccountChange(db, user(s), "activate").run();
    await live.login(user(s), sid(s), Date.now() + 3600000);
  }
  const origin = "https://gk.test";
  let calls = 0;
  const app = visitRoutes(db, {
    ...owner,
    art,
    origin,
    notify,
    async changed() {},
    userLimit: {
      async limit() {
        calls++;
        return { success: true };
      },
    },
    cursorKey: await crypto.subtle.importKey(
      "raw",
      new Uint8Array(32),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    ),
    async session(req) {
      const s = req.headers.get("Cookie");
      return s ? { ...user(s), sessionId: sid(s) } : null;
    },
  });
  async function send(s: string, path: string, method = "GET", body?: unknown) {
    return app.request(origin + "/api/v1/me/social" + path, {
      method,
      headers: { Origin: origin, Cookie: s, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function call(s: string, path: string, method = "GET", body?: unknown, status = 200) {
    const response = await send(s, path, method, body);
    const data = await response.text();
    expect(response.status, path + " " + data).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    return data ? JSON.parse(data) : null;
  }
  async function befriend() {
    const { code } = await call("h", "/introductions", "POST", { name: "Host" }, 201);
    const { id } = await call("g", "/requests", "POST", { name: "Guest", code }, 201);
    return call("h", "/requests/" + id + "/accept", "POST");
  }
  const friend = await befriend();
  const preview = () => call("h", "/previews", "POST", { show_origins: false }, 201);
  const settings = async () =>
    call("h", "/settings", "PUT", {
      revision: 0,
      show_origins: false,
      offline_visits: true,
      preview_id: (await preview()).id,
    });
  const input = { friend_id: friend.id, activity: "room" };
  const ring = { ...input, mode: "doorbell" };
  const offline = { ...input, mode: "offline" };
  const invite = async () => ({ ...input, mode: "invite", preview_id: (await preview()).id });
  const connect = (s: string) => live.connect(sid(s), sid(s), "account");
  return {
    call,
    send,
    friend,
    live,
    connect,
    changes,
    key,
    sid,
    user,
    preview,
    settings,
    ring,
    invite,
    offline,
    befriend,
    art,
    calls: () => calls,
  };
}
const path = (id: string) => "/visits/" + id;
test("only the invited guest can accept, once, with a connected host", async () => {
  const { call, invite, connect, preview, changes } = await fixture();
  const input = await invite();
  const v = await call("h", "/visits", "POST", input, 201);
  expect(v).toMatchObject({ role: "host", state: "pending" });
  const url = path(v.id);
  await call("g", url + "/scene", "GET", undefined, 404);
  await call("h", url + "/accept", "POST", undefined, 404);
  await call("x", url + "/accept", "POST", undefined, 404);
  await call("g", url + "/accept", "POST", undefined, 409);
  await connect("h");
  const active = await call("g", url + "/accept", "POST");
  expect(active).toMatchObject({ role: "guest", state: "active" });
  expect(await call("g", url + "/accept", "POST")).toEqual(active);
  expect((await call("g", url + "/scene")).scene).toEqual((await preview()).scene);
  await call("x", url + "/scene", "GET", undefined, 404);
  await call("g", url, "DELETE", undefined, 204);
  expect(changes.at(-1)).toMatchObject({ id: v.id, reason: "ended" });
  await call("h", "/visits", "POST", input, 409);
});
test("doorbells require host presence, admission and a fresh preview", async () => {
  const { call, connect, ring, preview, settings } = await fixture();
  await call("g", "/visits", "POST", ring, 409);
  await connect("h");
  const url = path((await call("g", "/visits", "POST", ring, 201)).id);
  await call("g", url + "/scene", "GET", undefined, 404);
  const stale = await preview();
  await settings();
  await call("h", url + "/accept", "POST", { preview_id: stale.id }, 409);
  const token = { preview_id: (await preview()).id };
  const active = await call("h", url + "/accept", "POST", token);
  expect(await call("h", url + "/accept", "POST", token)).toEqual(active);
  await call("g", url + "/scene");
});
test("combined router paginates friendships and validates room PUT exactly once", async () => {
  const { call, key, calls } = await fixture();
  await db.batch(
    Array.from({ length: 50 }, (_, i) => {
      const peer = key("peer" + i);
      return [
        db.prepare("INSERT INTO social_accounts VALUES (?)").bind(peer),
        db
          .prepare("INSERT INTO social_pairs VALUES(?,?,?,?,?,?,?,?,1,NULL)")
          .bind(
            crypto.randomUUID(),
            crypto.randomUUID(),
            key("h"),
            peer,
            "Host",
            "Peer",
            crypto.randomUUID(),
            crypto.randomUUID(),
          ),
      ];
    }).flat(),
  );
  const before = calls();
  const page = await call("h", "/friends");
  expect(page.friends).toHaveLength(50);
  const next = "?cursor=" + page.next_cursor;
  expect((await call("h", "/friends" + next)).friends).toHaveLength(1);
  const settings = { revision: 0, offline_visits: false, show_origins: false };
  expect((await call("h", "/settings", "PUT", settings)).revision).toBe(1);
  expect(calls() - before).toBe(3);
  await call("h", "/settings", "PUT", settings, 409);
  await call("h", "/settings" + next, "GET", undefined, 400);
  await call("h", "/visits" + next, "GET", undefined, 400);
});
test("offline admission needs explicit absence, consent and the guest account socket", async () => {
  const { call, live, user, connect, offline, settings, sid, changes } = await fixture();
  const denied = () => call("g", "/visits", "POST", offline, 409);
  await live.absent(user("h"));
  await denied();
  await settings();
  await denied();
  await connect("g");
  await call("g", "/visits", "POST", { ...offline, activity: "greenhouse" }, 400);
  const url = path((await call("g", "/visits", "POST", offline, 201)).id);
  await call("g", url + "/scene");
  await call("h", "/settings", "PUT", { revision: 1, offline_visits: false, show_origins: false });
  expect(changes.at(-1)?.reason).toBe("unavailable");
  await call("g", url + "/scene", "GET", undefined, 404);
  await denied();
  await call("h", "/settings", "PUT", {
    revision: 2,
    offline_visits: true,
    show_origins: false,
    preview_id: (await call("h", "/previews", "POST", { show_origins: false }, 201)).id,
  });
  const again = path((await call("g", "/visits", "POST", offline, 201)).id);
  await live.disconnect(sid("g"));
  await connect("g");
  await call("g", again + "/scene", "GET", undefined, 404);
});
test("second host device, disconnect grace and host return prevent offline access", async () => {
  const { call, live, user, key, connect, offline, settings, sid, changes } = await fixture();
  await settings();
  await connect("g");
  const denied = () => call("g", "/visits", "POST", offline, 409);
  await denied();
  await connect("h");
  await live.login(user("h"), sid("other"), Date.now() + 60000);
  await live.connect(sid("other"), sid("other"), "visit");
  await live.disconnect(sid("h"));
  await live.absent(user("h"));
  await denied();
  expect(await live.renew(sid("other"))).toBe(true);
  await live.disconnect(sid("other"));
  await live.absent(user("h"));
  await denied();
  await db.prepare("UPDATE visit_absence SET after_ms=0 WHERE account=?").bind(key("h")).run();
  const v = await call("g", "/visits", "POST", offline, 201);
  await connect("h");
  expect(changes.at(-1)).toMatchObject({ id: v.id, reason: "unavailable" });
  await call("g", path(v.id) + "/scene", "GET", undefined, 404);
  await call("g", path(v.id) + "/accept", "POST", undefined, 404);
});
test.each(["block", "accept", "race"])("block versus admission, %s first", async (order) => {
  const { call, send, friend, connect, invite, befriend } = await fixture();
  await connect("h");
  const url = path((await call("h", "/visits", "POST", await invite(), 201)).id);
  const block = () => call("h", "/blocks", "POST", { peer_id: friend.peer_id }, 201);
  const accept = () => send("g", url + "/accept", "POST");
  if (order === "accept") expect((await accept()).status).toBe(200);
  const [b, res] = await Promise.all([block(), order === "race" ? accept() : undefined]);
  if (res) expect([200, 404]).toContain(res.status);
  expect((await accept()).status).toBe(404);
  await call("g", url + "/scene", "GET", undefined, 404);
  await call("h", "/blocks/" + b.id, "DELETE", undefined, 204);
  expect((await befriend()).id).not.toBe(friend.id);
  await call("g", url + "/scene", "GET", undefined, 404);
  expect((await call("g", "/visits")).visits).toEqual([]);
});
test("simultaneous invitations and blocks leave no surviving visit", async () => {
  const { call, send, friend, connect, invite, changes } = await fixture();
  await connect("h");
  const guest = (await call("g", "/friends")).friends[0];
  const inputs = await Promise.all([invite(), invite()]);
  const results = await Promise.all(inputs.map((body) => send("h", "/visits", "POST", body)));
  expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  const [v] = (await call("g", "/visits")).visits;
  await call("g", path(v.id) + "/accept", "POST");
  await Promise.all([
    call("g", "/blocks", "POST", { peer_id: guest.peer_id }, 201),
    call("h", "/blocks", "POST", { peer_id: friend.peer_id }, 201),
  ]);
  expect(changes.at(-1)).toMatchObject({ id: v.id, reason: "unavailable" });
  await call("g", path(v.id) + "/scene", "GET", undefined, 404);
});
test.each(["logout", "deletion", "removal", "clear", "expiry"])(
  "%s ends an active visit",
  async (reason) => {
    const { call, connect, invite, live, user, sid, friend, changes } = await fixture();
    await connect("h");
    const url = path((await call("h", "/visits", "POST", await invite(), 201)).id);
    await call("g", url + "/accept", "POST");
    if (reason === "logout") await live.logout(sid("h"));
    if (reason === "deletion") await live.commit(socialAccountChange(db, user("h"), "delete"));
    if (reason === "removal") await call("g", "/friends/" + friend.id, "DELETE", undefined, 204);
    if (reason === "clear")
      await live.commit(
        db
          .prepare("UPDATE memory_spaces SET space='null' WHERE environment=?")
          .bind(user("h").environment),
      );
    if (reason === "expiry") {
      await db.prepare("UPDATE visit_sessions SET expires=0 WHERE id=?").bind(sid("h")).run();
      await live.purge();
      expect(changes.at(-1)?.reason).toBe("expired");
    }
    await call("g", url + "/scene", "GET", undefined, 404);
    expect((await call("g", "/visits")).visits).toEqual([]);
  },
);

test("return closes the offline view before authorizing a new doorbell", async () => {
  const { call, live, user, connect, offline, settings, sid, ring, key } = await fixture();
  await settings();
  await connect("g");
  await live.absent(user("h"));
  const v = await call("g", "/visits", "POST", offline, 201);
  const accounts: string[] = [];
  const returning = presence(
    db,
    socketNotifications({
      async account(account, frame) {
        accounts.push(account);
        expect(frame).toEqual({ type: "changed", resource: "visits" });
      },
      async refresh() {
        throw new Error("unexpected refresh");
      },
      async close(id, frame, code) {
        expect([id, frame, code]).toEqual([v.id, { type: "ended", reason: "unavailable" }, 4000]);
        await call("g", path(id) + "/scene", "GET", undefined, 404);
        expect(
          await db.prepare("SELECT id FROM visit_online WHERE account=?").bind(key("h")).first(),
        ).toBeNull();
      },
    }),
  );
  expect(await returning.connect(sid("h"), sid("h"), "account")).toBe(true);
  expect(accounts.sort()).toEqual([key("h"), key("g")].sort());
  await call("g", "/visits", "POST", ring, 201);
});

test("hosted visits stay closed and session loss denies the local router", async () => {
  expect((await exports.default.fetch("https://gk.test/api/v1/me/social/visits")).status).toBe(404);
  const { call, live, sid } = await fixture();
  await live.logout(sid("h"));
  await call("h", "/visits", "GET", undefined, 401);
});
test("a declined doorbell cannot be accepted or reveal a scene", async () => {
  const { call, ring, connect, preview } = await fixture();
  await connect("h");
  const url = path((await call("g", "/visits", "POST", ring, 201)).id);
  await call("h", url, "DELETE", undefined, 204);
  await call("h", url + "/accept", "POST", { preview_id: (await preview()).id }, 404);
  await call("g", url + "/scene", "GET", undefined, 404);
});
test("preview binds origins and artwork, and simultaneous accepts never extend the deadline", async () => {
  const { call, invite, art, connect } = await fixture();
  const stale = await invite();
  art.revision++;
  await call("h", "/visits", "POST", stale, 409);
  const wrong = await call("h", "/previews", "POST", { show_origins: true }, 201);
  await call("h", "/visits", "POST", { ...stale, preview_id: wrong.id }, 409);
  const v = await call("h", "/visits", "POST", await invite(), 201);
  expect(Date.parse(v.expires_at) - Date.now()).toBeLessThanOrEqual(600000);
  await connect("h");
  const accept = () => call("g", path(v.id) + "/accept", "POST");
  const [a, b] = await Promise.all([accept(), accept()]);
  expect(a).toEqual(b);
  expect(Date.parse(a.expires_at) - Date.now()).toBeLessThanOrEqual(1800000);
  const view = await call("g", path(v.id) + "/scene");
  expect(Date.parse(view.lease_expires_at) - Date.now()).toBeLessThanOrEqual(30000);
  await db.prepare("UPDATE visits SET expires=0 WHERE id=?").bind(v.id).run();
  await call("g", path(v.id) + "/scene", "GET", undefined, 404);
  await call("g", path(v.id) + "/accept", "POST", undefined, 404);
  await call("h", "/visits", "POST", await invite(), 201);
});
test("host return racing offline admission always leaves the room closed", async () => {
  const { call, send, connect, live, user, offline, settings } = await fixture();
  await settings();
  await connect("g");
  await live.absent(user("h"));
  const [response] = await Promise.all([send("g", "/visits", "POST", offline), connect("h")]);
  expect([201, 409]).toContain(response.status);
  expect((await call("g", "/visits")).visits).toEqual([]);
});

test("failed delivery cannot starve the next page of revocations", async () => {
  const host = crypto.randomUUID();
  await db.batch(
    Array.from({ length: 51 }, (_, i) =>
      db
        .prepare("INSERT INTO visit_changes(id,host,guest,reason) VALUES(?,?,?, 'ended')")
        .bind(String(i), host, "guest"),
    ),
  );
  const sent: string[] = [];
  await presence(db, async (change) => {
    if (change.host !== host) return;
    if (change.id === "0") throw new Error("offline");
    sent.push(change.id);
  }).flush();
  expect(sent).toContain("50");
  const retry: string[] = [];
  await presence(db, async (change) => {
    if (change.host === host) retry.push(change.id);
  }).flush();
  expect(retry).toEqual(["0"]);
});

test("a failed offline revocation keeps the returning host unavailable until retry", async () => {
  const { call, live, user, connect, offline, settings, sid, key } = await fixture();
  await settings();
  await connect("g");
  await live.absent(user("h"));
  const v = await call("g", "/visits", "POST", offline, 201);
  const returning = presence(db, async (change) => {
    if (change.id === v.id) throw new Error("delivery failed");
  });
  expect(await returning.connect(sid("h"), "first-" + sid("h"), "account")).toBe(false);
  expect(
    await db.prepare("SELECT id FROM visit_online WHERE account=?").bind(key("h")).first(),
  ).toBeNull();
  expect(await live.connect(sid("h"), sid("h"), "account")).toBe(true);
});
