# Pending event-template changes

At [f726bbcc](https://github.com/GeeksHacking/event-template/tree/f726bbccae7268dcff90d014d0500b6cfd771c17),
the release workflow writes a job summary. Pulumi needs an authenticated
receipt. Keep the signing key outside the event repository and its runners.

## Migration and signing

1. Extend the manual migration dispatch with the operator's public nonce.
   Require the catalog commit to equal the checked-out main SHA. Keep the
   protected environment, exact stack, commit tag, digest, database and
   migration login checks. Bind the validated public pins and nonce to the
   run and attempt. Never include a database URL or access token.
2. Have an independent signing service verify GitHub's authenticated run,
   job and step records after completion. Check numeric owner and repository
   IDs, reviewed workflow revision and path, protected main, dispatch inputs,
   matching environment approval and the exact successful migration step.
   Reject skipped steps, forks, superseded attempts and untrusted artifacts.
   Confirm the validated target and pins against the locked operation.
   An event job must have no general signing permission.
3. Sign once for the active nonce and latest successful attempt. Keep an
   audit record of the signed statement and confirmed deployments. For
   maintenance require the currently deployed tuple. For rollback require
   a prior verified deployment and fresh approval of schema compatibility
   and secret validity. Verify the archived successful migration in either
   case. Preserve its original completion time and run identifiers.

## Signed bytes

Use Ed25519 over compact UTF-8 JSON with keys sorted in ASCII order, no
whitespace or trailing newline. Every value is an ASCII string. Encode
numbers as decimal without leading zeros. The [offline fixture](test_evidence.py)
builds the message independently. Include exactly these fields.

| Keys | Values |
| --- | --- |
| `type` | `geekykey.event.migration.v1` |
| `project`, `region`, `stack`, `environment` | Handoff project, region, service and approved staging or production target |
| `owner_id`, `repository_id` | Verified numeric GitHub identities |
| `workflow`, `ref`, `trigger` | `.github/workflows/release.yml`, `refs/heads/main`, `workflow_dispatch` |
| `phase`, `conclusion` | `migrate`, `success` |
| `commit`, `digest`, `app_version`, `migration_version` | Validated release pins |
| `nonce`, `purpose` | Operator challenge and `release`, `maintain` or `rollback` |
| `run_id`, `run_attempt` | Successful migration attempt |
| `completed_at`, `issued_at` | Migration completion and signing times in Unix seconds |

Return the lowercase hex signature and both integer timestamps as
[`migrationReceipt`](README.md#verify-a-migration-before-pulumi-runs).
The verifier reconstructs all other fields from trusted inputs.

## Screens

Require `IMAGE_DIGEST` and `RELEASE_COMMIT` to match the requested pins and
checked-out SHA before publishing. Retain live Run readiness, traffic,
version and health checks. Update the activation guide and test wrong
digests, stale attempts and skipped migrations before a disposable trial.
