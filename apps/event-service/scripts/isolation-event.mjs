import { serve } from "@hono/node-server";
import { eventTokenReferences } from "@geekykey/login-link";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createDbPool } from "../src/db/pool.ts";
import { configureEvent } from "../src/event-modules.ts";

process.once("message", async ({ database, id, key, organizerId, claimsKey, screens, uid }) => {
  const pool = createDbPool(database);
  const config = loadConfig({
    DATABASE_URL: database,
    EVENT_ID: id,
    EVENT_SERVICE_KEY: key,
    SESSION_SECRET: crypto.randomUUID(),
    CLAIMS_STAND_IN_KEY: claimsKey,
    GEEKYKEY_PUBLIC_URL: screens,
    ORGANIZERS: organizerId,
  });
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

  const app = createApp(config, pool.db, definition);
  serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => {
    process.send({ url: "http://127.0.0.1:" + port });
  });
});
process.on("disconnect", () => process.exit());
