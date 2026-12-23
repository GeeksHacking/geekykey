"""BAC-224. Compare proposed physical identities offline. No provider or state access."""
import json
import re
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SQL = ROOT / "apps/event-service/drizzle"


def check(condition, message):
    if not condition:
        raise ValueError(message)


def inventory():
    jobs = {
        (path.name, job)
        for path in (ROOT / ".github/workflows").glob("*.yml")
        for job in yaml.safe_load(path.read_text())["jobs"]
    }
    rows = (HERE / "inventory.md").read_text().split("## Portal")[0].splitlines()
    listed = {tuple(row.split(" | ")[:2]) for row in rows if ".yml | " in row}
    check(jobs == listed, f"Review jobs {jobs ^ listed}")
    journal = json.loads((SQL / "meta/_journal.json").read_text())["entries"]
    names = [entry["tag"] for entry in journal]
    check(names == sorted(p.stem for p in SQL.glob("*.sql")), "SQL differs from journal")
    check(names == [row.split(" | ")[0] for row in rows if re.match(r"^\d{4}_", row)],
          "Review migration owners")
    for name in names:
        sql = (SQL / f"{name}.sql").read_text()
        shared = bool(re.search(r"`(?:tokens|token_kinds)`", sql))
        check(shared == (name[:4] in {"0000", "0001", "0002", "0008", "0016", "0030"}),
              f"Review shared tables in {name}")
    print(f"Matched {len(jobs)} jobs and {len(names)} journal entries to inventory")
    return names


def event(event_id, env, repo, migrations):
    # Narrow fixture naming policy. Reject ambiguous physical names instead of truncating.
    check(re.fullmatch(r"[a-z][a-z0-9_]{0,11}", event_id), "Invalid plan ID")
    check(env in ("production", "staging"), "Invalid environment")
    suffix = "prod" if env == "production" else "stg"
    stem = f"ev-{event_id.replace('_', '-')}-{suffix}"
    db = stem.replace("-", "_")
    api = f"{stem}-api.example.invalid"
    web = f"{stem}.example.invalid"
    run = f"run/{stem}"
    runtime = f"account/{stem}"
    deployer = f"account/{stem}-deploy"
    app = f"secret/{stem}-app-secrets"
    migration = f"secret/{stem}-migration-database-url"
    image = f"registry/{stem}"
    # Keys identify provider objects, never stack-relative URNs.
    return {
        run: (runtime, app, image, event_id, env),
        f"host/{api}": run,
        f"host/{web}": f"worker/{stem}",
        f"worker/{stem}": (api, env),
        f"build/{stem}": (repo, web),
        image: (deployer, "writer"),
        runtime: (app, "read"),
        deployer: (run, runtime, migration),
        f"trust/{repo}/{env}": deployer,
        app: (db, "SESSION_SECRET", "DATABASE_URL", "EVENT_SERVICE_KEY"),
        migration: (db, "TIDB_MIGRATION_URL"),
        f"database/{db}": tuple(migrations),
        f"login/{db}_app": (db, "DML"),
        f"login/{db}_mig": (db, "DML+DDL"),
    }


def combine(stacks):
    result = {}
    for owner, resources in stacks.items():
        for address, properties in resources.items():
            check(address not in result, f"Duplicate {address}")
            result[address] = (owner, properties)
    return result


def compare(before, after, owner, action):
    old, new = combine(before), combine(after)
    removed, added = old.keys() - new.keys(), new.keys() - old.keys()
    changed = {k for k in old.keys() & new.keys() if old[k] != new[k]}
    expected = (set(), set(after[owner])) if action == "add" else (set(before[owner]), set())
    check((removed, added) == expected and not changed, f"Unexpected delta for {owner}")
    for key, (_, props) in new.items():
        if key.startswith("dependency/"):
            check(props in new, f"Dangling dependency {key}")
    print(f"{action} {owner}: +{len(added)} -{len(removed)} ~{len(changed)}")
    print("  " + " ".join(sorted(removed | added)))


def reject(label, operation):
    try:
        operation()
    except ValueError as error:
        print(f"Rejected {label}: {error}")
        return
    raise AssertionError(f"Accepted {label}")


def check_current_routes():
    # This file uses whole-line comments and trailing commas.
    raw = (ROOT / "apps/geekykey-service/wrangler.jsonc").read_text()
    raw = re.sub(r"(?m)^\s*//.*$", "", raw)
    config = json.loads(re.sub(r",\s*([}\]])", r"\1", raw))
    for env, worker in [("production", config), ("staging", config["env"]["staging"])]:
        settings = worker["vars"]
        entry, = [e for e in settings["EVENT_SERVICES"] if e["id"] == "showcase"]
        check(settings["CLAIMS_STAND_IN_URL"] == entry["url"] + "/claims-stand-in/v1",
              f"Reassess {env} dependency")
        check("EVENT_SERVICE_KEY_SHOWCASE" in worker["secrets"]["required"],
              f"Reassess {env} registration")
        print(f"{env}: showcase hosts the shared stand-in and has a required Worker key")


def main():
    check_current_routes()
    migrations = inventory()
    first = event("alpha", "production", "org/alpha", migrations)
    second = event("beta", "production", "org/beta", migrations)
    base = {
        "portal": {"run/hackomania-api": "Portal", "client/geekykey": "OIDC",
                   "client/geekykey-service": "NFC"},
        "shared": {"worker/geekykey-service": "StationSockets/v1",
                   "worker/geekykey-web": "geekykey-service",
                   "host/key.example.invalid": "worker/geekykey-web",
                   "database/shared": "claims and kinds fixture",
                   "dependency/kinds": "database/shared",
                   "dependency/claims": "database/shared"},
        "alpha-staging": event("alpha", "staging", "org/alpha", migrations),
    }
    one = {**base, "alpha": first}
    both = {**one, "beta": second}
    remaining = {**base, "beta": second}
    compare(one, both, "beta", "add")
    compare(both, remaining, "alpha", "remove")
    registered = {**base["shared"], "dependency/registration": "run/ev-alpha-prod"}
    reject("active registration", lambda: compare({**both, "shared": registered},
                                                  {**remaining, "shared": registered},
                                                  "alpha", "remove"))
    for source in ("claims", "kinds"):
        pinned = {**base["shared"], f"dependency/{source}": "database/ev_alpha_prod"}
        reject(source, lambda: compare({**both, "shared": pinned},
                                       {**remaining, "shared": pinned}, "alpha", "remove"))
    for key in ("host/ev-alpha-prod.example.invalid", "database/ev_alpha_prod",
                "secret/ev-alpha-prod-app-secrets", "trust/org/alpha/production",
                "worker/geekykey-service", "run/hackomania-api"):
        reject(key, lambda: combine({**one, "beta": {**second, key: "collision"}}))
    for owner in ("shared", "portal", "beta", "alpha-staging"):
        modified = dict(remaining[owner])
        modified[next(iter(modified))] = "changed"
        reject(owner, lambda: compare(both, {**remaining, owner: modified}, "alpha", "remove"))


if __name__ == "__main__":
    main()
