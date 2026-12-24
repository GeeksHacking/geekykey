# BAC-220 local extraction trial

The trial exports the Event template and shared packages from the current commit.
It pins the GeekyKey consumer to main at
`4524ac77f741221ecbbe8471537709594e408137`, the merge of
[PR #397](https://github.com/GeeksHacking/geekykey/pull/397).
Commit changes before running. The hashes
in `pins.sha256` detect changes to either archive or consumer lockfile.

See the [recorded checks and failures](evidence.txt) for the local results.

## Reproduce it

Use Linux, Git, Python 3 with PyYAML, Node 24.22.1, pnpm 12.10.0, Docker
and Playwright's Chromium for the setup page. Allow access to the dependency
registry or populate the pnpm cache first. Docker needs `pingcap/tidb:v8.5.3`.
Run at the repository root with the main commit available in local history.

```sh
bash .scratch/repo-split/trial/run.sh
python3 .scratch/repo-split/check-boundaries.py | diff -u .scratch/repo-split/evidence.txt -
```

The first command prints a fresh directory under `/tmp`. Keep it for review.
It contains the extracted trees, logs, local tags and patches. The script stops
its own disposable database. It never connects to an existing TiDB instance.
Run the whole command again for a clean retry.

[extract.py](extract.py) uses Git archives so local environment files and
installed modules stay behind. Each root retains pnpm's supply chain settings.
The script drops unrelated lockfile importers, resolves the two local archives
and checks the resulting locks and archive bytes against [pins.sha256](pins.sha256).
[check.sh](check.sh) installs each side with its own frozen lockfile and verifies
the installed package names, versions and compiled entry points inside that root.
The two apps on each side share a local pnpm root. Neither service can use
`workspace:*`, a link to the other checkout or the producer's source.

| Directory | Contents and dependencies |
| --- | --- |
| producer | GeekyKey owns `@geekykey/handoff` 0.1.1 for wire schemas and `@geekykey/login-link` 0.1.0 for login links and token references. pnpm packs JavaScript and declarations after the package tests. |
| event-template | Event Service and Event Web default to their starter scripts. The service tests use the web schemas and four tracked settings and deploy files under `infra` as fixtures. Each service dependency points to a versioned tarball under this root's `vendor`. |
| geekykey | GeekyKey Service, GeekyKey Web, updates and firmware. The Worker consumes its own copies of both archives. Its tests fake external services. The build uses Wrangler's dry run. |
| event and recipient | Independent local copies of the original template with different card headings. Each installs from its own lockfile and archives. |

## What still belongs to the first event

The [module guide](../../../apps/event-service/EVENT-MODULES.md) lists core
screens and optional games. A blank event starts with Passport, no questions
and no stations. Developers offer modules and organisers enable them. Keep
the November questionnaire, artwork, venue, seeds and exhibit with the first
event. This trial retains their source for existing tests. The starter build
checks exclude the exhibit and sample content. The Event Web Worker expects
`dist`, so the trial points that local directory at `dist-starter`.

The original deployment still uses its own server and web profile. Keep its
claims stand-in, key and database running. Both Worker environments still
depend on it. The starter bundle excludes shared routes, key and table definitions.
Only the original server accepts the shared key in its secret bundle. Leave
Portal ownership off. Remove the stand-in source, its fixtures and writer
tools from the distributable tree when separating the showcase tests.

Use the [ownership map](../boundaries.md) and [CI and migration inventory](../inventory.md)
for the split. GeekyKey keeps the shared Worker, registry, DNS zone and project.
Each event owns its own API, screens, database, deploy identity, key and migrations.
Keep all 36 migrations, including the historical claims tables, with no imported
owners or writer data. The baseline check compares the event-only schema export
with the full schema minus the two shared tables and their index. A separate
event migration journal still needs a clean starting point before distribution.
The trial uses a random loopback port and changes only
the extracted database helper until tests finish. The offline ownership check
compares proposed resources. GeekyKey has no Pulumi program to preview.

## Drizzle compatibility

Drizzle Kit reads the Event schema through `require()`. Handoff 0.1.1
exposes the same JavaScript file to both Node 24 loaders. Run
`pnpm test:packages` in GeekyKey to test both loaders against the packed
archive. The trial runs `pnpm check:baseline` in the extracted Event Service
with the ordinary Node settings.

## Before release

* Julian must confirm licensing and asset permissions under BAC-225. Keep the
  archives private and the template local. Remove event data, existing deploy
  targets and credentials from any distributable tree. Replace the fixture
  tests and workspace Dockerfile with event-specific equivalents.
* [BAC-226](integration.md) covers integration across live processes. This run checks neither
  cloud access nor the physical station firmware. No Portal approval is
  necessary to repeat it.

## Moving a fix between events

[propagate.sh](propagate.sh) reproduces a formatter bug in the first copy.
It shows negative zero as "-0". The fix displays "0" and leaves "-1" alone.
The script applies only the formatter and regression test to the blank template,
then applies the release diff to a second event. It checks that the recipient's
heading survives in the built site. The tags exist only in the trial.

1. Start a reusable change in the template when possible. For an urgent event
   fix, ship it there first. Separate the fix and failing test from branding,
   data and configuration in their own commit.
2. Open a separate PR against GeeksHacking/event-template. Link the event PR
   and Linear issue. Review the patch for event content, resolve conflicts by
   hand and run the blank event checks. Backport automation is still a prototype.
3. After review, tag a template release and record the changes, required
   migrations and compatible package versions. New copies get the fix.
   Existing copies need an explicit upgrade PR each. Apply the reviewed diff
   since that event's last template tag, check local customisations, run
   frozen installs, builds and tests, then record the new tag.
4. For a shared package fix, change its source in GeekyKey. Bump just that
   package, test its archive and check the previous reader and writer. Once
   publication is approved, release through the agreed registry. Upgrade
   exact pins and lockfiles separately in the template and each consumer.
   Restore the previous image, pins and lockfile to roll back. Follow the
   [wire compatibility sequence](../../../packages/README.md) for breaking changes.
