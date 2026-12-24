# A Cloud Run stack for a new event

[BAC-224](https://linear.app/geekykey/issue/BAC-224) covers the
[ownership plan](../../.scratch/repo-split/boundaries.md) and the
[inventory of jobs and migrations](../../.scratch/repo-split/inventory.md).
This project owns one new event API per Pulumi stack. The existing
[runbook](../README.md) still governs both showcase deployments. Both shared
Workers still use the showcase claims endpoint. Leave those services, keys,
databases and routes in place.

## Check locally

Use Python 3.12 to 3.14 and uv. The first command downloads locked Python
packages if needed. The tests use Pulumi's mock monitor with no CLI, backend,
credentials or cloud provider process.

```sh
cd infra/event
uv sync --locked
uv run --locked --offline python -m unittest -v
uv run --locked --offline python ../../.scratch/repo-split/check-boundaries.py | diff -u ../../.scratch/repo-split/evidence.txt -
```

The tests compare the resources, grants, protection flags and outputs for
alpha production, alpha staging and beta production. They exercise bootstrap,
release and retirement. The separate inventory check reads the current Worker
routes, workflows and SQL journal. Neither check proves provider behavior,
effective permissions, data isolation or live routing.

## Prepare a stack

Keep one reviewed copy of the public catalog for all new events. Supply it as
`catalog.json` beside the program. [The example](catalog.example.json) uses
fictional hosts and pins. It shows beta before its first release and alpha
afterwards. Never put credentials in this file or in Pulumi config.

Use the same project, region and catalog revision for each comparison. The
program checks every entry for collisions and selects only the current stack.
It cannot detect names reserved outside that catalog. Reserve the names with
the shared owner first. Keep the project, event ID and environment fixed for
the lifetime of a stack. The ID starts with a lowercase letter and takes up
to 11 more lowercase letters, digits or underscores. Replace underscores with
hyphens and use `ev-<id>-stg` or `ev-<id>-prod` as the stack name.
For example, `ev-alpha-prod` owns the following resources.

| Resource | Access |
| --- | --- |
| Runtime account `ev-alpha-prod` | Reads `ev-alpha-prod-app-secrets` |
| Release account `ev-alpha-prod-deployer` | Reads `ev-alpha-prod-migration-database-url`, acts as that runtime, writes to the event image repository and has Run Viewer on the event service |
| Docker repository `ev-alpha-prod` | Holds that stack's images |
| Cloud Run service `ev-alpha-prod` | Accepts public requests once released. Runs the pinned digest and reads the pinned app bundle |

A release can change the code running as the runtime account. Treat release
approval as access to that event's data. Secret Manager grants cover the
named secret's enabled versions. Disable superseded versions after rollout.

### Prerequisites for a provider trial

1. Agree on a separate state location, lock, access policy and infrastructure
   operator for each stack. Keep state and provisioning rights away from
   release jobs. The shared operator owns the project, APIs and identity pool.
2. Have Julian authorize the numeric GitHub owner and repository IDs. This
   proposal needs a separate `event-releases` pool with one GitHub provider.
   Keep the existing `github` pool and its provider unchanged. Restrict tokens
   to approved owner and repository pairs, the protected `refs/heads/main`
   branch and the matching protected GitHub environment. Require the named
   reviewer there. Both staging and production use main in this slice.
   Map `attribute.release` from verified claims to
   `<repository_owner_id>_<repository_id>_<environment>_main`. For alpha
   production the value is `100_101_production_main`. Reject missing claims
   and other refs before mapping. Each stack grants impersonation on its own
   deployer to that principal set alone. Test wrong owner, repo, branch and
   environment tokens before enabling a job.
3. Review a bootstrap preview with no `release` field. Expect two accounts,
   one repository, two empty secrets and five individual grants. No Cloud Run
   service exists yet. After separate approval, the operator can provision
   these resources and use the public `handoff` output for the next steps.

## Release inputs

* The database operator creates the indicated TiDB database, app login for
  DML and migration login for DDL and DML on that database alone. The current
  login script targets the showcase. Replace those targets before reuse.
  Keep backups outside the stack. Run the event's journal in order before
  moving traffic. Never copy showcase claims, writer data or token kinds.
* The event credential contact versions the app bundle with `DATABASE_URL`,
  `SESSION_SECRET` and a fresh `EVENT_SERVICE_KEY`. Use a starter image that
  boots with those three fields. The current showcase build requires
  `CLAIMS_STAND_IN_KEY`. Wait for the starter change before testing a real
  release. Never give the starter the shared key. Version the separate
  migration URL for the migration job as `TIDB_MIGRATION_URL`.
* Push the build to `handoff.IMAGE`. Review the full lowercase Git commit
  SHA (`release.commit`), SHA-256 digest and both
  positive version numbers together in `release`. Serialize migrations and
  releases per stack. Pulumi owns the revision and sends all traffic to the
  latest ready revision. Keep migrations compatible with rollback. Set
  `release.warm` to true for one warm instance. To rotate credentials, add
  versions, update the pins, verify rollout and then retire old versions.
* Supply distinct HTTPS API and screen origins. The event operator still
  needs to set up the domain mapping, DNS records, web Worker, assets and
  proxy using `handoff.web`. Both local permission lists default to empty.
  Leave `portal_sign_in` false until configured. Enabling it sets `EVENT_ID`
  and `GEEKYKEY_PUBLIC_URL` together. Choose `off` or `event` for `token_kinds`.
* Send `proposed_registration` to the shared owner for separate review.
  Coordinate the matching Worker key named by `worker_key_name` out of band
  with Julian for production or Adam for staging. Rotate both copies together.
  The program writes no registry entries, Worker secrets or Portal resources.

Before adoption, review provider previews for adding beta and removing alpha,
test the release in a disposable environment and agree on backup retention.
New release jobs and any imports of existing deployments need separate review.

## Verify a migration before Pulumi runs

The [producer changes](producer.md) are pending. Leave releases disabled until
the infrastructure owner approves the signer, key rotation, deployment records
and lock store. Bootstrap still needs no evidence. Every preview and update
with a selected release checks the signature before registering any resources,
including during retirement. Existing services continue running if the check
fails. Older entries elsewhere in the catalog may omit the commit.

1. Hold one exclusive operator lock per stack across publish, migration,
   preview, update, screens and verification. Freeze event main and the
   reviewed catalog. Save the prior handoff, pins, Worker version and backup.
   Generate a fresh nonce with `python -c 'import secrets; print(secrets.token_hex(32))'`
   for this operation. Register it with the signer under the lock.
2. Pin `geekykey-event:migrationPublicKey` in operator-controlled stack
   config to the independently verified raw Ed25519 public key (64 hex
   characters). Only infrastructure owners may change this key, the catalog,
   stack config, state or program. Never accept a key from the evidence.
3. Review the migration run and attempt independently. Supply the two
   objects below as Pulumi stack config. The signature placeholder is invalid.

```yaml
config:
  geekykey-event:migrationApproval:
    nonce: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    run_id: 123
    run_attempt: 2
    purpose: release
  geekykey-event:migrationReceipt:
    completed_at: 1800000000
    issued_at: 1800000010
    signature: "<128 lowercase hex characters from the signer>"
```

4. Check the lock, current main SHA, registry digest, latest attempt and
   stack state again before applying. Both migration completion and signature
   must be less than 30 minutes old for a new release. Stop on expiry,
   supersession, lock loss, partial DDL or drift. Reconcile with the database
   owner before starting again. Never reuse a saved plan after losing the lock.
5. Verify readiness and record the applied pins and migration proof. The
   released handoff adds `IMAGE_DIGEST` and `RELEASE_COMMIT` alongside
   `IMAGE` and both version references. Refresh the screens environment.
   Close the nonce and clear both temporary config objects before unlocking.

Pulumi verifies offline. It cannot see a later run, a moved branch or a
revoked lock. The same signed input works again during its validity window
if the operator restores the same nonce. GitHub job concurrency and the
Pulumi update lock each cover only part of the sequence.

For maintenance or retirement, use `maintain` for the current verified pins.
For rollback, restore a recorded compatible release including its commit and
both enabled versions. Use `rollback` and restore the matching Worker and
routes. Both purposes require a new nonce and fresh signed authorization
for the original successful migration. Never replay old DDL or remove
`release` to roll back. If compatibility or history is uncertain, isolate
traffic and plan a forward repair with the database owner.

This proposal reduces the event account's Run grant to Viewer so the job can
inspect rollout without writing traffic. Review inherited grants too. For any
previously applied experimental stack, reconcile the protected Developer
grant separately before enabling jobs. Reject service replacement or deletion.
Leave the manual staging and production deployments unchanged.

## Retire one stack

Keep the catalog entry and its release pins in place. Stop sign-ins and
station traffic, drain retries and retain a restricted backup. The shared
owner removes that registration and revokes the Worker key. Check claims and
kind lookups for remaining dependencies and verify the surviving event.
Stop if any check fails.

Record the evidence in the retirement review. Only then supply a
`geekykey-event:retirement` object in that stack's Pulumi config. Set
`stack` to the exact stack name. The required confirmations are
`traffic_drained`, `backup_retained`, `registration_removed`,
`worker_key_revoked`, `claims_detached`, `kinds_detached` and
`survivors_verified`. Each must be true. These are operator attestations.
The program cannot inspect the shared services.

Review the update that revokes release trust and clears Pulumi protection
on the remaining resources. After that update, review the destroy preview
separately. Only this event's resources should disappear. Remove the catalog
entry last. Retire external routes and web resources separately. Database
deletion requires separate approval and must preserve retained backups.
