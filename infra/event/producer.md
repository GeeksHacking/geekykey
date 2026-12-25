# Migration receipt contract

Only a reviewed downstream copy of `.github/workflows/release.yml` may
produce this evidence. The local export and the older summary-only workflow
cannot authorize a release. Review the workflow at the catalog commit,
including every job with OIDC access. A certificate identifies a workflow,
not the code path it took or the state of the database.

## Producer

Use a manual `migrate` dispatch on protected main, attempt 1. Bind the
private plan hash and operator-selected run ID before the target environment
approves the migration. A separate GitHub-hosted job named `attest` must
require success of `release` and approval in `<target>-evidence`. It reads
the protected plan and the completed job record. Give it no event checkout,
cloud access or database credentials. Only this job needs attestation write
access. Keep the reviewed workflow and environment protections in place.

Publish a [custom attestation](https://github.com/actions/attest) with one
subject named `migration-receipt.json`. Its SHA-256 digest covers the private
file below. Set the predicate type to
`https://github.com/GeeksHacking/event-template/attestations/migration/v1`
and the entire predicate to `{"version":1}`. This URI names the format.
Each stack selects its own trusted repository.

GitHub publishes [public repository attestations](https://docs.github.com/en/actions/concepts/security/artifact-attestations).
Treat the certificate, repository, commit, run, timestamps and digests as
public. Keep the handoff, nonce, pins, plan and receipt out of logs, job
summaries, dispatch inputs, artifacts and source control. Use a fresh random
nonce so observers cannot enumerate the other fields from the receipt hash.

## Private bytes

Use compact JSON sorted by ASCII key, with no spaces or final newline.
All values are ASCII strings. Write integers in decimal without leading
zeros. Use exactly the fields in [the fictional fixture](fixtures/migration-v1.json).
Its SHA-256 is `c5cfbca6e56bd616f1d3e5a0bcdf5b1ab7b0bc40b60dd01ace3bde8b4ed56099`.

| Keys | Source |
| --- | --- |
| `type` | `geekykey.event.migration.v1` |
| `project`, `region`, `stack`, `environment` | Selected catalog entry and stack |
| `owner_id`, `repository_id` | Approved numeric GitHub identities |
| `workflow`, `ref`, `trigger` | `.github/workflows/release.yml`, `refs/heads/main`, `workflow_dispatch` |
| `phase`, `conclusion`, `purpose` | `migrate`, `success`, `release` |
| `commit`, `digest`, `app_version`, `migration_version` | Reviewed release pins |
| `nonce`, `run_id`, `run_attempt` | Independent operator challenge, selected run and `1` |
| `completed_at`, `issued_at` | Release job completion and evidence issue times in Unix seconds |

The operator can reconstruct these bytes with the reviewed downstream
`deploy/receipt.mjs` on a separate machine. Only the file crosses into the
[operator procedure](README.md#verify-a-migration-before-pulumi-runs).
Never run downstream scripts in the Pulumi account.
