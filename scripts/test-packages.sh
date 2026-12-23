#!/usr/bin/env bash
set -euo pipefail

# Install outside the workspace so Node can't fall back to either source tree.
consumer=$(mktemp -d)
trap 'rm -rf "$consumer"' EXIT
pnpm --filter @geekykey/handoff --filter @geekykey/login-link pack --pack-destination "$consumer"
echo '{"private":true,"type":"module"}' > "$consumer/package.json"
pnpm --dir "$consumer" add --ignore-scripts "$consumer"/*.tgz

cp scripts/package-consumer.mts "$consumer/"
packages/handoff/node_modules/.bin/tsc --strict --noEmit --module nodenext --resolveJsonModule \
  --target es2024 "$consumer/package-consumer.mts"
node "$consumer/package-consumer.mts"
diff -r packages/handoff/json-schema "$consumer/node_modules/@geekykey/handoff/json-schema"
