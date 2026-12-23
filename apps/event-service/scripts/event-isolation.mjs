import { eventTokenReferences } from "@geekykey/login-link";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { readWriterLog } from "../../geekykey-web/src/features/token-kinds/read-writer-log.ts";
import { createConnection } from "mysql2/promise";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createDbPool } from "../src/db/pool.ts";
import { migrate } from "../src/db/migrate.ts";
import { configureEvent } from "../src/event-modules.ts";
import { stations, passportStations, taps, userKinds, users } from "../src/event/schema.ts";
import { tokenKinds, tokens } from "../src/claims-stand-in/schema.ts";
import { createApp as geekyKey } from "../../geekykey-service/src/app.ts";
import { loadConfig as geekyKeyConfig } from "../../geekykey-service/src/config.ts";
import { hashStationKey } from "../../geekykey-service/src/station-keys.ts";
import { fakeLimiter } from "../../geekykey-service/test-support/fake-limiter.ts";
import { fakeStationSockets } from "../../geekykey-service/test-support/fake-station-sockets.ts";
import {
  fakePortal,
  PORTAL_TEST_CLIENT,
  PORTAL_TEST_SECRET,
  PORTAL_TEST_USER as owner,
} from "../../geekykey-service/test-support/portal-provider.ts";

const issuer = "https://portal.test/";
const screens = "https://key.test";
const callback = screens + "/auth/callback";
const claimsKey = "c".repeat(64);
const writer = "gk_wri_" + "d".repeat(64);
const uid = "04A1B2C3D4E5F6";
const organizer = crypto.randomUUID();
const admin = crypto.randomUUID();
const viewer = crypto.randomUUID();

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

async function event(t, root, id, key, organizerId) {
  const sql = await createConnection(root);
  try {
    await sql.query("CREATE DATABASE ??", [id]);
  } finally {
    await sql.end();
  }
  const database = root + id;
  await migrate(database);
  const pool = createDbPool(database);
  t.after(() => pool.close());
  const config = loadConfig({
    DATABASE_URL: database,
    EVENT_ID: id,
    EVENT_SERVICE_KEY: key,
    SESSION_SECRET: crypto.randomUUID(),
    CLAIMS_STAND_IN_KEY: claimsKey,
    GEEKYKEY_PUBLIC_URL: screens,
    ORGANIZERS: organizerId,
  });
  const db = pool.db;
  const stationKey = "gk_sta_" + id;
  await db
    .insert(stations)
    .values({ id, label: id, apiKeyHash: await hashStationKey(stationKey), game: "passport" });
  await db.insert(passportStations).values({ stationId: id, name: id });
  const url = "https://" + id + ".test";
  const definition =
    id === "alpha"
      ? configureEvent(
          {
            available: ["groups", "token_kinds"],
            tokenKinds: new Map([[await eventTokenReferences(key, id)(uid), "R"]]),
          },
          ["groups", "token_kinds"],
        )
      : configureEvent({ available: ["groups"] }, ["groups"]);
  return {
    db,
    stationKey,
    app: createApp(config, db, definition),
    entry: {
      id,
      token_kinds: id === "alpha" ? "event" : "off",
      name: id,
      url,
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
  const a = await event(t, root, "alpha", aKey, organizer);
  const b = await event(t, root, "bravo", bKey, owner);
  const portal = await fakePortal(issuer, callback);
  // Node lacks the Workers extension used to compare the writer key.
  Object.assign(crypto.subtle, { timingSafeEqual });
  t.after(() => {
    delete crypto.subtle.timingSafeEqual;
  });
  const key = geekyKey(
    geekyKeyConfig({
      PORTAL_OIDC_ISSUER: issuer,
      PORTAL_OIDC_REDIRECT_URI: callback,
      PORTAL_OIDC_CLIENT_ID: PORTAL_TEST_CLIENT,
      PORTAL_OIDC_CLIENT_SECRET: PORTAL_TEST_SECRET,
      EVENT_SERVICES: [a.entry, b.entry],
      EVENT_SERVICE_KEY_ALPHA: aKey,
      EVENT_SERVICE_KEY_BRAVO: bKey,
      CLAIMS_STAND_IN_URL: a.entry.url + "/claims-stand-in/v1",
      CLAIMS_STAND_IN_KEY: claimsKey,
      TOKEN_WRITER_KEY_HASH: await hashStationKey(writer),
      SESSION_SECRET: crypto.randomUUID(),
      TOKEN_KIND_VIEWERS: [viewer],
      GEEKYKEY_ADMINS: [admin],
      MAX_TOKENS_PER_USER: 3,
      MAX_TAPS_PER_REQUEST: 500,
      TAP_DEADLINE_MS: 4000,
    }),
    {
      send: async (address, init) => {
        const url = new URL(address);
        if (url.origin === new URL(issuer).origin) return portal.respond(url, init.body);
        const destination = [a, b].find((e) => e.entry.url === url.origin);
        assert.ok(destination, address);
        return destination.app.request(address, init);
      },
      stationSockets: fakeStationSockets(),
      stationLimit: fakeLimiter(60),
      userLimit: fakeLimiter(60),
      writerLimit: fakeLimiter(60),
      tokenLimit: fakeLimiter(20),
    },
  );

  async function login(event, userId, session = "") {
    const start = await event.app.request(event.entry.url + "/auth/login");
    const next = location(start);
    assert.equal(next.origin, screens);
    let response = await key.request(next, { headers: { Cookie: session } });
    if (!session) {
      portal.idTokenOverrides.sub = userId;
      const redirect = await portal.respond(location(response));
      response = await key.request(new URL(redirect.headers.get("Location")), {
        headers: { Cookie: cookie(response, "gk_portal_login") },
      });
      session = cookie(response, "gk_session");
    }
    const link = location(response);
    assert.equal(link.origin, event.entry.url);
    const finish = await event.app.request(
      "/auth/login-link",
      post(
        { login_link: link.hash.slice("#login=".length) },
        { Cookie: cookie(start, "event_login") },
      ),
    );
    assert.equal(finish.status, 200);
    const local = cookie(finish, "event_session");
    assert.equal((await me(event.app, local)).user.id, userId);
    return { session, local };
  }

  const first = await login(a, owner);
  const second = await login(b, owner, first.session);
  assert.equal(portal.authorizations, 1);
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
  const backup = readWriterLog("Uploads off\n04A1B2C3D4E5F7,S\n");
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
  for (const e of [a, b]) {
    const pending = [];
    const tap = await key.request(
      "/api/v1/taps",
      post(
        { taps: [{ client_tap_id: "tap-1", uid }] },
        { Authorization: "Bearer " + e.stationKey },
      ),
      {},
      { waitUntil: (task) => pending.push(task) },
    );
    await Promise.all(pending);
    assert.equal(tap.status, 200);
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
    claims: await a.db.select().from(tokens),
    kinds: await a.db.select().from(tokenKinds).orderBy(tokenKinds.uid),
    users: await b.db.select().from(users).orderBy(users.id),
    taps: await b.db.select().from(taps),
    profile: await me(b.app, second.local),
  });
  const before = await records();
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
