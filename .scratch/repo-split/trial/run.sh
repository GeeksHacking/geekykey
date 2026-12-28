#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
here=$PWD/.scratch/repo-split/trial
root=$(mktemp -d "${TMPDIR:-/tmp}/bac220.XXXXXXXX")
echo "Trial directories and logs in $root"
unset NODE_PATH
export GIT_CONFIG_GLOBAL=/dev/null
python3 -B "$here/extract.py" "$root" event | tee "$root/extract.log"
cd "$root"
sha256sum -c "$here/pins.sha256"
# Commit the template before any build writes generated files.
git -C event-template add .
git -C event-template -c user.name=Trial -c user.email=trial@example.invalid commit -qm 'Blank template'
git -C event-template tag trial-0.1.0
# Rehearse a recursive clone before the reviewed shared commit is public.
export GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=protocol.file.allow GIT_CONFIG_VALUE_0=always
export GIT_CONFIG_KEY_1="url.file://$root/event-template/packages.insteadOf"
export GIT_CONFIG_VALUE_1=$(git -C event-template config -f .gitmodules submodule.packages.url)
git clone -q --no-local --recurse-submodules event-template event
git -C event remote remove origin

# Run sequentially so web workers do not contend with deadline tests.
for side in geekykey event-template; do
  echo "Checking $side"
  if ! bash "$here/check.sh" "$side" > "$side.log" 2>&1; then
    tail -40 "$side.log"
    exit 1
  fi
  grep -E 'Tests +[0-9]|Empty databases|[0-9]+ passed \(|dry-run: exiting|built in' "$side.log"
done
bash "$here/check-release.sh" event-template
bash "$here/propagate.sh" "$root"
