import assert from "node:assert/strict";
import { test } from "vitest";
import { createApp } from "./app.ts";
import { loadConfig, unpackAppSecrets } from "./config.ts";
import { createDbPool } from "./db/pool.ts";
import { configureEvent } from "./event-modules.ts";

test("a blank event offers only Passport", () => {
  const event = configureEvent();
  assert.deepEqual(event.modules, []);
  assert.deepEqual(event.definition?.available, []);
  assert.equal(event.answers, null);
  assert.equal(event.connections, null);
  assert.equal(event.teamDuels, null);
  assert.throws(() => configureEvent({ available: [] }, ["map"]), /Unavailable/);
});

test("the event starts with its own secrets and refuses unknown ones", async () => {
  const secrets = {
    DATABASE_URL: "mysql://test@127.0.0.1:1/unused",
    EVENT_SERVICE_KEY: "a".repeat(64),
    SESSION_SECRET: crypto.randomUUID(),
  };
  const config = loadConfig(unpackAppSecrets({ APP_SECRETS: JSON.stringify(secrets) }));
  assert.throws(() => unpackAppSecrets({ APP_SECRETS: '{"EXTRA_KEY":"unexpected"}' }));
  const pool = createDbPool(config.databaseUrl);
  try {
    const app = createApp(config, pool.db);
    assert.equal((await app.request("/api/health")).status, 200);
    assert.equal((await app.request("/api/v1/map")).status, 404);
    assert.equal((await app.request("/api/v1/me/group")).status, 404);
  } finally {
    await pool.close();
  }
});
