#!/usr/bin/env bash
# Exercise an event hotfix, a manual backport and an opt-in upgrade.
set -euo pipefail
root=$1
web=apps/event-web
format=$web/src/lib/format.ts
testfile=$web/src/lib/negative-zero.test.tsx
profile=$web/src/starter/profile.ts
commit() {
  git -c user.name=Trial -c user.email=trial@example.invalid commit -qm "$1"
}
verify() {
  pnpm --dir "$web" test negative-zero.test.tsx format.test.ts
  VITE_GEEKYKEY_PUBLIC_URL=https://key.example.org pnpm --dir "$web" build
}
cd "$root/event"
pnpm install --frozen-lockfile
sed -i 's/Your event card/Riverside ticket/' "$profile"
git add "$profile"
commit 'Set local card heading'
cat > "$testfile" <<'TS'
import { expect, it } from "vitest";
import { formatCount } from "./format";

it("shows negative zero as zero", () => {
  expect(formatCount(-0)).toBe("0");
  expect(formatCount(-1)).toBe("-1");
});
TS
if pnpm --dir "$web" test negative-zero.test.tsx > "$root/red.log" 2>&1; then
  echo "Expected the old formatter to fail"
  exit 1
fi
grep -F 'expected ' "$root/red.log" | grep -F -- '-0'
sed -i 's/NumberFormat(LOCALE).format(n)/NumberFormat(LOCALE).format(n === 0 ? 0 : n)/' "$format"
git add "$format" "$testfile"
commit 'Display negative zero as zero'
verify
git diff HEAD^ HEAD > "$root/backport.patch"

cd "$root/event-template"
git apply --index "$root/backport.patch"
commit 'Backport the count formatter and regression test'
verify
git diff --exit-code trial-0.1.0 -- "$profile" pnpm-lock.yaml
git tag trial-0.1.1
git diff trial-0.1.0 trial-0.1.1 > "$root/release.patch"

# A second existing event starts at the previous tag with its own branding.
cd "$root"
git clone -q --no-local --recurse-submodules --branch trial-0.1.0 -c advice.detachedHead=false event-template recipient
cd recipient
git remote remove origin
sed -i 's/Your event card/Hilltop ticket/' "$profile"
git add "$profile"
commit 'Set recipient heading'
pnpm install --frozen-lockfile
test ! -e "$testfile"
git apply --index "$root/release.patch"
commit 'Upgrade to trial-0.1.1'
verify
grep -Fq 'Hilltop ticket' "$profile"
grep -rFq 'Hilltop ticket' "$web/dist-starter"
git diff --exit-code HEAD^ -- "$profile" pnpm-lock.yaml
echo "PASS event hotfix, template backport and recipient upgrade"
