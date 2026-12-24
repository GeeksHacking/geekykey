# Test GeekyKey with two events (BAC-226)

Run the [CI script](integration.sh) at the repository root on Linux with Docker,
Git, Python 3, PyYAML 6.0.3, Node 24.22.1 and pnpm 12.10.0. Commit changes
first. The script reads Git archives and removes its temporary directory on exit.
Each run starts its own TiDB v8.5.3 container on loopback and migrates three databases.

```sh
bash .scratch/repo-split/trial/integration.sh geekykey
bash .scratch/repo-split/trial/integration.sh event
bash .scratch/repo-split/trial/integration.sh both
```

## Versions on each PR

The [CI jobs](../../../.github/workflows/ci.yml) record both source commits,
the package producer commit and the archive and lockfile hashes in the job summary.
The candidate is the checked-out commit, normally GitHub's PR merge commit.
The baseline is `4524ac77f741221ecbbe8471537709594e408137` from
[PR #397](https://github.com/GeeksHacking/geekykey/pull/397). Fetch its history
before running in a shallow clone.

| Job | GeekyKey | Event template |
| --- | --- | --- |
| geekykey | Candidate | Baseline |
| event | Baseline | Candidate |
| both | Candidate | Candidate |

No separate service releases exist yet. All rows use private archives of
`@geekshacking/handoff` 0.1.1 and `@geekshacking/login-link` 0.1.0 from the candidate,
pinned by [SHA-256](pins.sha256) to the renamed archives. The [legacy Event lock](peer.sha256) retains the old import scope.
Each consumer has its own archive copies and frozen install. The baseline lock
must match its pin. The candidate lock comes from its own revision with the
workspace dependencies replaced by those archives. CI builds both web apps,
the Event starter and the GeekyKey Worker (Wrangler dry run).

Once the teams release the services independently, select an immutable peer
release for each PR and record it with the package pins. Agree on the supported
release window and who updates the pins. Publication still needs BAC-225.
Follow the [package upgrade sequence](../../../packages/README.md) for wire changes.

## What crosses the process boundary

The script puts the Event test driver, claims host and original migrations
in a temporary sibling directory. Its Event child imports the exported
service through a link from that directory. The pinned Event peer lives in
`event-peer` for the GeekyKey job. Only the GeekyKey test entry point goes
into a consumer tree. The [BAC-221 driver](../../../apps/event-service/scripts/event-isolation.mjs)
starts the service apps from each tree's source with Node. The driver follows
browser redirects and sends cookies. GeekyKey fetches station lists, calls
a separate HTTP stand-in in the driver and forwards taps to Alpha and Bravo
over HTTP. The stand-in keeps its historical database. For each candidate event,
the driver runs the exported migration command against a fresh database and
checks that neither shared table exists. Both candidate events start
without the shared key and return 404 for ownership and legacy kind requests.
Only the pinned #397 Event peer still needs a dummy key. Its routes stay unused. The local fixtures replace Portal, rate limit bindings and
station sockets. This checks neither the deployed Worker runtime nor browser
cookie enforcement. It needs no live credentials, cloud resources or hardware.

One Portal authorization opens both events. The same owner can organise Bravo
and cannot reset Alpha. The cases also check platform admin and viewer access.
Bravo rejects Alpha's link and session. Alpha rejects Bravo's key with 401 and
Bravo's station with 400. Neither rejection writes a tap. Both stations then
accept the same token and client tap ID. Alpha stores kind R and Bravo stores
no kind. Resetting Alpha preserves Bravo's profile and taps, the claim and the
writer records.

After the clean pass, `both` removes `station_id` from the extracted GeekyKey
tap sender and runs the same test again on fresh databases. The job requires
the test to fail, Alpha to reject the handoff with 400 and the station assertion
to report 503. An unrelated startup failure or a passing broken sender fails
the job. If the sender changes, update the mutation in the script too.

On 23 December 2026 all three pairings passed locally on top of PR #398.
The broken sender produced 400 and 503 and the inner test exited 1.
