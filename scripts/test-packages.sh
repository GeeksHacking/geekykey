#!/usr/bin/env bash
set -euo pipefail

# Install outside the workspace so Node can't fall back to either source tree.
consumer=$(mktemp -d)
trap 'rm -rf "$consumer"' EXIT
pnpm --filter @geekshacking/handoff --filter @geekshacking/login-link pack --pack-destination "$consumer"
echo '{"private":true,"type":"module"}' > "$consumer/package.json"
pnpm --dir "$consumer" add --ignore-scripts "$consumer"/*.tgz

cp scripts/package-consumer.mts "$consumer/"
packages/handoff/node_modules/.bin/tsc --strict --noEmit --module nodenext --resolveJsonModule \
  --target es2024 "$consumer/package-consumer.mts"
node "$consumer/package-consumer.mts"
# Drizzle Kit loads the Event schema through require() on Node 24.
(cd "$consumer" && node -e 'require("@geekshacking/handoff").heartbeatsRequest.parse({ station_id: "A" })')
diff -r packages/handoff/json-schema "$consumer/node_modules/@geekshacking/handoff/json-schema"

# Keep the exact archives that passed the isolated consumer checks.
if [[ -n ${TESTED_ARCHIVES_DIR:-} ]]; then
  mkdir -p "$TESTED_ARCHIVES_DIR"
  cp "$consumer"/*.tgz "$TESTED_ARCHIVES_DIR/"
fi
