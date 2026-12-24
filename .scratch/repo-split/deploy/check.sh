#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export npm_config_offline=true WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true
if [[ -e deploy/worker.json ]]; then
  echo "Use a clean disposable checkout for this check." >&2
  exit 1
fi
tag="event-check:$(node -p 'crypto.randomUUID()')"
container=""
cleanup() {
  rm -f deploy/worker.json
  if [[ -n ${container:-} ]]; then docker rm -f "$container" >/dev/null; fi
  docker image rm "$tag" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker image inspect node:24.23.0-slim >/dev/null
bash deploy/build-image.sh "$tag"
APP_SECRETS=$(node -p 'JSON.stringify({
  DATABASE_URL: "mysql://test@127.0.0.1:4000/test",
  SESSION_SECRET: crypto.randomUUID(),
  EVENT_SERVICE_KEY: crypto.randomBytes(32).toString("hex")
})')
export APP_SECRETS
container=$(docker run -d --network none --read-only -e APP_SECRETS -e PORT=8080 \
  -e DEV_AUTH_ENABLED=false -e TAP_COOLDOWN_SECONDS=300 -e ORGANIZERS= -e MAP_SCREENS= \
  -e GEEKYKEY_SERVICE_URL=https://key-api.example.org "$tag")
unset APP_SECRETS
docker exec -i "$container" node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
assert.notEqual(process.getuid(), 0);
assert.deepEqual(readdirSync("/app"), ["starter.cjs"]);
const origin = "http://127.0.0.1:8080";
for (let i = 0; i < 50; i++) {
  if (await fetch(origin + "/api/health").catch(() => null)) break;
  await setTimeout(100);
}
assert.equal((await fetch(origin + "/api/health")).status, 200);
for (const path of ["owners", "token-kinds/lookup"]) {
  const res = await fetch(origin + "/claims-stand-in/v1/" + path, { method: "POST" });
  assert.equal(res.status, 404);
}
JS
node --test deploy/web.test.mjs
VITE_API_BASE_URL=https://wrong.example.org node deploy/web.mjs < deploy/handoff.example.json
grep -rFq 'https://key.example.org' apps/event-web/dist-starter
if grep -rFq 'https://wrong.example.org' apps/event-web/dist-starter; then exit 1; fi
pnpm --dir apps/event-web exec wrangler deploy --dry-run --config ../../deploy/worker.json
