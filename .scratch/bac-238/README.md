# BAC-238. Can D1 deliver rewards during two events?

Keep D1 as the candidate for [ADR 0012](../../docs/adr/0012-account-memories.md).
The local trial preserved every award and rejected stale edits. At 500 people
the model uses 23% of daily D1 writes. At 2,000 it uses 92%. Plan around
writes first. Before rollout, measure hosted bursts and Worker CPU in an
approved test environment and subtract existing account traffic from each
budget. Keep the TiDB outbox recoverable through quota errors and retry with
the original operation ID. StationSockets and Event TiDB stay where they are.

## Reproduce locally

Run from the repository root with Node 24 (tested with 24.22.1) and npm.

```sh
cd .scratch/bac-238
npm ci --no-audit --no-fund
npm test
```

The lockfile pins Miniflare 4.20260730.0 and workerd 1.20260730.1.
The runner dispatches synthetic requests to a local Worker with two fresh
D1 databases in succession. It exits on an assertion failure. No Cloudflare
account, credentials, event infrastructure or R2 objects are needed.
The first database tests correctness. The second measures volume. The three
unlabelled storage lines give participant count, empty bytes and current bytes.
Times vary by machine and scheduling.

## What passed

The Worker inserts a receipt keyed by event and operation. An insert trigger
creates the room if needed and appends the grant. The same D1 batch reads
the stored receipt. A duplicate skips the trigger and must match the stored
issuer, subject and item before it can receive that receipt.

- A forced CHECK failure at the end of the batch left zero receipts, rooms
  and grants. Retrying that operation 32 times concurrently produced one
  grant, one room and one receipt UUID shared by all callers. The burst
  cost 32 reads and six writes. Local p50/p95 were 39.21/41.68 ms.
- Changing the item, subject or issuer returned a conflict without a receipt.
  Two competing payloads for a fresh key produced one winner and only its grant.
- One existing room received 100 distinct awards at once. All survived.
  The burst cost 100 reads and 400 writes. Local p50/p95/p99 were
  77.56/100.88/101.29 ms. The slowest call took 101.31 ms.
- Two saves at revision zero raced another grant. One save advanced the
  revision to one. A later stale save failed. The winning layout and all
  102 items remained. Saves check ownership of the single placed item.
- Changing any one of issuer, subject or event gave an empty view and
  prevented edits to the first room. Separate rooms could not place its
  item. The second event reused the operation ID independently. The original
  account saw both events in its picker.

The fixtures supply trusted identities and event scope. These tests cover SQL
isolation, not authentication. They omit release validation, full payload
versioning, real card ownership, delivery from TiDB, backups and retirement.
The commands are private test inputs. BAC-231 still governs contract work.

## Measured workload

Each of 500 accounts visited both events in one UTC day. Each visit issued
five distinct awards, retried the first once, saved once and read the room
twice. Each account opened the picker once. Groups of 25 accounts ran
concurrently with sequential calls per account. Each request made one D1
batch. The table excludes setup, measurement probes and the correctness run.
Times cover local dispatch through JSON decoding, including queueing.

| Operation | Requests | Rows read | Rows written | p50 ms | p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| First award | 1,000 | 1,000 | 6,000 | 19.86 | 29.83 |
| Later award | 4,000 | 4,000 | 16,000 | 19.75 | 32.10 |
| Retry | 1,000 | 1,000 | 0 | 19.66 | 34.04 |
| Save | 1,000 | 2,000 | 1,000 | 19.57 | 30.50 |
| Read room | 2,000 | 13,920 | 0 | 19.01 | 34.48 |
| Picker | 500 | 1,480 | 0 | 14.40 | 29.07 |
| Total | 9,500 | 23,400 | 23,000 | 19.41 | 32.24 |

The runner sums each statement's rows_read and rows_written metadata.
A control insert cost one write without an index and two with one index.
The 5,000 receipts, 5,000 grants and 1,000 rooms each add one index entry.
That accounts for 11,000 index writes plus 11,000 table inserts and 1,000
updates to unindexed fields. Another index on every grant would cost 5,000
more writes here. The indexed range reads sometimes counted more rows than
the returned records. The model uses the observed counts.

D1 size_after grew from 32,768 bytes empty to 319,488 at 100 accounts,
737,280 at 250 and 1,433,600 at 500, including indexes. That averages
2,802 added bytes per account across both events with short IDs and a
one-item layout. Longer IDs, larger layouts and additional indexes change it.

## Free budgets and projections

Checked Cloudflare's documentation on 28 December 2026.

- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
  allow 100,000 requests daily and 10 ms of CPU per HTTP request on Free.
  Elapsed times above cannot establish CPU usage.
- [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)
  allows 5 million rows read and 100,000 written per day, resetting at
  00:00 UTC. Index writes count. Daily exhaustion can block queries.
  [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
  allow 10 databases, 500 MB each and 5 GB total on Free. A batch counts
  once against 1,000 queries per invocation. Each database processes queries
  serially. Local scheduling cannot predict hosted queue depth or overload.
- [R2 Standard pricing](https://developers.cloudflare.com/r2/pricing/)
  includes 10 GB-month, 1 million Class A and 10 million Class B operations
  monthly, with free egress. These allowances do not apply to Infrequent Access.

The projection scales the measured 19 calls, 46.8 reads, 46 writes and
incremental storage per person. Add 20 Worker requests per person for ten
private object GETs per event, each with one R2 read and no extra D1 lookup.
Assume one such day per month, two 50 MB releases retained all month and
100 single PUTs per release. R2 would use 0.1 GB-month and 200 Class A
operations, leaving 9.9 GB-month and 999,800 Class A operations. At 500
people, 10,000 GETs leave 9,990,000 Class B operations. At 5,000 people,
100,000 GETs leave 9,900,000. Retained releases accumulate across months.

| People | Worker requests | Requests left | D1 reads | D1 writes | Writes left | D1 MB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 500 | 19,500 | 80,500 | 23,400 | 23,000 | 77,000 | 1.43 |
| 1,000 | 39,000 | 61,000 | 46,800 | 46,000 | 54,000 | 2.83 |
| 2,000 | 78,000 | 22,000 | 93,600 | 92,000 | 8,000 | 5.64 |
| 2,500 | 97,500 | 2,500 | 117,000 | 115,000 | -15,000 | 7.04 |
| 5,000 | 195,000 | -95,000 | 234,000 | 230,000 | -130,000 | 14.04 |

Negative values show demand beyond Free. At 500 people the model leaves
4,976,600 reads and about 498.57 MB in an otherwise empty database.
At 46 writes each, 2,173 people fit before any other writes. Even at 500,
one extra room read per minute per person for three hours would add 90,000
requests and exceed Workers Free. Avoid continuous polling.

These estimates exclude existing Worker traffic, catalogue and recovery
records, asset authorization queries, publication checks and other account
usage. Hosted networking, contention, billing counters and retry storms
remain unmeasured. Check those costs before committing to an event size.
