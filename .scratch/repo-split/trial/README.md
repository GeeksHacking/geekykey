# BAC-220 local extraction trial

[PR #397](https://github.com/GeeksHacking/geekykey/pull/397) was pending for this trial.
The reviewed head was `7592a264194538022ead19fee960405d77807b4c`.
Its main base was `e362f6df87f3cf17446575157fee7202ea4db1b5`, which includes
[BAC-218 in #388](https://github.com/GeeksHacking/geekykey/pull/388).
The trial checks ancestry and exports the head. Repeat it against the eventual
merge commit before relying on the result for a release.

See the [recorded checks and failures](evidence.txt) for the local results.

## Reproduce it

Use Linux, Git, Python 3 with PyYAML, Node 24.22.1, pnpm 12.10.0, Docker
and Playwright's Chromium for the setup page. Allow access to the dependency
registry or populate the pnpm cache first. Docker needs `pingcap/tidb:v8.5.3`.
Run at the repository root with both commits available.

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
| producer | GeekyKey owns `@geekykey/handoff` 0.1.0 for wire schemas and `@geekykey/login-link` 0.1.0 for login links and token references. pnpm packs JavaScript and declarations after the package tests. |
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
depend on it. The starter service also mounts the stand-in and requires a key
outside development. Separate that dependency before distribution. Never give
another event the shared key. Leave Portal ownership off.

Use the [ownership map](../boundaries.md) and [CI and migration inventory](../inventory.md)
for the split. GeekyKey keeps the shared Worker, registry, DNS zone and project.
Each event owns its own API, screens, database, deploy identity, key and migrations.
Keep all 36 migrations, including the historical claims tables, with no imported
owners or writer data. The trial uses a random loopback port and changes only
the extracted database helper until tests finish. The offline ownership check
compares proposed resources. GeekyKey has no Pulumi program to preview.

## Before release

* Julian must confirm licensing and asset permissions under BAC-225. Keep the
  archives private and the template local. Remove event data, existing deploy
  targets and credentials from any distributable tree. Replace the fixture
  tests and workspace Dockerfile with event-specific equivalents.
* Drizzle Kit loads the schema through CommonJS. The packed handoff only exposes
  an import condition. Plain `pnpm check:baseline` fails with
  `ERR_PACKAGE_PATH_NOT_EXPORTED`. The trial sets `NODE_OPTIONS=--conditions=import`
  only for the baseline process. Add a tested package export or change the
  schema loader before supporting ordinary schema commands in extracted copies.
* BAC-226 covers integration across live processes. This run checks neither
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
