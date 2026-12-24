#!/usr/bin/env bash
# BAC-226. Test committed service code in two independent dependency trees.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
here=$PWD/.scratch/repo-split/trial
candidate=${1:-both}
root=$(mktemp -d "${TMPDIR:-/tmp}/bac226.XXXXXXXX")
root=$(realpath "$root")
trap 'rm -rf "$root"' EXIT
unset NODE_PATH
export GIT_CONFIG_GLOBAL=/dev/null
python3 -B "$here/extract.py" "$root" "$candidate" | tee "$root/pack.log"

event=event-template
if [[ $candidate == geekykey ]]; then event=event-peer; fi
key=geekykey/apps/geekykey-service
# The host needs the original claims code and its historical schema. Keep both
# outside the template. The Event child imports the actual consumer's source.
fixture=$root/integration
mkdir -p "$fixture/peer/scripts"
git archive HEAD:apps/event-service src drizzle scripts/event-isolation.mjs |
  tar -xC "$fixture"
git show HEAD:apps/event-service/scripts/isolation-event.mjs > "$fixture/peer/scripts/isolation-event.mjs"
ln -s "$root/$event/apps/event-service/src" "$fixture/peer/src"
ln -s "$root/$event/apps/event-service/node_modules" "$fixture/node_modules"
# Current test helpers import the new scope. The #397 peer uses the old one.
if [[ $candidate == geekykey ]]; then
  ln -s @geekykey "$fixture/node_modules/@geekshacking"
fi
ln -s ../peer/scripts/isolation-event.mjs "$fixture/scripts/isolation-event.mjs"
git show HEAD:apps/geekykey-service/test-support/isolation-key.mjs > "$root/$key/test-support/isolation-key.mjs"
cd "$root"
# A PR can change its own dependencies. Only the baseline peer's lock is
# fixed across PRs. Both installs use the exact archives and frozen locks.
grep '  producer/' "$here/pins.sha256" > expected.sha256
case "$candidate" in
  geekykey) cat "$here/peer.sha256" >> expected.sha256 ;;
  event) grep '  geekykey/' "$here/pins.sha256" >> expected.sha256 ;;
esac
sha256sum -c expected.sha256
sha256sum producer/*.tgz "$event/pnpm-lock.yaml" geekykey/pnpm-lock.yaml | tee tested.sha256
if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
  {
    echo "### BAC-226 ($candidate)"
    echo '~~~'
    grep -E '^(main |event-template |event-peer |geekykey )[0-9a-f]{40}' pack.log
    cat tested.sha256
    echo '~~~'
  } >> "$GITHUB_STEP_SUMMARY"
fi

for side in geekykey "$event"; do
  for archive in producer/*.tgz; do
    cmp "$archive" "$side/vendor/${archive##*/}"
  done
  bash "$here/check.sh" "$side" integration "$candidate"
done

# Only the pinned #397 Event peer still requires its own dummy stand-in key.
export ISOLATION_LEGACY_EVENT=0
if [[ $candidate == geekykey ]]; then
  export ISOLATION_LEGACY_EVENT=1
else
  export ISOLATION_MIGRATOR="$root/$event/apps/event-service/scripts/migrate.ts"
fi

run_isolation() {
  ISOLATION_KEY_SERVICE="$root/$key" node --test --test-reporter=spec "$fixture/scripts/event-isolation.mjs"
}
run_isolation

# Prove the same assertion catches a real wire regression in the throwaway sender.
if [[ $candidate == both ]]; then
  python3 - "$key/src/event-service.ts" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
source = path.read_text()
start = source.index("async handOffTaps(")
body = source.index("body: request,", start, source.index("answer: tapsAnswerMatching", start))
path.write_text(source[:body] + source[body:].replace(
    "body: request,", "body: { ...request, station_id: undefined },", 1))
PY
  if run_isolation > broken.log 2>&1; then
    echo "A tap without station_id passed the integration check" >&2
    exit 1
  fi
  cat broken.log
  grep -Fq 'tap at alpha returned 503' broken.log
  grep -E '"message":"handoff_failed".*"event_service":"alpha".*"status":400' broken.log
  echo "Confirmed the missing station_id broke the Alpha tap"
fi
