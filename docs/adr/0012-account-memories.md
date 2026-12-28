# GeekyKey keeps each account's event memories during and after each event

Accepted on 28 December 2026 for future events. [BAC-230](https://linear.app/geekykey/issue/BAC-230) tracks delivery.

Participants open GeekyKey to customise avatars and arrange rooms during the event.
GeekyKey remains the source of truth after closing day.
A participant should be able to revisit their 2027 workshop after the organiser
has removed the Event Service, database and domain. A later event can give them
a different avatar, collection and environment without changing the workshop.

## Scope

This decision changes the database restriction in [ADR 0003](0003-event-service-on-cloud-run-geekykey-service-without-a-database.md)
only for account memories and their delivery and recovery records. GeekyKey
stays on Cloudflare Workers. Event Services stay on Cloud Run with TiDB.
StationSockets Durable Objects continue to handle station connections.

The [API agreement](../../apps/API-AGREEMENT.md) and [hosting spec](../../.scratch/db-hosting/spec.md)
still describe a Worker without a database. They govern current behaviour.
[BAC-231](https://linear.app/geekykey/issue/BAC-231) must reconcile them and
the domain vocabulary before implementation. This decision defines no endpoints.

## What each service owns

- Portal authenticates people and owns registration, attendance and token
  ownership. It stores no artwork or inventories.
- GeekyKey stores collections and catalogue metadata in Cloudflare D1. Separate
  environments and scope each collection to the issuer, stable Portal subject
  and event ID. Each event has its own ID,
  title, release, avatar, earned items and layout. Account records reference
  assets by ID. Only owners can edit their avatars and rooms. Validate item
  ownership and reject stale layout revisions.
  The event picker reads these records independently of live routing.
- GeekyKey keeps immutable releases in private R2 storage. An event can submit
  files only for its own release. GeekyKey checks file types, sizes, checksums
  and references before publishing the manifest. A release includes its
  catalogue, artwork and viewer format version. The GeekyKey viewer supports
  archived formats without loading code from a retired event.
- Each Event Service decides live outcomes and holds temporary game state.
  The shared repository defines versioned messages. The template implements
  optional delivery. Event repositories supply content and rules.

## Who can revisit a memory

A verified use of a key followed by a qualifying accepted event action opens
a memory. Registration, attendance alone and opening a static NFC URL do not.
Confirm qualifying actions, reader evidence and offline handling in BAC-231.
Reject ambiguous ownership. Never infer historical ownership from today's card.

Only the signed-in owner can reopen the memory. Losing or replacing a card
preserves access. A new holder qualifies independently and inherits nothing.
An issuer change requires an explicit account mapping.

## Delivering and retiring an event

1. The event commits the outcome and pending delivery together in TiDB.
   Bind the delivery to the account verified at acceptance and a stable operation ID.
2. GeekyKey authenticates the event, checks its scope and the published release,
   then commits the change and receipt atomically in D1. A retry with
   the same contents returns the receipt. Reject conflicting reuse of the ID.
3. Stop new awards, drain retries and reconcile the closing export with receipts.
   Check every referenced release and test owner reads with live dependencies
   disconnected. Keep the event recoverable if any check fails.
4. Retire only event resources. Event credentials cannot delete shared assets
   or account data. Keep private backups separate from artwork and apply
   deletions during restore. Agree retention and recovery targets in BAC-231.

## Consequences

D1 lets GeekyKey check asset references and reconcile receipts across accounts
without a second index across per-account objects. Scope owner queries explicitly.
Use unique operation keys for grants and store layouts separately so a concurrent
edit cannot erase an award.
Shared files in R2 avoid copying artwork for every participant. Publishing
assets first avoids assuming one transaction spans R2 and D1.

[BAC-238](https://linear.app/geekykey/issue/BAC-238) tests D1 before rollout.
Measure burst latency, indexed reads and writes, retries and storage growth.
Revisit capacity or storage if the workload exceeds the available budget.
Local tests cannot establish hosted throughput.

GeekyKey now owns long-term viewer compatibility, access control and recovery.
Before the first retirement, restore a backup and revisit two distinct events
with both Event Services, databases and the legacy claims stand-in offline.
Verify isolation after card reassignment and confirm deleted data stays deleted.
