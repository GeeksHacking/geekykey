"""Export pinned Git trees and initialise each candidate at its shared gitlink."""
import json
from pathlib import Path
import subprocess
import sys
import yaml
import starter

MAIN = "4524ac77f741221ecbbe8471537709594e408137"
HEAD = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
root = Path(sys.argv[1]).resolve()
candidate = sys.argv[2] if len(sys.argv) > 2 else "event"
if candidate not in ("event", "geekykey", "both"):
    raise ValueError("unknown consumer")
pin = subprocess.check_output(["git", "rev-parse", "HEAD:packages"], text=True).strip()
print("main", MAIN, "shared", pin, flush=True)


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
    if revision == HEAD:
        # git archive omits submodule contents. Use the local object store so
        # an unpublished pin can be rehearsed without changing the public URL.
        run(dest, "git", "init", "-q")
        run(dest, "git", "add", ".gitmodules")
        run(dest, "git", "update-index", "--add", "--cacheinfo", f"160000,{pin},packages")
        run(dest, "git", "config", "submodule.packages.url", str(Path("packages").resolve()))
        run(dest, "git", "-c", "protocol.file.allow=always", "submodule", "update", "--init", "packages")
        run(dest, "git", "submodule", "sync", "--", "packages")
    manifest = dest / "package.json"
    package = json.loads(manifest.read_text())
    scripts = {}
    if name == "event-template":
        scripts = {task: f"pnpm -r {task}" for task in ("build", "typecheck", "test", "lint", "format:check")}
    package.update(name=name, scripts=scripts)
    write(manifest, package)
    lock = dest / "pnpm-lock.yaml"
    manager, data = yaml.safe_load_all(lock.read_text())
    data["importers"] = {key: value for key, value in data["importers"].items()
                         if (dest / key / "package.json").exists()}
    lock.write_text(yaml.safe_dump_all([manager, data], explicit_start=True, sort_keys=False))
    return dest


for name, side, extras in [
    ("event-template", "event", []),
    ("geekykey", "geekykey", ["apps/updates", "firmware"]),
]:
    revision = HEAD if candidate in (side, "both") else MAIN
    print(name, revision, flush=True)
    clean = side == "event" and candidate != "geekykey"
    paths = starter.starter_paths(revision) if clean else [f"apps/{side}-service", f"apps/{side}-web", *extras]
    # The old peer is only a compatibility fixture. Never label it a template.
    directory = "event-peer" if side == "event" and not clean else name
    # The historical peer keeps its original package sources and scope.
    shared = ".gitmodules" if revision == HEAD else "packages"
    dest = export(directory, shared, *paths, revision=revision)
    if clean:
        starter.prepare(dest)
    for suffix in ("service", "web"):
        manifest = dest / f"apps/{side}-{suffix}/package.json"
        package = json.loads(manifest.read_text())
        if clean:
            package["scripts"] = starter.scripts_for(suffix, package["scripts"])
        elif side == "event":
            package["scripts"]["build"] = package["scripts"]["build:starter"]
        write(manifest, package)
    run(dest, "pnpm", "install", "--lockfile-only", "--no-frozen-lockfile")
    if clean:
        run(dest, "pnpm", "install", "--frozen-lockfile")
        for suffix in ("service", "web"):
            run(dest / f"apps/event-{suffix}", dest / "packages/handoff/node_modules/.bin/oxfmt")
        run(dest, "python3", str(starter.HERE / "check-source.py"))
