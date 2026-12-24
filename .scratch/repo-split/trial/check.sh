#!/usr/bin/env bash
set -euo pipefail
export WRANGLER_SEND_METRICS=false ASTRO_TELEMETRY_DISABLED=1
unset NODE_PATH
here=$(cd "$(dirname "$0")" && pwd)
cd "$1"
[[ -d vendor && ! -e packages ]]
pnpm install --frozen-lockfile
for package in handoff login-link; do
  path=$(realpath apps/*-service/node_modules/@*/"$package")
  [[ $path == "$PWD"/node_modules/.pnpm/* && -f $path/dist/index.js ]]
  node -e '
    const p = require(process.argv[1]);
    const dep = process.argv[2];
    const deps = require(process.argv[3]).dependencies;
    const pin = deps["@geekshacking/" + dep] ?? deps["@geekykey/" + dep];
    if (p.name !== "@geekshacking/" + dep || pin !== "file:../../vendor/geekshacking-" + dep + "-" + p.version + ".tgz") process.exit(1);
  ' "$path/package.json" "$package" "$PWD"/apps/*-service/package.json
done

check_starter() {
  if grep -Eq 'claims-stand-in|CLAIMS_STAND_IN_KEY|tokens_user_id_idx|written_at|Your team is making something new' dist/starter.cjs; then
    echo "Starter contains shared claims, writer schema or showcase questions" >&2
    exit 1
  fi
}

if [[ -d apps/event-service ]]; then
  if [[ ${3:-} == geekykey ]]; then
    pnpm --dir apps/event-service build
    VITE_GEEKYKEY_PUBLIC_URL=https://key.example.org pnpm --dir apps/event-web build
    exit 0
  fi
  python3 "$here/check-source.py"
  # Vite generates the router tree from the exported routes.
  VITE_GEEKYKEY_PUBLIC_URL=https://key.example.org pnpm -r build
  pnpm -r typecheck
  pnpm -r test
  (cd apps/event-service && check_starter)
  node "$here/check-web.mjs"
  exit 0
fi

if [[ -d apps/geekykey-service ]]; then
  cd apps/geekykey-service
  if [[ ${2:-} == integration ]]; then
    pnpm check:build
    cd ../geekykey-web
    pnpm build
    exit 0
  fi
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
fi
