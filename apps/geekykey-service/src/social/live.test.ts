import {
  applyD1Migrations,
  evictDurableObject,
  runInDurableObject,
  runDurableObjectAlarm,
  type D1Migration,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, test, afterEach } from "vitest";
import { guestRoom, space } from "../../test-support/guest-room.ts";
import { saveSpace } from "../memories/space.ts";
import { coordination, liveRoutes, type Channels } from "./live.ts";
import { socialAccountChange, accountKey } from "./store.ts";

const bindings = env as typeof env &
  Channels & {
    TEST_LIVE_DB: D1Database;
    TEST_MEMORY_MIGRATIONS: D1Migration[];
    TEST_SOCIAL_MIGRATIONS: D1Migration[];
    TEST_VISIT_MIGRATIONS: D1Migration[];
    TEST_LIVE_MIGRATIONS: D1Migration[];
  };
const db = bindings.TEST_LIVE_DB;
beforeAll(async () => {
  await applyD1Migrations(db, bindings.TEST_MEMORY_MIGRATIONS);
  await applyD1Migrations(db, bindings.TEST_SOCIAL_MIGRATIONS, "social_migrations");
  await applyD1Migrations(db, bindings.TEST_VISIT_MIGRATIONS, "visit_migrations");
  await applyD1Migrations(db, bindings.TEST_LIVE_MIGRATIONS, "live_migrations");
});
const sockets: { ws: WebSocket; closed: Promise<number> }[] = [];
afterEach(async () => {
  const clients = sockets.splice(0);
  for (const { ws } of clients) ws.close();
  await Promise.all(clients.map((c) => c.closed));
  await expect
    .poll(() => db.prepare("SELECT count(*) n FROM visit_devices").first("n"), { interval: 10 })
    .toBe(0);
  await coordination(db, bindings).flush();
});
function client(response: Response) {
  expect(response.status).toBe(101);
  const ws = response.webSocket!;

  const messages: string[] = [];
  ws.addEventListener("message", (e) => {
    messages.push(String(e.data));
  });
  const closed = new Promise<number>((resolve) =>
    ws.addEventListener("close", (e) => {
      resolve(e.code);
      ws.close();
    }),
  );
  sockets.push({ ws, closed });
  ws.accept();
  async function next(type: string) {
    await expect.poll(() => messages.length, { interval: 5, timeout: 1500 }).toBeGreaterThan(0);
    const f = JSON.parse(messages.shift()!);
    expect(f.type, JSON.stringify(f)).toBe(type);
    return f;
  }
  const send = (data: object) =>
    ws.send(JSON.stringify({ operation_id: crypto.randomUUID(), ...data }));
  return { ws, next, send, closed, messages };
}

async function fixture(activity = "greenhouse") {
  const { owner, art } = await guestRoom(db);
  const user = (s: string) =>
    s === "h" || s === "other-host-session" ? owner : { ...owner, subject: s };
  const sid = (s: string) => owner.environment + s;
  const { live, flush } = coordination(db, bindings);
  for (const s of ["h", "g", "x"]) {
    await socialAccountChange(db, user(s), "activate").run();
    await live.login(user(s), sid(s), Date.now() + 3600000);
  }
  const origin = "https://gk.test";
  const app = liveRoutes(
    db,
    {
      ...owner,
      origin,
      art,
      async changed() {},
      userLimit: {
        async limit() {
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
    },
    bindings,
  );
  function request(
    s: string,
    path: string,
    method = "GET",
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    return app.request(origin + "/api/v1/me/social" + path, {
      method,
      headers: { Origin: origin, Cookie: s, "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function post(s: string, path: string, body?: unknown) {
    const r = await request(s, path, "POST", body);
    expect(r.ok, path + " " + r.status).toBe(true);
    return JSON.parse(await r.text());
  }
  const { code } = await post("h", "/introductions", { name: "host" });
  const req = await post("g", "/requests", { name: "guest", code });
  const friend = await post("h", "/requests/" + req.id + "/accept");
  const preview = await post("h", "/previews", { show_origins: false });
  const { id } = await post("h", "/visits", {
    friend_id: friend.id,
    activity,
    mode: "invite",
    preview_id: preview.id,
  });
  const path = "/visits/" + id;
  const socket = (s: string, url = path + "/socket", headers = {}) =>
    request(s, url, "GET", undefined, { Upgrade: "websocket", ...headers });
  const account = client(await socket("h", "/socket"));
  const accept = () => post("g", path + "/accept");
  const stub = bindings.games.getByName(id);
  async function join() {
    await accept();
    const h = client(await socket("h"));
    await h.next("snapshot");
    const g = client(await socket("g"));
    const host = await h.next("snapshot"),
      guest = await g.next("snapshot");
    return { h, g, host, guest };
  }
  return {
    art,
    post,
    socket,
    request,
    accept,
    join,
    account,
    friend,
    id,
    stub,
    path,
    live,
    flush,
    sid,
    owner,
  };
}

test("upgrades require an exact origin, active session, admission and a vacant seat", async () => {
  const { request, socket, accept, account, path } = await fixture();
  expect((await request("h", "/socket")).status).toBe(426);
  expect((await socket("h", "/socket", { Origin: "https://wrong.test" })).status).toBe(403);
  expect((await socket("", "/socket")).status).toBe(401);
  expect((await socket("g")).status).toBe(404);
  await accept();
  expect(await account.next("changed")).toEqual({ type: "changed", resource: "visits" });
  expect((await socket("x")).status).toBe(404);
  expect((await socket("h", path + "/socket?role=guest")).status).toBe(400);
  const both = await Promise.all([socket("h"), socket("h")]);
  expect(both.map((r) => r.status).sort()).toEqual([101, 409]);
  const h = client(both.find((r) => r.status === 101)!);
  expect((await h.next("snapshot")).role).toBe("host");
});
test("a hibernated visit keeps its board and checks permission on renewal", async () => {
  const { join, stub, friend } = await fixture();
  const { h, g, host } = await join();
  await evictDurableObject(stub);
  await runDurableObjectAlarm(stub);
  expect((await h.next("snapshot")).board).toEqual(host.board);
  await g.next("snapshot");
  await db.prepare("DELETE FROM social_pairs WHERE friend_id=?").bind(friend.id).run();
  g.send({ type: "share", round: host.board.round });
  expect(await g.next("ended")).toEqual({ type: "ended", reason: "unavailable" });
  expect(await h.closed).toBe(4000);
});

test("concurrent steps cannot share a cell, and movement, bounds and obstacles are authoritative", async () => {
  const { join } = await fixture("room");
  const { h, g, host } = await join();
  expect(host.board).toBeNull();
  expect(host.players).toEqual([
    { role: "host", connected: true, x: 0, z: -2 },
    { role: "guest", connected: true, x: -1, z: -1 },
  ]);
  h.send({ type: "walk", direction: "north" });
  g.send({ type: "walk", direction: "south" });
  for (const c of [h, g]) expect((await c.next("error")).error).toBe("action_unavailable");
  h.send({ type: "walk", direction: "south", role: "guest", x: 1 });
  expect((await h.next("error")).error).toBe("validation_failed");
  h.send({ type: "walk", direction: "south" });
  g.send({ type: "walk", direction: "east" });
  const snapshots = await Promise.all([h.next("snapshot"), g.next("snapshot")]);
  expect(snapshots[0].players).toEqual(snapshots[1].players);
  expect(
    snapshots[0].players.filter((p: { x: number; z: number }) => p.x === 0 && p.z === -1),
  ).toHaveLength(1);
  const winner = snapshots[0].players[0].z === -1 ? h : g;
  expect((await winner.next("ack")).seq).toBe(snapshots[0].seq);
  expect((await (winner === h ? g : h).next("error")).error).toBe("action_unavailable");
});
test("clues stay private until shared and only an owned tile in the current round turns", async () => {
  const { join } = await fixture();
  const { h, g, host, guest } = await join();
  expect(host.board.shared_clue).toBeNull();
  expect(guest.board.shared_clue).toBeNull();
  const { round, tiles } = host.board;
  const turn = { type: "turn", round, tile: tiles[0].id };
  h.send(turn);
  g.send({ ...turn, round: "stale" });
  for (const c of [h, g]) expect((await c.next("error")).error).toBe("action_unavailable");
  g.send({ ...turn, solved: true });
  expect((await g.next("error")).error).toBe("validation_failed");
  g.send(turn);
  expect((await h.next("snapshot")).board.tiles[0].turns).toBe(1);
  await g.next("snapshot");
  await g.next("ack");
  h.send({ type: "share", round });
  expect((await g.next("snapshot")).board.shared_clue).toBe(host.board.clue);
  expect((await h.next("snapshot")).board.shared_clue).toBeNull();
  await h.next("ack");
});
test("disconnect pauses play, preserves the board and never replays a wave after reconnect", async () => {
  const { join, socket, stub } = await fixture();
  const { h, g, host } = await join();
  const wave = { type: "wave", operation_id: crypto.randomUUID() };
  g.send(wave);
  for (const c of [h, g]) {
    expect(await c.next("wave")).toEqual({ type: "wave", role: "guest" });
    await c.next("snapshot");
  }
  const ack = await g.next("ack");
  g.ws.close();
  const paused = await h.next("snapshot");
  expect(paused.players[1].connected).toBe(false);
  h.send({ type: "wave" });
  expect((await h.next("error")).error).toBe("action_unavailable");
  await evictDurableObject(stub);
  await runDurableObjectAlarm(stub);
  expect((await h.next("snapshot")).lease_expires_at).toBe(paused.lease_expires_at);
  const back = client(await socket("g"));
  expect((await h.next("snapshot")).board).toEqual(host.board);
  await back.next("snapshot");
  const retry = { ...wave, operation_id: wave.operation_id.toUpperCase() };
  back.send(retry);
  expect(await back.next("ack")).toEqual(ack);
  back.send({ ...retry, type: "walk", direction: "east" });
  expect((await back.next("error")).error).toBe("operation_conflict");
  expect(h.messages).toEqual([]);
});
test("an owner save replaces only the approved scene, then a block closes both sockets", async () => {
  const { owner, art, join, flush, request, friend, socket } = await fixture();
  const { h, g } = await join();
  expect(
    await saveSpace(
      db,
      owner,
      { revision: 1, space: { ...space, layout: { left: null, right: null } } },
      art.compatible,
    ),
  ).toEqual({ revision: 2 });
  await flush();
  for (const c of [h, g]) {
    const snapshot = await c.next("snapshot");
    expect(snapshot.scene.left).toBeNull();
    expect(JSON.stringify(snapshot)).not.toMatch(/private|subject|issuer|environment/);
  }
  expect((await request("h", "/blocks", "POST", { peer_id: friend.peer_id })).status).toBe(201);
  for (const c of [h, g]) {
    expect((await c.next("ended")).reason).toBe("unavailable");
    expect(await c.closed).toBe(4000);
  }
  expect((await socket("g")).status).toBe(404);
});
test.each(["frame", "disconnect", "reconnect", "alarm"])(
  "a late %s cannot extend an expired lease",
  async (event) => {
    const { join, stub, socket, path, request } = await fixture();
    const { h, g } = await join();
    if (event === "reconnect") {
      g.ws.close();
      await h.next("snapshot");
    }
    await runInDurableObject(stub, (_, state) => {
      const m = state.storage.kv.get<{ seats: { guest: { until: number } } }>("match")!;
      m.seats.guest.until = Date.now();
      state.storage.kv.put("match", m);
    });
    if (event === "frame") h.send({ type: "wave" });
    if (event === "disconnect") g.ws.close();
    if (event === "alarm") await runDurableObjectAlarm(stub);
    if (event === "reconnect") expect((await socket("g")).status).not.toBe(101);
    expect((await h.next("ended")).reason).toBe("expired");
    expect(await h.closed).toBe(4000);
    await expect.poll(async () => (await request("h", path + "/scene")).status).toBe(404);
  },
);
test("expired session denies upgrades and closes every affected connection on purge", async () => {
  const { join, account, live, sid, socket } = await fixture();
  const { h, g } = await join();
  await db.prepare("UPDATE visit_sessions SET expires=0 WHERE id=?").bind(sid("h")).run();
  expect((await socket("h")).status).toBe(401);
  await live.purge();
  expect(await account.closed).toBe(4000);
  for (const c of [h, g]) expect((await c.next("ended")).reason).toBe("expired");
});
test("a removal racing a reconnect wins regardless of admission order", async () => {
  const { join, socket, friend, request } = await fixture();
  const { h, g } = await join();
  g.ws.close();
  await h.next("snapshot");
  const [back, removed] = await Promise.all([
    socket("g"),
    request("h", "/friends/" + friend.id, "DELETE"),
  ]);
  expect(removed.status).toBe(204);
  if (back.status === 101) expect(await client(back).closed).toBe(4000);
  else expect(back.status).toBe(404);
  expect(await h.closed).toBe(4000);
  expect((await socket("g")).status).toBe(404);
});
test("account sockets take no commands and logout closes only the revoked session", async () => {
  const { account, owner, live, sid, socket } = await fixture();
  const other = client(await socket("g", "/socket"));
  const second = client(await socket("h", "/socket"));
  account.send({ type: "wave" });
  expect(await account.closed).toBe(4000);
  await live.logout(sid("h"));
  expect(await second.closed).toBe(4000);
  await bindings.accounts.getByName(accountKey({ ...owner, subject: "g" })).changed("friends");
  expect((await other.next("changed")).resource).toBe("visits");
  // Outbox delivery is at least once.
  await expect
    .poll(() => other.messages.map((raw) => JSON.parse(raw).resource))
    .toContain("friends");
});
test("binary, oversized and malformed frames cannot act, repeated flooding closes access", async () => {
  const { join } = await fixture();
  const { h, g } = await join();
  for (const frame of [new Uint8Array(2), "a".repeat(1025), "{"]) {
    h.ws.send(frame);
    expect(await h.next("error")).toEqual({
      type: "error",
      operation_id: null,
      error: "validation_failed",
    });
  }
  for (let i = 0; i < 21; i++) h.ws.send("{}");
  expect(await h.closed).toBe(4000);
  expect((await g.next("ended")).reason).toBe("unavailable");
});

test("walking does not postpone the renewal alarm", async () => {
  const { join, stub } = await fixture();
  const { h, g } = await join();
  const before = await runInDurableObject(stub, (_, state) => state.storage.getAlarm());
  h.send({ type: "walk", direction: "south" });
  await h.next("snapshot");
  await h.next("ack");
  await g.next("snapshot");
  expect(await runInDurableObject(stub, (_, state) => state.storage.getAlarm())).toBe(before);
});
test("a missing device at renewal closes both players immediately", async () => {
  const { join, stub, sid } = await fixture();
  const { h, g } = await join();
  await db
    .prepare("DELETE FROM visit_devices WHERE session=? AND kind='visit'")
    .bind(sid("g"))
    .run();
  await runDurableObjectAlarm(stub);
  expect((await g.next("ended")).reason).toBe("unavailable");
  expect(await h.closed).toBe(4000);
});
test("losing object state cannot replace a visit with a fresh game", async () => {
  const { join, stub, socket } = await fixture();
  const { h, g } = await join();
  await runInDurableObject(stub, (_, state) => state.storage.deleteAll());
  await evictDurableObject(stub);
  h.send({ type: "wave" });
  expect((await g.next("ended")).reason).toBe("unavailable");
  expect(await h.closed).toBe(4000);
  await expect.poll(async () => (await socket("g")).status).toBe(404);
});
test("a missed removal notification cannot authorize a command retry", async () => {
  const { join, friend } = await fixture();
  const { h, g } = await join();
  const action = { type: "wave", operation_id: crypto.randomUUID() };
  h.send(action);
  for (const c of [h, g]) {
    await c.next("wave");
    await c.next("snapshot");
  }
  await h.next("ack");
  await db.prepare("DELETE FROM social_pairs WHERE friend_id=?").bind(friend.id).run();
  h.send(action);
  expect((await h.next("ended")).reason).toBe("unavailable");
  expect(await g.closed).toBe(4000);
});

test("offline visits stay on HTTP and host return invalidates the guest before admission", async () => {
  const { request, post, account, path, friend, owner, live, socket } = await fixture("room");
  expect((await request("h", path, "DELETE")).status).toBe(204);
  const preview = await post("h", "/previews", { show_origins: false });
  expect(
    (
      await request("h", "/settings", "PUT", {
        revision: 0,
        show_origins: false,
        offline_visits: true,
        preview_id: preview.id,
      })
    ).status,
  ).toBe(200);
  account.ws.close();
  await account.closed;
  await expect
    .poll(() =>
      db
        .prepare("SELECT count(*) n FROM visit_online WHERE account=?")
        .bind(accountKey(owner))
        .first("n"),
    )
    .toBe(0);
  await db
    .prepare("UPDATE visit_absence SET after_ms=0 WHERE account=?")
    .bind(accountKey(owner))
    .run();
  await live.absent(owner);
  const guest = client(await socket("g", "/socket"));
  const { id } = await post("g", "/visits", {
    friend_id: friend.id,
    activity: "room",
    mode: "offline",
  });
  await guest.next("changed");
  const visit = "/visits/" + id;
  expect((await socket("g", visit + "/socket")).status).toBe(404);
  expect((await request("g", visit + "/scene")).status).toBe(200);
  client(await socket("h", "/socket"));
  expect((await guest.next("changed")).resource).toBe("visits");
  expect((await request("g", visit + "/scene")).status).toBe(404);
});
test("explicit leave ends both seats and never reopens on reconnect", async () => {
  const { join, path, request, socket } = await fixture("room");
  const { h, g } = await join();
  expect((await request("g", path, "DELETE")).status).toBe(204);
  for (const c of [h, g]) {
    expect((await c.next("ended")).reason).toBe("ended");
    expect(await c.closed).toBe(4000);
  }
  expect((await socket("h")).status).toBe(404);
});

test("a second valid Portal session cannot take over the original seat during grace", async () => {
  const { join, live, owner, sid, socket } = await fixture();
  const { h, g } = await join();
  await live.login(owner, sid("other-host-session"), Date.now() + 3600000);
  h.ws.close();
  await g.next("snapshot");
  expect((await socket("other-host-session")).status).toBe(404);
  const back = client(await socket("h"));
  expect((await back.next("snapshot")).role).toBe("host");
});
test("a block racing an initial join prevents any further admission", async () => {
  const { accept, socket, friend, request } = await fixture();
  await accept();
  const [response, block] = await Promise.all([
    socket("g"),
    request("h", "/blocks", "POST", { peer_id: friend.peer_id }),
  ]);
  expect(block.status).toBe(201);
  if (response.status === 101) expect(await client(response).closed).toBe(4000);
  else expect(response.status).toBe(404);
  expect((await socket("h")).status).toBe(404);
});

test("guestbook updates notify only the owner and carry no entry data", async () => {
  const { socket, post, request, account, path, accept } = await fixture("room");
  await accept();
  await account.next("changed");
  const guest = client(await socket("g", "/socket"));
  const entry = await post("g", path + "/guestbook", {
    operation_id: crypto.randomUUID(),
    kind: "heart",
  });
  const notice = { type: "changed", resource: "guestbook" };
  expect(await account.next("changed")).toEqual(notice);
  expect(await (await request("h", "/guestbook")).json()).toEqual({ entries: [entry] });
  expect((await request("h", "/guestbook", "DELETE")).status).toBe(204);
  expect(await account.next("changed")).toEqual(notice);
  expect(await (await request("h", "/guestbook")).json()).toEqual({ entries: [] });
  expect(guest.messages).toEqual([]);
});
