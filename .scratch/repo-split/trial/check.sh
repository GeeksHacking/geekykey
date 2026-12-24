#!/usr/bin/env bash
set -euo pipefail
export WRANGLER_SEND_METRICS=false ASTRO_TELEMETRY_DISABLED=1
unset NODE_PATH
cd "$1"
[[ -d vendor && ! -e packages ]]
pnpm install --frozen-lockfile
for package in handoff login-link; do
  path=$(realpath apps/*-service/node_modules/@geekykey/"$package")
  [[ $path == "$PWD"/node_modules/.pnpm/* && -f $path/dist/index.js ]]
  node -e '
    const p = require(process.argv[1]);
    const dep = process.argv[2];
    const pin = require(process.argv[3]).dependencies["@geekykey/" + dep];
    if (p.name !== "@geekykey/" + dep || pin !== "file:../../vendor/geekykey-" + dep + "-" + p.version + ".tgz") process.exit(1);
  ' "$path/package.json" "$package" "$PWD"/apps/*-service/package.json
done

check_starter() {
  if grep -Eq 'claims-stand-in|CLAIMS_STAND_IN_KEY|tokens_user_id_idx|written_at|Your team is making something new' dist/starter.cjs; then
    echo "Starter contains shared claims, writer schema or showcase questions" >&2
    exit 1
  fi
}

if [[ ${2:-} == integration ]]; then
  if [[ -d apps/geekykey-service ]]; then
    cd apps/geekykey-service
    pnpm check:build
    cd ../geekykey-web
    pnpm build
  else
    cd apps/event-service
    pnpm build
    if [[ ${3:-} != geekykey ]]; then check_starter; fi
    cd ../event-web
    VITE_GEEKYKEY_PUBLIC_URL=https://key.example.org pnpm build
  fi
  exit 0
fi

if [[ -d apps/geekykey-service ]]; then
  cd apps/geekykey-service
  pnpm typecheck
  pnpm check:build
  pnpm test
  cd ../geekykey-web
  pnpm build
  pnpm test --maxWorkers=3
  pnpm worker:test
  cd ../updates
  pnpm build
  cd ../../firmware/setup_page
  pnpm typecheck
  pnpm test
else
  cd apps/event-web
  pnpm typecheck
  VITE_GEEKYKEY_PUBLIC_URL=https://key.example.org pnpm build
  pnpm test --maxWorkers=3
  # The existing Worker reads dist. Serve only the checked starter output.
  ln -s dist-starter dist
  pnpm worker:test
  cd ../event-service
  pnpm typecheck
  pnpm build
  check_starter
  pnpm check:migrations
  db=$(docker run --rm -d -p 127.0.0.1::4000 pingcap/tidb:v8.5.3)
  trap 'docker stop "$db" >/dev/null' EXIT
  port=$(docker port "$db" 4000/tcp | cut -d: -f2)
  [[ $port =~ ^[0-9]+$ ]]
  cp scripts/local-tidb.ts local-tidb.original
  trap 'mv local-tidb.original scripts/local-tidb.ts; docker stop "$db" >/dev/null' EXIT
  sed -i "s/4000/$port/g" scripts/local-tidb.ts
  for attempt in {1..60}; do
    if docker exec "$db" curl -sf http://127.0.0.1:10080/status >/dev/null; then break; fi
    sleep 1
  done
  node scripts/create-databases.ts
  pnpm db:migrate
  pnpm check:baseline
  pnpm test
fi
