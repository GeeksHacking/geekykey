"""Select standalone starter sources from an archived Event revision."""
from pathlib import Path
import re
import shutil
import subprocess

HERE = Path(__file__).resolve().parent
SERVICE = "apps/event-service"
WEB = "apps/event-web"
AVATAR = "src/features/passport/avatar/"


def starter_paths(revision):
    yield ".scratch/repo-split/deploy"
    paths = subprocess.check_output(
        ["git", "ls-tree", "-r", "--name-only", revision, SERVICE, WEB], text=True
    )
    for path in paths.splitlines():
        _, app, file = path.split("/", 2)
        if app == "event-service" and file == ".oxlintrc.json":
            continue
        if file in {"package.json", ".gitignore", "tsconfig.json", ".oxfmtrc.jsonc", ".oxlintrc.json"}:
            yield path
        elif file in {
            "src/starter/profile.test.tsx", "src/test/setup.ts", "src/lib/format.test.ts",
            "src/lib/station-options.test.ts", "src/lib/csv.test.ts", "src/lib/form-errors.test.ts", "src/lib/group-link.test.ts",
            "src/lib/login-link.test.ts", "src/config.test.ts", "src/event/station-messages.test.ts",
        }:
            yield path
        elif ".test." in file or "/test-" in file or "-test-helpers." in file:
            continue
        elif app == "event-service":
            if file.startswith("drizzle-starter/") or file in {"scripts/check-starter.ts", "scripts/export-schema.ts", "scripts/local-tidb.ts", "scripts/dev-server.ts", "dev.env", "drizzle.starter.config.ts"}:
                yield path
            elif file.startswith("src/") and file.endswith(".ts") and not file.startswith((
                "src/showcase/", "src/claims-stand-in/", "src/server.ts", "src/event-tables.ts",
                "src/lib/token-uid.ts",
            )):
                yield path
        elif file in {"worker/index.ts", "worker/config.ts", "worker/hashed-files.ts", "index.html", "tsconfig.app.json", "tsconfig.node.json", "vite.config.ts",
                      "vitest.config.ts"}:
            yield path
        elif file.startswith("src/") and file.endswith((".ts", ".tsx", ".css")) and not file.startswith((
            "src/routeTree.gen.ts", "src/showcase/", "src/api/mock/", "src/test/", "src/features/booth/",
            "src/routes/what-stays.", "src/features/auth/dev-login-form.", AVATAR + "lab/",
            AVATAR + "art-data.", AVATAR + "voxel-data.", AVATAR + "demo-pieces.",
            AVATAR + "use-demo-outfit.", "src/components/layout/data-source-notice.",
        )):
            yield path


def edit(path, pattern, replacement=""):
    source, count = re.subn(pattern, replacement, path.read_text(), flags=re.MULTILINE)
    if count != 1:
        raise ValueError(f"Expected one match for {pattern!r} in {path}, found {count}")
    path.write_text(source)


def prepare_service(service):
    (service / "drizzle-starter").rename(service / "drizzle")
    config = service / "drizzle.config.ts"
    (service / "drizzle.starter.config.ts").rename(config)
    edit(config, r'out: "./drizzle-starter"', 'out: "./drizzle"')
    shutil.copyfile(HERE / "migrate.ts", service / "scripts/migrate.ts")
    (service / "dev.env").write_text(
        "# Set DATABASE_URL for a dedicated local database in .env or the shell.\n"
        "DEV_AUTH_ENABLED=true\nPORT=8001\nGEEKYKEY_SERVICE_URL=http://localhost:8000\n"
    )
    local = service / "scripts/local-tidb.ts"
    edit(local, r"(?s:^.*?export const LOCAL_ROOT = )", "export const LOCAL_ROOT = ")
    edit(local, r"(?s:;\n.*)", ";\n")
    src = service / "src"
    for test in ("config.test.ts", "event/station-messages.test.ts"):
        path = src / test
        path.write_text(path.read_text().replace("key-api.geekshacking.com", "key-api.example.org"))
    edit(service / "scripts/dev-server.ts", r"\.\./src/server\.ts", "../src/starter.ts")
    for path in src.rglob("*.ts"):
        source = path.read_text()
        updated = (source.replace("src/server.ts", "src/starter.ts")
                   .replace("dist/server.cjs", "dist/starter.cjs")
                   .replace("src/showcase/games.ts", "src/event-modules.ts")
                   .replace("src/showcase/", "src/event-modules.ts")
                   .replace("all token claims, writer records, stations", "stations")
                   .replace(", and the claims stand-in says who owns which token", ""))
        if source != updated:
            path.write_text(updated)
    edit(src / "config.ts", r', extraSecret\?: "CLAIMS_STAND_IN_KEY"')
    edit(src / "config.ts", r" && name !== extraSecret")
    edit(src / "config.ts", r"/\*\* The local organizer list:.*\nconst DEV_ORGANIZERS = .*\n")
    edit(src / "config.ts", "DEV_ORGANIZERS", "[]")
    edit(src / "start.ts", r"keyFromEnv, ")
    edit(src / "start.ts", r"(?s:export function start\(.*?\n\) \{)", "export function start(event: AppDeps) {")
    edit(src / "start.ts", r", host\?\.secret")
    edit(src / "start.ts", r"^  if \(host\) host.mount.*\n")
    edit(src / "db/columns.ts", r"^/\*\* The taps route accepts.*\nexport const tokenUid = .*\n")
    shutil.copyfile(HERE / "starter.test.ts", src / "starter.test.ts")


def prepare_web(web):
    src = web / "src"
    edit(web / ".oxfmtrc.jsonc", r"(?s:    // scripts/avatar-art.*?voxel-data.ts.,\n)")
    edit(src / "styles/globals.css", "The showcase's sci-fi look", "The event theme")
    edit(src / "features/passport/avatar/memory-card-dialog.tsx", "card from the showcase", "event card")
    edit(web / "index.html", r'^    <link rel="icon".*\n')
    edit(src / "styles/globals.css", r"(?s:/\* exhibit-print:start \*/.*?/\* exhibit-print:end \*/)")
    edit(src / "event-profile.ts", r'^// The existing site.*\nexport .*', 'export { profile } from "@/starter/profile";')
    edit(src / "starter/profile.test.tsx", r", vi }", " }")
    edit(src / "starter/profile.test.tsx", r"^vi.mock.*\n")
    (src / "starter/client.ts").replace(src / "api/create-client.ts")
    edit(src / "features/auth/login-screen.tsx", r"^import \{ DevLoginForm .*\n")
    edit(src / "features/auth/login-screen.tsx", r"^      .*<DevLoginForm />.*\n")
    edit(src / "lib/constants.ts", r"(?s:/\*\* Seeded by .*?export const MOCK_LATENCY_MS: .*?;\n)")
    edit(src / "lib/constants.ts", r'\(import.meta.env.PROD .*?\);', '"http://localhost:5174/";')
    edit(src / "features/fallback/fallback-form.tsx", r'^ +placeholder="dev-user-1"\n')
    edit(src / "vite-env.d.ts", r"(?s:  /\*\*.*?readonly VITE_LIVE_API\?: string;\n)")
    for file in ("components/layout/admin-shell.tsx", "features/map/map-screen.tsx"):
        edit(src / file, r"^import \{ DataSourceNotice .*\n")
        edit(src / file, r"^ +<DataSourceNotice />\n")
    avatar = web / AVATAR
    hero = avatar / "avatar-hero.tsx"
    edit(hero, r"^import \{ DemoPieces .*\n")
    edit(hero, r"^import \{ useDemoOutfit .*\n")
    edit(hero, "demoOutfitFrom, ")
    edit(hero, r"(?s:  const isOrganizer = .*?  const outfit = useMemo\()", "  const outfit = useMemo(")
    edit(hero, r"(?s:    \(\) =>\n      demoOn === null.*?demoOn\],)",
         "    () => outfitFrom(me.connections, colours.character, me.round_wins ?? 0),\n"
         "    [me.connections, me.round_wins, colours.character],")
    edit(hero, r"^    if \(demoOn .*\n")
    edit(hero, ", demoOn, demo.arriving")
    edit(hero, r"^      \{isOrganizer .*DemoPieces.*\n")
    edit(avatar / "outfit.ts", r"^  type PieceKey,\n")
    edit(avatar / "outfit.ts", r"(?s:/\*\*\n \* The demo's outfit.*?\n\}\n)")

    edit(avatar / "starting-look.ts", r"(?s:const RULES: Record<string, Rule> = \{.*?\n\};)",
         "const RULES: Record<string, Rule> = {};")
    edit(avatar / "starting-look.ts", r'(?s:  if \(!questions\?\.some.*?\n\})', """  for (const question of questions ?? []) {
    const rule = RULES[question.id];
    const choice = answers[question.id];
    if (rule?.part === "character" && choice !== undefined)
      return rule.choices[choice] ?? DEFAULT_COLOURS.character;
  }
  return DEFAULT_COLOURS.character;
}""")
    shutil.copyfile(HERE / "placeholder.ts", avatar / "placeholder.ts")
    for file, data in [("art.ts", "art-data"), ("voxel-model.ts", "voxel-data")]:
        edit(avatar / file, f'avatar/{data}";', 'avatar/placeholder";')
        edit(avatar / file, r"(?s:^/\*\n.*?\*/\n)")
    # Use the ordinary router generator in every mode, including dev and tests.
    config = web / "vite.config.ts"
    edit(config, r"\(\{ mode \}\) => \{\n  const starter = .*", "() => {")
    edit(config, r'^    publicDir: .*\n')
    edit(config, r"(?s:        \.\.\.\(starter.*?      react\(\),)",
         '        routeFileIgnorePattern: "\\\\\\\\.test\\\\\\\\.tsx?$",\n      }),\n      react(),')
    edit(config, r'(?s:        \.\.\.\(starter.*?        "@":)', '        "@":')


def prepare(dest):
    (dest / ".scratch/repo-split/deploy").rename(dest / "deploy")
    (dest / ".scratch/repo-split").rmdir()
    (dest / ".scratch").rmdir()
    prepare_service(dest / SERVICE)
    prepare_web(dest / WEB)


def scripts_for(suffix, scripts):
    keep = ["dev", "typecheck", "test", "lint", "format", "format:check"]
    if suffix == "service":
        scripts["check:baseline"] = "node scripts/check-starter.ts"
        keep.extend(["db:generate", "db:migrate", "check:baseline"])
        scripts["build"] = scripts["build:starter"]
    else:
        scripts.update(build="vite build --outDir dist-starter", preview="vite preview --outDir dist-starter",
                       lint="oxlint")
        keep.append("preview")
    scripts["build:starter"] = scripts["build"]
    return {key: scripts[key] for key in [*keep, "build", "build:starter"]}
