# BAC-220 local extraction trial

The trial exports the Event template and shared packages from the current commit.
It pins the GeekyKey consumer to main at
`4524ac77f741221ecbbe8471537709594e408137`, the merge of
[PR #397](https://github.com/GeeksHacking/geekykey/pull/397).
Commit changes before running. The hashes
in `pins.sha256` detect changes to the consumer lockfiles.

The [earlier trial results](evidence.txt) cover the full source export before filtering.

## Reproduce it

Use Linux, Git, Python 3 with PyYAML, Node 24.22.1, pnpm 12.10.0
and Playwright's Chromium for the setup page. Allow access to the dependency
registry or populate the pnpm cache first. Cache the Docker images `pingcap/tidb:v8.5.3` and `node:24.23.0-slim` before running the full trial.
Run at the repository root with the main commit available in local history.

```sh
bash .scratch/repo-split/trial/run.sh
python3 .scratch/repo-split/check-boundaries.py | diff -u .scratch/repo-split/evidence.txt -
```

The first command prints a fresh directory under `TMPDIR` (default `/tmp`).
It contains the extracted trees, logs, local tags and patches. The release check creates and removes a disposable TiDB container.
Run the whole command again for a clean retry.

[extract.py](extract.py) uses Git archives so local environment files and
installed modules stay behind. Each root retains pnpm's supply chain settings.
The script drops unrelated lockfile importers. Each candidate gets a separate
Git checkout of the shared commit from `HEAD:packages`. Initialise the submodule
before running. The script uses its local objects and restores the public URL.
The old GeekyKey peer retains the workspace packages from its own revision.
[check.sh](check.sh) verifies both imports resolve inside each consumer.
The propagation trial clones the template recursively for both event copies.

## Check the starter on its own

To inspect the export without running the backport trial, run these commands
from the repository root.

```sh
root=$(mktemp -d)
python3 -B .scratch/repo-split/trial/extract.py "$root" event
bash .scratch/repo-split/trial/check.sh "$root/event-template"
```

Only `event-template` is the starter. [The filter](starter.py) selects tracked
sources and rewrites the copies. [The source check](check-source.py) runs
before installation and again before the tests. The service starts with
Passport and no optional modules. The web app uses the HTTP client and
an empty venue plan. Set `VITE_GEEKYKEY_PUBLIC_URL` for the intended GeekyKey
screens when building. It defaults to localhost for development.

The first event keeps its questions, venue, artwork, exhibit and seeds.
The starter has simple placeholder shapes for the optional avatar module.
Supply event artwork before offering it. The original service still hosts
shared claims. Keep its key and database with that service.

The [integration trial](integration.md) runs each candidate event against its
own fresh journal. Only the claims host and pinned peer use historical SQL.
The [release check](check-release.sh) applies the baseline twice, compares the
empty tables to the schema, starts the compiled image without networking and
runs a Worker dry run. See the [deployment guide](../deploy/README.md).

## Before release

* Julian approved Apache 2.0 for the reusable starter and shared packages. Review
  the export for third-party assets and notices. Confirm the scope of the shared root GPLv3 licence with Julian.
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
4. Fix shared packages in `GeeksHacking/geekykey-shared`. Follow the
   [upgrade and rollback steps](../../../packages/README.md) in each consumer.
