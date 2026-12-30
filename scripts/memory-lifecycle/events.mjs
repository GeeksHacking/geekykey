import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const checkout = resolve(process.env.EVENT_TEMPLATE);
const git = (...args) =>
  execFileSync("git", ["--no-optional-locks", "-C", checkout, ...args], {
    encoding: "utf8",
  }).trim();
assert.equal(git("rev-parse", "HEAD"), "b03c959e6f3c5e293377e1a560ed2b2a180e8832");
assert.equal(git("status", "--porcelain"), "");
const load = createRequire(resolve(checkout, "apps/event-service/package.json"));
const { createPool } = load("mysql2/promise");
const { drizzle } = load("drizzle-orm/mysql2");
const { migrate } = load("./src/db/migrate.ts");
const { createBaseApp } = load("./src/base-app.ts");
const { handoffRoutes } = load("./src/event/handoff-routes.ts");
const { stations, memoryOutbox } = load("./src/event/schema.ts");
const { deliverNextMemory } = load("./src/event/memory-outbox.ts");

function docker(...args) {
  return execFileSync("docker", args, { encoding: "utf8" }).trim();
}

export async function startEvent(scope, key, cleanup) {
  const id = docker(
    "run",
    "--pull=never",
    "--rm",
    "-d",
    "-p",
    "127.0.0.1::4000",
    "pingcap/tidb:v8.5.3",
  );
  let pool, app;
  async function stop() {
    app = null;
    try {
      await pool?.end();
    } finally {
      docker("rm", "-f", id);
      cleanup.delete(stop);
    }
  }
  cleanup.add(stop);
  for (let i = 0; i < 60; i++) {
    if (docker("exec", id, "sh", "-c", "curl -sf http://127.0.0.1:10080/status || true")) break;
    if (i === 59) throw Error("Local TiDB did not become ready");
    await delay(500);
  }
  const port = Number(docker("port", id, "4000/tcp").split(":").at(-1));
  assert.ok(port > 0);
  const options = { host: "127.0.0.1", port, user: "root", database: "test" };
  await migrate(options);
  pool = createPool(options);
  const db = drizzle({ client: pool });
  await db.insert(stations).values({ id: "reader", label: "Reader", apiKeyHash: "unused" });
  let time = Date.now();
  const now = () => new Date(time);
  app = createBaseApp()
    .use(async (c, next) => {
      c.set("db", db);
      c.set("config", { tapCooldownSeconds: 0 });
      await next();
    })
    .route(
      "/",
      handoffRoutes({
        key,
        now,
        avatars: false,
        connections: null,
        answers: null,
        kindOf: () => null,
        memories: {
          ...scope,
          releaseId: "first",
          qualify: ({ clientTapId }) =>
            clientTapId === "entry"
              ? { type: "activate", item_ids: ["hat"] }
              : { type: "award", item_ids: ["lamp"] },
        },
        games: [
          {
            stations: "all",
            game: {
              id: "demo",
              async judge(batch) {
                return batch.map(() => "accepted");
              },
            },
          },
        ],
      }),
    );
  const rows = () => db.select().from(memoryOutbox);
  async function tap(client_tap_id, evidence_ref, user_id, credential = key) {
    time += 1000;
    return app.request("/taps", {
      method: "POST",
      headers: { authorization: "Bearer " + credential, "content-type": "application/json" },
      body: JSON.stringify({
        station_id: "reader",
        taps: [{ client_tap_id, evidence_ref, user_id, tapped_at: null }],
      }),
    });
  }

  async function drain(worker) {
    // Force the award ahead of the earlier activation, irrespective of UUID ordering.
    await pool.query("UPDATE memory_outbox SET due_at=? WHERE client_tap_id='entry'", [
      new Date(time + 1000).toISOString(),
    ]);
    let lost;
    const peer = {
      ...scope,
      key,
      now,
      origin: "https://worker.invalid",
      async send(url, init) {
        assert.equal(String(url), "https://worker.invalid/api/v1/memory-grants");
        const response = await worker.request("/memory-grants", init);
        if (JSON.parse(init.body).grant.type === "award" && response.ok) {
          const receipt = await response.clone().json();
          if (!lost) {
            lost = receipt;
            throw new Error("lost acknowledgement");
          }
        }
        return response;
      },
    };
    const attempt = async (state, action) => {
      assert.equal(await deliverNextMemory(db, peer), true);
      assert.equal((await rows()).find((r) => r.clientTapId === action).state, state);
    };
    await attempt("inactive", "award");
    time += 1000;
    await attempt("delivered", "entry");
    time += 16000;
    await attempt("pending", "award");
    time += 3000;
    await attempt("delivered", "award");
    assert.equal(await deliverNextMemory(db, peer), false);
    const award = (await rows()).find((r) => r.clientTapId === "award");
    assert.equal(award.receiptId, lost.receipt_id);
    assert.equal(award.operationId, lost.operation_id);
    assert.equal(award.attempts, 3);
  }
  return { tap, drain, rows, stop };
}
