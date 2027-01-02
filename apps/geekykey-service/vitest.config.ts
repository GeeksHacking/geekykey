import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { unstable_readConfig } from "wrangler";
import { defineConfig } from "vitest/config";

// The settings under `vars` in wrangler.jsonc. Passed again below, because
// the plugin also reads your .dev.vars, which would otherwise replace them
// with your local ones, and the tests would pass or fail by what's in it.
const { vars } = unstable_readConfig({ config: "./wrangler.jsonc" });

// Every test runs inside workerd, the runtime the Worker runs on in
// production, with the settings in wrangler.jsonc. No test reaches the Event
// Service or the claims stand-in: each fakes them behind `fetch`
// (test-support/fake-services.ts).
export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "./test-support/live-worker.ts",
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        durableObjects: {
          accounts: { className: "TestAccounts", useSQLite: true },
          games: { className: "TestGames", useSQLite: true },
        },
        d1Databases: ["TEST_LIVE_DB", "TEST_MEMORIES_DB", "TEST_RESTORE_DB"],
        r2Buckets: ["TEST_RELEASE_STAGING", "TEST_RELEASE_ARCHIVE", "TEST_PRIVATE_BACKUPS"],
        bindings: {
          ...vars,
          TEST_MEMORY_MIGRATIONS: await readD1Migrations("./migrations/memories"),
          TEST_SOCIAL_MIGRATIONS: await readD1Migrations("./migrations/social"),
          TEST_LIVE_MIGRATIONS: await readD1Migrations("./migrations/live"),
          TEST_VISIT_MIGRATIONS: await readD1Migrations("./migrations/visits"),
          // The secrets the Worker can't start without, as stand-ins, since CI
          // has no .dev.vars. They're the ones the fakes check. Wrangler still
          // warns that they're missing, which is harmless.
          PORTAL_OIDC_CLIENT_SECRET: "test-client-secret",
          SESSION_SECRET: "test-session-secret-not-a-secret",
          CLAIMS_STAND_IN_KEY: "5".repeat(64),
          EVENT_SERVICE_KEY_SHOWCASE: "e".repeat(64),
        },
      },
    }),
  ],
  test: {
    // Cloudflare's plugin needs shared storage for Durable Object WebSockets.
    // Tests use fresh station IDs and close every socket before finishing.
    isolate: false,
    maxWorkers: 1,
    include: ["src/**/*.test.ts"],
    // `pnpm test:coverage`, which CI runs. V8 coverage works inside workerd
    // with this plugin, so no istanbul. Reported, never a threshold (FRO-188).
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // `json-summary` is what scripts/coverage-summary.ts reads for CI's job summary.
      reporter: ["text-summary", "json-summary", "html"],
    },
  },
});
