import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

function origin(value) {
  if (
    typeof value !== "string" ||
    value.length > 261 ||
    !/^https:\/\/([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value)
  ) {
    throw new Error("Expected an HTTPS origin without a path");
  }
  return value;
}

export function workerConfig({ SERVICE, web, proposed_registration: registration }) {
  if (!web || !registration || web.VITE_LIVE_API !== "1") {
    throw new Error("Expected a release handoff with live screens");
  }
  if (
    typeof registration.id !== "string" ||
    !/^[a-z][a-z0-9_]{0,11}$/.test(registration.id) ||
    !["stg", "prod"].some(
      (suffix) => SERVICE === `ev-${registration.id.replaceAll("_", "-")}-${suffix}`,
    )
  ) {
    throw new Error("Expected the event's staging or production service");
  }
  const api = origin(web.EVENT_API_URL);
  const screens = origin(registration.public_url);
  const key = origin(web.VITE_GEEKYKEY_PUBLIC_URL);
  if (registration.url !== api || new Set([api, screens, key]).size !== 3) {
    throw new Error("Inconsistent release origins");
  }
  return {
    name: SERVICE + "-web",
    main: "../apps/event-web/worker/index.ts",
    compatibility_date: "2026-10-12",
    send_metrics: false,
    workers_dev: false,
    preview_urls: false,
    routes: [{ pattern: new URL(screens).hostname, custom_domain: true }],
    assets: {
      directory: "../apps/event-web/dist-starter",
      not_found_handling: "single-page-application",
      run_worker_first: ["/api/*", "/auth/*", "/assets/*"],
      binding: "ASSETS",
    },
    vars: { EVENT_API_URL: api },
  };
}

if (import.meta.main) {
  const output = new URL("./worker.json", import.meta.url);
  rmSync(output, { force: true });
  const handoff = JSON.parse(readFileSync(0, "utf8"));
  const config = workerConfig(handoff);
  const cwd = resolve(import.meta.dirname, "../apps/event-web");
  execFileSync("pnpm", ["run", "build:starter"], {
    cwd,
    stdio: "inherit",
    env: {
      ...process.env,
      VITE_LIVE_API: "1",
      VITE_GEEKYKEY_PUBLIC_URL: handoff.web.VITE_GEEKYKEY_PUBLIC_URL,
      VITE_API_BASE_URL: "",
    },
  });
  writeFileSync(output, JSON.stringify(config, null, 2) + "\n");
}
