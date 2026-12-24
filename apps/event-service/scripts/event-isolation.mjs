import { serve } from "@hono/node-server";
import { createBaseApp } from "../src/base-app.ts";
import { claimsStandInRoutes } from "../src/claims-stand-in/routes.ts";
import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createConnection } from "mysql2/promise";
import { createDbPool } from "../src/db/pool.ts";
import { migrate } from "../src/db/migrate.ts";
import { stations, passportStations, taps, userKinds, users } from "../src/event/schema.ts";
import { tokenKinds, tokens } from "../src/claims-stand-in/schema.ts";
const owner = crypto.randomUUID();
const issuer = "https://portal.test/";
const screens = "https://key.test";

const claimsKey = "c".repeat(64);
const writer = "gk_wri_" + "d".repeat(64);
const uid = "04A1B2C3D4E5F6";
const organizer = crypto.randomUUID();
const admin = crypto.randomUUID();
const viewer = crypto.randomUUID();

async function start(t, script, settings) {
  const child = fork(script, { cwd: dirname(dirname(script)), env: {}, execArgv: [] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit");
    }
  });
  child.send(settings);
  const [ready] = await Promise.race([
    once(child, "message"),
    once(child, "exit").then(([code]) => {
      throw new Error(script + " exited before listening: " + code);
    }),
    delay(30000, null, { ref: false }).then(() => {
      throw new Error(script + " startup timeout");
    }),
  ]);
  return {
    ...ready,
    request(path, init) {
      const { pathname, search } = new URL(path, ready.url);
      return fetch(ready.url + pathname + search, {
        ...init,
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      });
    },
  };
}

// Never use the checkout's .env, shared test database or a fixed host port.
async function disposableTiDB(t) {
  const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();
  const id = docker("run", "--rm", "-d", "-p", "127.0.0.1::4000", "pingcap/tidb:v8.5.3");
  t.after(() => docker("rm", "-f", id));
  const address = docker("port", id, "4000/tcp");
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  for (let i = 0; i < 60; i++) {
    try {
      docker("exec", id, "curl", "-sf", "http://127.0.0.1:10080/status");
      return "mysql://root@" + address + "/";
    } catch {
      await delay(500);
    }
  }
  assert.fail("TiDB did not start");
}

async function databaseFor(t, root, id) {
  const sql = await createConnection(root);
  try {
    await sql.query("CREATE DATABASE ??", [id]);
  } finally {
    await sql.end();
  }
  const database = root + id;
  const migrator = id !== "shared" && process.env.ISOLATION_MIGRATOR;
  if (migrator) {
    execFileSync(process.execPath, [migrator], { env: { TIDB_MIGRATION_URL: database } });
    const connection = await createConnection(database);
    try {
      const [tables] = await connection.query("SHOW TABLES");
      const names = tables.map((row) => Object.values(row)[0]);
      assert.ok(!names.includes("tokens") && !names.includes("token_kinds"));
    } finally {
      await connection.end();
    }
  } else {
    await migrate(database);
  }
  const pool = createDbPool(database);
  t.after(() => pool.close());

  return { database, db: pool.db };
}

async function sharedHost(t, root) {
  const { db } = await databaseFor(t, root, "shared");
  const host = createBaseApp();
  host.use(async (c, next) => {
    c.set("db", db);
    await next();
  });
  host.route("/claims-stand-in/v1", claimsStandInRoutes({ key: claimsKey }));
  const server = serve({ fetch: host.fetch, hostname: "127.0.0.1", port: 0 });
  t.after(() => server.close());
  await once(server, "listening");
  return { db, url: "http://127.0.0.1:" + server.address().port };
}

async function event(t, root, id, key, organizerId) {
  const { database, db } = await databaseFor(t, root, id);
  const app = await start(t, resolve(import.meta.dirname, "isolation-event.mjs"), {
    database,
    id,
    key,
    organizerId,
    legacy: process.env.ISOLATION_LEGACY_EVENT === "1",
    screens,
    uid,
  });
  if (process.env.ISOLATION_LEGACY_EVENT !== "1") {
    assert.equal((await app.request("/claims-stand-in/v1/owners", post({ uids: [] }))).status, 404);
    assert.equal((await app.request("/claims-stand-in/v1/token-kinds")).status, 404);
  }
  const stationKey = "gk_sta_" + id;
  await db.insert(stations).values({
    id,
    label: id,
    apiKeyHash: createHash("sha256").update(stationKey).digest("hex"),
    game: "passport",
  });
  await db.insert(passportStations).values({ stationId: id, name: id });
  const url = "https://" + id + ".test";
  return {
    db,
    stationKey,
    app,
    entry: {
      id,
      token_kinds: id === "alpha" ? "event" : "off",
      name: id,
      url: app.url,
      public_url: url,
      portal_sign_in: true,
    },
  };
}

function cookie(response, name) {
  const header = response.headers
    .getSetCookie()
    .find((value) => value.startsWith("__Host-" + name + "="));
  assert.ok(header, "Missing " + name + " on " + response.status);
  return header.split(";")[0];
}

function location(response) {
  assert.equal(response.status, 303);
  return new URL(response.headers.get("Location"));
}

function post(body, headers = {}) {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}

async function me(app, Cookie) {
  const response = await app.request("/api/v1/me", { headers: { Cookie } });
  assert.equal(response.status, 200);
  return response.json();
}

test("an event reset preserves shared token records and the other event", async (t) => {
  const root = await disposableTiDB(t);
  const aKey = "a".repeat(64),
    bKey = "b".repeat(64);
  const shared = await sharedHost(t, root);
  const a = await event(t, root, "alpha", aKey, organizer);
  const b = await event(t, root, "bravo", bKey, owner);

  const key = await start(
    t,
    resolve(
      process.env.ISOLATION_KEY_SERVICE ?? resolve(import.meta.dirname, "../../geekykey-service"),
      "test-support/isolation-key.mjs",
    ),
    {
      issuer,
      screens,
      claimsKey,
      claimsOrigin: shared.url,
      writer,
      admin,
      viewer,
      entries: [a.entry, b.entry],
      aKey,
      bKey,
    },
  );
  async function login(event, userId, session = "") {
    const start = await event.app.request(event.entry.public_url + "/auth/login");
    const next = location(start);
    assert.equal(next.origin, screens);
    let response = await key.request(next, { headers: { Cookie: session } });
    if (!session) {
      const authorize = location(response);
      assert.equal(authorize.origin, new URL(issuer).origin);
      const redirect = await key.request(authorize, { headers: { "x-fixture-user": userId } });
      const callback = location(redirect);
      assert.equal(callback.origin, screens);
      response = await key.request(callback, {
        headers: { Cookie: cookie(response, "gk_portal_login") },
      });
      session = cookie(response, "gk_session");
    }
    const link = location(response);
    assert.equal(link.origin, event.entry.public_url);
    const loginPayload = { login_link: link.hash.slice("#login=".length) };
    if (event === a && userId === owner) {
      const other = await b.app.request("/auth/login");
      const wrong = await b.app.request(
        "/auth/login-link",
        post(loginPayload, { Cookie: cookie(other, "event_login") }),
      );
      assert.equal(wrong.status, 401);
      assert.equal((await wrong.json()).error, "invalid_login_link");
    }
    const finish = await event.app.request(
      "/auth/login-link",
      post(loginPayload, { Cookie: cookie(start, "event_login") }),
    );
    assert.equal(finish.status, 200);
    const local = cookie(finish, "event_session");
    assert.equal((await me(event.app, local)).user.id, userId);
    return { session, local };
  }

  const first = await login(a, owner);
  const second = await login(b, owner, first.session);
  assert.equal(await (await key.request("/fixture/authorizations")).json(), 1);
  assert.equal((await me(a.app, first.local)).user.role, "participant");
  assert.equal((await me(b.app, second.local)).user.role, "organizer");
  assert.equal(
    (await b.app.request("/api/v1/me", { headers: { Cookie: first.local } })).status,
    401,
  );
  const reset = (Cookie) =>
    a.app.request("/api/v1/admin/participants/reset", post({ confirm: "reset" }, { Cookie }));
  assert.equal((await reset(first.local)).status, 403);
  const manager = await login(a, organizer);
  // A serial log can recover a write that never reached the upload endpoint.
  const backup = key.backup;
  assert.equal(backup.tokens.length, 1);
  for (const [id, totals, details] of [
    [admin, 200, 200],
    [viewer, 200, 403],
    [organizer, 403, 403],
  ]) {
    const { session, local } = id === organizer ? manager : await login(a, id);
    assert.equal(
      (await me(a.app, local)).user.role,
      id === organizer ? "organizer" : "participant",
    );
    const get = (path) =>
      key.request("/api/v1/admin/token-kinds" + path, { headers: { Cookie: session } });
    assert.equal((await get("")).status, totals);
    assert.equal((await get("/tokens")).status, details);
    const load = await key.request(
      "/api/v1/admin/token-kinds",
      post({ tokens: backup.tokens }, { Cookie: session }),
    );
    assert.equal(load.status, details);
  }
  const upload = await key.request(
    "/api/v1/token-writer/tokens",
    post(
      { tokens: [{ uid, kind: "E", written_ago_ms: 100 }] },
      { Authorization: "Bearer " + writer },
    ),
  );
  assert.equal(upload.status, 200);
  const claim = await key.request("/api/v1/tokens/" + uid + "/claim", {
    method: "POST",
    headers: { Cookie: first.session },
  });
  assert.equal(claim.status, 201);
  const { token } = await claim.json();
  for (const [secret, station, status, error] of [
    [bKey, "alpha", 401, "invalid_event_service_key"],
    [aKey, "bravo", 400, "validation_failed"],
  ]) {
    const rejected = await a.app.request(
      "/geekykey/v1/taps",
      post(
        {
          station_id: station,
          taps: [{ client_tap_id: "wrong", user_id: owner, tapped_at: null, kind: null }],
        },
        { Authorization: "Bearer " + secret },
      ),
    );
    assert.equal(rejected.status, status);
    const body = await rejected.json();
    assert.equal(body.error, error);
    if (status === 400) assert.deepEqual(body.issues[0].path, ["station_id"]);
  }
  for (const e of [a, b]) {
    assert.deepEqual(await e.db.select().from(taps), []);
    const tap = await key.request(
      "/api/v1/taps",
      post(
        { taps: [{ client_tap_id: "tap-1", uid }] },
        { Authorization: "Bearer " + e.stationKey },
      ),
    );
    assert.equal(tap.status, 200, `tap at ${e.entry.id} returned ${tap.status}`);
    const result = await tap.json();
    assert.equal(result.station_id, e.entry.id);
    assert.equal(result.results[0].status, "accepted");
    const rows = await e.db.select().from(taps);
    assert.deepEqual(
      rows.map((row) => row.userId),
      [owner],
    );
    assert.deepEqual(
      await e.db.select({ userId: userKinds.userId, kind: userKinds.kind }).from(userKinds),
      e === a ? [{ userId: owner, kind: "R" }] : [],
    );
  }
  const records = async () => ({
    claims: await shared.db.select().from(tokens),
    kinds: await shared.db.select().from(tokenKinds).orderBy(tokenKinds.uid),
    users: await b.db.select().from(users).orderBy(users.id),
    taps: await b.db.select().from(taps),
    profile: await me(b.app, second.local),
  });
  const before = await records();
  assert.equal(before.claims.length, 1);
  assert.equal(before.claims[0].userId, owner);
  if (!process.env.ISOLATION_MIGRATOR)
    for (const { db } of [a, b]) {
      assert.deepEqual(await db.select().from(tokens), []);
      assert.deepEqual(await db.select().from(tokenKinds), []);
    }
  assert.equal(before.kinds[0].uid, uid);
  assert.ok(before.kinds[0].writtenAt);
  assert.deepEqual(before.kinds[1], { ...backup.tokens[0], writtenAt: null });
  const cleared = await reset(manager.local);
  assert.equal(cleared.status, 200);
  assert.deepEqual(await a.db.select().from(taps), []);
  assert.deepEqual(await a.db.select().from(userKinds), []);
  assert.equal(
    (await a.app.request("/api/v1/me", { headers: { Cookie: first.local } })).status,
    401,
  );
  assert.deepEqual(await records(), before);
  assert.deepEqual((await me(key, first.session)).tokens, [token]);
});
