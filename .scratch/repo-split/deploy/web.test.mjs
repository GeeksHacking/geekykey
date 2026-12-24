import assert from "node:assert/strict";
import test from "node:test";
import example from "./handoff.example.json" with { type: "json" };
import { workerConfig } from "./web.mjs";

test("only public inputs reach the Worker for this stack", () => {
  const config = workerConfig({ ...example, SECRETS: "ignored" });
  assert.equal(config.name, "ev-hill-top-stg-web");
  assert.deepEqual(config.routes, [{ pattern: "hill.example.org", custom_domain: true }]);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.vars, { EVENT_API_URL: example.web.EVENT_API_URL });
  assert.equal(config.assets.directory, "../apps/event-web/dist-starter");
  assert.equal(config.assets.binding, "ASSETS");
  assert.equal(config.assets.not_found_handling, "single-page-application");
  assert.deepEqual(config.assets.run_worker_first, ["/api/*", "/auth/*", "/assets/*"]);
  assert.ok(!JSON.stringify(config).includes("ignored"));
  assert.equal(
    workerConfig({ ...example, SERVICE: "ev-hill-top-prod" }).name,
    "ev-hill-top-prod-web",
  );
});

test("reject bootstrap, mismatched stacks and unsafe origins", () => {
  assert.throws(() => workerConfig({ SERVICE: example.SERVICE }));
  assert.throws(() => workerConfig({ ...example, SERVICE: "ev-other-stg" }));
  for (const override of [
    { VITE_LIVE_API: "0" },
    { EVENT_API_URL: "https://other.example.org" },
    { VITE_GEEKYKEY_PUBLIC_URL: undefined },
    { VITE_GEEKYKEY_PUBLIC_URL: example.web.EVENT_API_URL },
  ]) {
    assert.throws(() => workerConfig({ ...example, web: { ...example.web, ...override } }));
  }
  for (const public_url of [
    "http://hill.example.org",
    "https://hill.example.org/",
    "https://user@hill.example.org",
    "https://hill.example.org?query",
    example.web.EVENT_API_URL,
  ]) {
    assert.throws(() =>
      workerConfig({
        ...example,
        proposed_registration: { ...example.proposed_registration, public_url },
      }),
    );
  }
});
