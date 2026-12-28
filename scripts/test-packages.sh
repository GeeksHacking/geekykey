#!/usr/bin/env bash
set -euo pipefail

# Verify both services resolve the checked-out sources, including Node 24's
# require() path used by Drizzle Kit.
test "$(git rev-parse HEAD:packages)" = "$(git -C packages rev-parse HEAD)"
for service in apps/{event,geekykey}-service; do
  for dep in handoff login-link; do
    test "$(realpath "$service/node_modules/@geekshacking/$dep")" = "$PWD/packages/$dep"
  done
  (cd "$service" && node -e 'require("@geekshacking/handoff").heartbeatsRequest.parse({ station_id: "A" })')
done

# Resolve the smoke test's imports from the Event Service.
consumer=$(mktemp apps/event-service/package-consumer.XXXXXXXX.mts)
trap 'rm -f "$consumer"' EXIT
cp scripts/package-consumer.mts "$consumer"
packages/handoff/node_modules/.bin/tsc --strict --noEmit --module nodenext --resolveJsonModule \
  --allowImportingTsExtensions --target es2024 "$consumer"
node "$consumer"
