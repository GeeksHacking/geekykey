"""Export pinned Git trees and give each consumer its own package archives."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import yaml

MAIN = "4524ac77f741221ecbbe8471537709594e408137"
PRODUCER = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
root = Path(sys.argv[1])
candidate = sys.argv[2] if len(sys.argv) > 2 else None
if candidate not in (None, "event", "geekykey", "both"):
    raise ValueError("unknown consumer")
print("main", MAIN, "producer", PRODUCER, flush=True)


def run(directory, *args):
    subprocess.run(args, cwd=directory, check=True)


def write(path, obj):
    path.write_text(json.dumps(obj, indent=2) + "\n")


def export(name, *paths, revision=MAIN):
    dest = root / name
    dest.mkdir()
    with subprocess.Popen(["git", "archive", revision, "package.json", "pnpm-lock.yaml",
                           ".gitignore", "pnpm-workspace.yaml", *paths], stdout=subprocess.PIPE) as archive:
        subprocess.run(["tar", "-xC", dest], stdin=archive.stdout, check=True)
        if archive.wait():
            raise RuntimeError("archive failed")
    manifest = dest / "package.json"
    package = json.loads(manifest.read_text())
    package.update(name=name, scripts={})
    write(manifest, package)
    lock = dest / "pnpm-lock.yaml"
    manager, data = yaml.safe_load_all(lock.read_text())
    data["importers"] = {key: value for key, value in data["importers"].items()
                         if (dest / key / "package.json").exists()}
    lock.write_text(yaml.safe_dump_all([manager, data], explicit_start=True, sort_keys=False))
    return dest


producer = export("producer", "packages", revision=PRODUCER)
run(producer, "pnpm", "install", "--frozen-lockfile")
run(producer, "pnpm", "-r", "test")
run(producer, "pnpm", "-r", "pack", "--pack-destination", str(producer))

for name, side, extras in [
    ("event-template", "event", ["infra/" + env + "/" + file + ".env"
                                 for env in ("staging", "production") for file in ("settings", "deploy")]),
    ("geekykey", "geekykey", ["apps/updates", "firmware"]),
]:
    revision = PRODUCER if candidate in (side, "both") else MAIN
    print(name, revision, flush=True)
    dest = export(name, f"apps/{side}-service", f"apps/{side}-web", *extras, revision=revision)
    (dest / "vendor").mkdir()
    for suffix in ("service", "web"):
        manifest = dest / f"apps/{side}-{suffix}/package.json"
        package = json.loads(manifest.read_text())
        if suffix == "service":
            for dep in ("handoff", "login-link"):
                version = json.loads((producer / "packages" / dep / "package.json").read_text())["version"]
                archive = f"geekykey-{dep}-{version}.tgz"
                shutil.copyfile(producer / archive, dest / "vendor" / archive)
                package["dependencies"]["@geekykey/" + dep] = "file:../../vendor/" + archive
        if side == "event":
            scripts = package["scripts"]
            scripts["build"] = scripts["build:starter"]
            if suffix == "web":
                scripts["dev"] = scripts["dev:starter"]
            else:
                dev = manifest.parent / "scripts/dev-server.ts"
                source = dev.read_text()
                if source.count("../src/server.ts") != 1:
                    raise RuntimeError("unexpected development entry point")
                dev.write_text(source.replace("../src/server.ts", "../src/starter.ts"))
        write(manifest, package)
    run(dest, "pnpm", "install", "--lockfile-only", "--no-frozen-lockfile")
    lock = (dest / "pnpm-lock.yaml").read_text()
    if "workspace:" in lock or "version: link:" in lock or lock.count("tarball: file:") != 2:
        raise RuntimeError("expected two local archive pins and no workspace links")
