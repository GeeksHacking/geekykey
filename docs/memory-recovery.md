# Rehearse a collection restore locally (BAC-236)

Run this exercise before planning an event retirement. It uses synthetic data
and temporary Miniflare bindings. Production stays disabled. The exercise
cannot switch traffic, restore a hosted database or approve retirement.

## Run the exercise

From the repository root, use the project's Node and pnpm versions. The
private shared submodule needs repository read access. The test needs no
Cloudflare token, Portal login, event credential or live data.

```sh
git submodule update --init --recursive
pnpm install --frozen-lockfile
cd apps/geekykey-service
pnpm test src/memories/recovery.test.ts
```

Expect ten passing tests. Vitest supplies dummy secrets even if Wrangler
warns about missing local values. Record the Git revision, elapsed time and
pass count. Leave identifiers, request bodies and backup contents out of logs.
Run the command again for a fresh target. The test discards the restored
tables between cases. It uses a fixture table if migration 0003 is absent.

## What to check

1. The source D1 batch reads one environment's catalogue, collections, edits,
   items, receipts and saved spaces together. The test writes JSON to
   `TEST_PRIVATE_BACKUPS` and keeps the key and SHA-256 separately. Artwork
   stays in `TEST_RELEASE_ARCHIVE`. The checksum detects accidental changes.
   Anyone who can replace both the copy and checksum could bypass it.
2. Restore requires empty `TEST_RESTORE_DB`. Supply the latest verified
   deletions independently of the copy. The fixture represents a collection
   deletion with its event ID and an account deletion with a null event ID.
   Both include environment, issuer and subject. Exclude those records before
   replay. Clear a space that used a deleted collection and advance its
   revision once. Remove the whole space for a deleted account.
3. Read each archived manifest and asset and check its size and digest.
   Match receipt IDs, operation IDs, evidence, account bindings and grant
   contents against the independent delivery list. Rebuild inventory from
   receipts and compare it with the copy. Check saved space ownership against
   the restored releases and items.
4. Replay pending grants in delivery order with the original account and IDs.
   A lost response must return the original receipt. A duplicate award must
   leave one item. The target rejects late activations for deleted owners or
   collections and reserves retired operation and evidence keys.
5. Check two events with the same item ID while the Event Services, TiDB and
   claims stand-in are offline. The saved edit and later award belong only
   to the first event. A replacement holder sees neither collection. The
   source remains unchanged.

On any unexpected result, keep reads and delivery closed and preserve the
source, archive and event recovery records. Discard the isolated target,
investigate the failed check and start again. Never skip a missing receipt,
substitute the current card holder or mint a replacement operation ID.

## Limits and decisions before hosted use

The fixture supplies trusted delivery and deletion lists. It cannot prove
their completeness, authenticate a deletion or receive Portal notifications.
Stop if either list is stale or unavailable. The test restores one small copy
in memory. It cannot recover missing artwork, infer post-copy edits or
reconstruct acknowledged grants missing from the copy. Those require a
newer copy or separate reconciliation. It measures neither hosted capacity
nor recovery time. The exercise checks storage reads and item ownership.
Session verification and viewer compatibility need separate acceptance tests.

Before a hosted rehearsal, freeze writes and drain deliveries. Keep a private,
access-controlled copy and independent integrity record. Limit backup access
to source reads and private backup writes. Give the recovery operator read
access to the copy, archive and verified ledgers and write access only to a
fresh isolated target. Keep event and publishing credentials out of recovery.
Agree who authorises reopening and verify the latest deletion records again
before any cutover.

Julian has yet to approve keeping collections until owner or Portal account
deletion. Card release and event retirement leave collections intact. Adam
and Julian still need to agree on backup frequency and expiry, acceptable
data loss and downtime, Portal deletion verification, retention of receipts,
evidence and deletion records, and expiry of unreferenced releases. Keep
deletion safeguards effective across every restorable copy and retry window.
The rehearsal blocks reactivation indefinitely within its temporary target.
Reactivation policy remains open. No expiry job or hosted credentials ship
with this exercise.

See [ADR 0012](adr/0012-account-memories.md) and the
[hosting spec](../.scratch/db-hosting/spec.md#future-events-with-live-collections-bac-231).
