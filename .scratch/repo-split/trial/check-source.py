"""Check the files consumers actually receive, including unbundled source."""
from pathlib import Path
import re

for required in ("apps/event-service/src/starter.ts", "apps/event-web/src/starter/profile.ts",
                 "apps/event-web/src/api/create-client.ts", "apps/event-web/worker/index.ts",
                 "apps/event-service/drizzle/0000_event_baseline.sql", "deploy/Dockerfile"):
    if not Path(required).is_file():
        raise SystemExit(f"Missing starter file: {required}")

forbidden = re.compile(
    r"claims-stand-in|CLAIMS_STAND_IN_KEY|tokens_user_id_idx|written_at|claimsStandInRoutes|DemoPieces|demoOutfitFrom|"
    r"Your team is making something new|smaller_parts|what-stays|booth-print|gh-logo-|"
    r"17 November 2026|2026-11-17|Booth [12]|Alex Tan|Priya Raman|mockRound|"
    r"dev-(user|organizer)-1|geekshacking\.com|showcase/|@/api/mock/"
)
# BAC-232 ships these wire examples with the shared handoff package.
# They still pass through the content and symlink checks.
contract_fixtures = {
    Path("packages/handoff/fixtures") / f"{name}.json"
    for name in ("activate", "award", "receipt", "release")
}

for path in Path(".").rglob("*"):
    if any(part in {".git", "node_modules", "dist", "dist-starter"} for part in path.parts):
        continue
    if path.is_symlink():
        raise SystemExit(f"Unexpected link in starter: {path}")
    if not path.is_file():
        continue
    if path not in contract_fixtures and re.search(r"/(claims-stand-in|showcase|test-support|mock|fixtures|art|lab|booth|e2e|brand)/"
                 r"|/(seed|load-token-kinds|isolation-|event-isolation|art-data|voxel-data|what-stays)"
                 r"|^infra/|/drizzle-starter/|^apps/.*/Dockerfile|/wrangler\.jsonc", str(path)):
        raise SystemExit(f"Unexpected starter file: {path}")
    source = path.read_text()
    if path == Path("deploy/check.sh"):
        source = source.replace("/claims-stand-in/v1/", "")
    match = forbidden.search(source)
    if match:
        raise SystemExit(f"Unexpected starter content in {path}: {match[0]}")
print("Starter source checks passed")
