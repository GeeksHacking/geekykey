#!/usr/bin/env bash
set -euo pipefail

# Run from the event repository root. Only the compiled starter enters Docker.
deploy=$(cd "$(dirname "$0")" && pwd)
tag=${1:?supply a local image tag}
pnpm --dir apps/event-service run build:starter
docker build --network=none --pull=false --file "$deploy/Dockerfile" \
  --tag "$tag" apps/event-service/dist
