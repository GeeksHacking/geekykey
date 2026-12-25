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

Keep one private, reviewed copy of the catalog for all new events. Supply it as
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
   reviewer there. Restrict the provider to manual dispatch of
   `.github/workflows/release.yml` on main. Exclude evidence environments
   from cloud trust. Both staging and production use main in this slice.
   Map `attribute.release` from verified claims to
   `<repository_owner_id>_<repository_id>_<environment>_main`. For alpha
   production the value is `100_101_production_main`. Reject missing claims
   and other refs before mapping. Each stack grants impersonation on its own
   deployer to that principal set alone. Test wrong owner, repo, branch and
   environment tokens before enabling a job.
3. Review a bootstrap preview with no `release` field. Expect two accounts,
   one repository, two empty secrets and five individual grants. No Cloud Run
   service exists yet. After separate approval, the operator can provision
   these resources and use the private `handoff` output for the next steps.

## Release inputs

* The database operator creates the indicated TiDB database, app login for
  DML and migration login for DDL and DML on that database alone. The current
  login script targets the showcase. Replace those targets before reuse.
  Keep backups outside the stack. Run the event's journal in order before
  moving traffic. Never copy showcase claims, writer data or token kinds.
* The event credential contact versions the app bundle with `DATABASE_URL`,
  `SESSION_SECRET` and a fresh `EVENT_SERVICE_KEY`. The starter accepts those three
  fields. Only the showcase needs `CLAIMS_STAND_IN_KEY`. Never give the
  starter the shared key. Version the separate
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

Leave releases disabled pending a disposable trial, approval of the state
and lock store, and a recovery procedure. Bootstrap has no evidence check.
Every preview and update that selects a release runs [the verifier](evidence.py)
before registering resources. A failed check leaves existing services running.
The showcase deployment process does not change.

### Prepare the operator account

Use one trusted operator account on one host with persistent private storage.
Only infrastructure owners may change its tools, program, catalog, stack
configuration and state. Use a reviewed GitHub CLI (tested locally with
2.97.0) with read access to attestations, Actions and contents on github.com.
Pulumi marks the handoff as secret. Read it only in the private operator
session. Keep previews, state and logs private too. Verification needs network
access. Do not run this program in the event repository or on its runners.

Pin the exact case-sensitive downstream repository in each stack. Confirm
the catalog's numeric owner and repository IDs independently. Set `approver`
to the GitHub login required in both the target and `<target>-evidence`
environments. Require protected main only, no bypass and no self-review.
Use a public non-fork repository. An external organisation can supply its
own repository, IDs and reviewer after the infrastructure owner approves
its trust grant. The template itself cannot release.

```yaml
config:
  geekykey-event:migrationTrust:
    repository: example/alpha
```

### Release under one lock

1. Acquire the exclusive stack lock before publish. Hold it through migration,
   Pulumi preview and update, screens and final checks. Freeze main, catalog,
   dispatches and environment settings. Save the previous revision, pins,
   Worker version, routes and database backup. GitHub concurrency and Pulumi's
   state lock each cover only part of this operation.
2. Check the [producer contract](producer.md) at the approved commit. Review
   the image digest, migration journal and both secret versions. Generate a
   fresh random 32-byte nonce for the private plan. Follow the downstream
   activation guide to dispatch `migrate`. Before approving, independently
   record the plan nonce, selected run ID, attempt and purpose under the lock.
   Check the plan hash and target before each environment approval.
3. Use `umask 077` and a persistent operator-only directory
   `~/.local/state/geekykey/<stack>/` (mode 0700). Write the independent
   record as `approval.json` there. Never derive it from the receipt. The
   following values are fictional.

```json
{"nonce":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","run_id":123,"run_attempt":1,"purpose":"release"}
```

4. Wait for the entire run to succeed. Place the private
   `migration-receipt.json` in that directory. The program reconstructs every
   field except the two timestamps. It checks the [verified CLI result](https://cli.github.com/manual/gh_attestation_verify),
   [job records](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt),
   [approvals and latest attempt](https://docs.github.com/en/rest/actions/workflow-runs)
   and [protected main](https://docs.github.com/en/rest/branches/branches#get-a-branch).
   Migration completion must be less than 30 minutes old.
5. Review the preview. Recheck the lock, latest dispatch, registry digest,
   pins and stack state before applying. The update reserves the run and
   nonce before resource registration, even if a later provider call fails.
   Preserve the `used-*` and `nonce-*` files permanently. Preview does not
   consume evidence. Never restore a previous ledger or reuse a saved plan.
6. Check the serving revision and traffic. Refresh the private screens
   handoff including `IMAGE_DIGEST` and `RELEASE_COMMIT`. Verify the same pins
   and health before publishing screens. Record the outcome, archive the
   receipt and approval privately outside the active directory, remove the
   temporary run and plan secrets and release the lock.

The files prevent reuse on that host. They cannot coordinate multiple hosts,
detect a lost lock or rule out another dispatch after the final GitHub read.
Stop on lock loss, expiry, cancellation, partial DDL, failed verification or
drift. Close the approval and reconcile with the database owner before any
retry. An unsuccessful workflow can still have changed the database.

### Recovery and maintenance

Only a fresh release is supported. Maintenance, retirement of a released
stack and rollback to earlier pins need a separate reviewed authorization
path before adoption. Never replay evidence, remove `release`, delete a
reservation or rerun migrations to authorize rollback. Under the lock,
isolate traffic if necessary and review the prior digest, schema compatibility,
enabled secret versions, Worker and routes with the database owner. Use an
approved recovery procedure or plan a forward repair. Keep the operation
blocked if neither is available.

This proposal reduces the event account's Run grant to Viewer so the job can
inspect rollout without writing traffic. Review inherited grants too. For any
previously applied experimental stack, reconcile the protected Developer
grant separately before enabling jobs. Reject service replacement or deletion.
Leave the manual staging and production deployments unchanged.

## Retire a bootstrap stack

Use this procedure only for a stack that has never had a release. Check
the stack history first. Never remove release pins to enable retirement.
Keep the catalog entry in place. Stop sign-ins and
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
