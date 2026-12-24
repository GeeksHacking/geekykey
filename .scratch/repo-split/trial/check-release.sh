#!/usr/bin/env bash
# Run only in the disposable export, with the two images already cached.
set -euo pipefail
cd "${1:?pass the exported event-template directory}"
db=$(docker run --rm -d -p 127.0.0.1::4000 pingcap/tidb:v8.5.3)
trap 'docker stop "$db" >/dev/null' EXIT
port=$(docker port "$db" 4000/tcp | cut -d: -f2)
[[ $port =~ ^[0-9]+$ ]]
for attempt in {1..60}; do
  if docker exec "$db" curl -sf http://127.0.0.1:10080/status >/dev/null; then break; fi
  sleep 1
done
pnpm --dir apps/event-service check:baseline --port "$port"
bash deploy/check.sh
