# Rehearse two event retirements locally (BAC-237)

Run this before considering a hosted retirement. It uses synthetic accounts,
two in-process Event Services and a disposable TiDB container for each event.
Wrangler supplies local D1 and R2 bindings with persistence disabled. The test
never starts the legacy claims service.

## Repeat the run

Use Node 24, pnpm 12.10.0 and a local Docker daemon with
`pingcap/tidb:v8.5.3` cached. Both repositories need their pinned shared
submodules and dependencies installed. Point `EVENT_TEMPLATE` at a clean
event-template checkout at `b03c959`. The test loads its code read-only.
From the GeekyKey root with the FRO-191 editor and memory adapter present, run

```sh
export EVENT_TEMPLATE=/absolute/path/to/event-template
pnpm --dir apps/geekykey-service exec vitest run --config ../../scripts/memory-lifecycle/vitest.config.mjs
pnpm --dir apps/geekykey-service test src/memories
pnpm --dir apps/geekykey-web test src/api/memory-adapter.test.ts src/features/our-space
```

The first command after the export runs one lifecycle test. Each run uses
fresh loopback ports. Cleanup removes the test containers even on assertion
failure. A failed rehearsal blocks retirement. Keep the real event recoverable.

## Teardown checklist

- [ ] Freeze new awards. Export each event's full outbox and retain the
  independent verified evidence records. Resolve every pending, inactive,
  held or unverified delivery. A queue with nothing due can still have retries.
- [ ] Match the export to D1 in both directions. Check the operation, request,
  evidence, original owner and receipt. Verify every pinned manifest and
  asset in private R2. Stop on a missing file, digest failure or mismatch.
- [ ] Take a [private backup](memory-recovery.md) and obtain the latest
  verified deletions independently. Retain a rollback path for both events.
- [ ] Disconnect both Event Services, databases and the claims stand-in in
  the rehearsal. Keep GeekyKey D1 and R2 available. Reopen both memories and
  the mixed personal layout as the original owner. Check the replacement
  holder has no access.
- [ ] Restore to empty D1 and repeat the reads. Reapply collection and account
  deletions in separate restores. Check that a late activation cannot bring
  deleted data back.
- [ ] Record revisions, counts, elapsed time and any failed check. Exclude
  credentials, account identifiers, payloads and backup contents. Get approval
  before removing any hosted event resources. Preserve shared storage.

## Local evidence on 30 December 2026

GeekyKey `2dc710f` with the two frontend commits through `c0601d4`,
test `bddf73c` and event-template `b03c959` passed twice in 8.45 and 8.40
seconds. The Worker memory suite passed 31 tests, the web suite passed 16
and the template outbox suite passed both tests with TiDB enabled.

Both awards arrived before activation. Each succeeded after activation,
lost its acknowledgement and returned the same receipt on retry. Four
operations matched four receipts. Invalid credentials, cross-event access
and unknown evidence failed. A duplicate tap after reassignment preserved
the original award. Missing grants, unresolved states, mismatched evidence
or receipts and missing artwork each stopped the rehearsal check.

After both databases were removed, the owner reopened two distinct layouts
and a personal space with a lamp from each event. Offline recovery preserved
all three. Removing one collection cleared the personal space at revision 2
and preserved the other memory. Account deletion removed both memories and
the space. Both deletion cases blocked late activation.

The test calls the proposed Worker routes in-process and uses the web
adapter. Session cookies, reader proof, eligibility and compatibility use
test fixtures. The web component tests use their mock client. Hosted sign-in,
physical readers, private asset delivery to a browser and production teardown
remain unverified. This run makes no decision about editing archived memories.
