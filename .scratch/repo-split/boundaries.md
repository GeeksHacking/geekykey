# Which stack can remove an event?

[BAC-224](https://linear.app/geekykey/issue/BAC-224/map-pulumi-stacks-and-deployment-jobs-to-their-owners) proposes one Pulumi stack per event and environment. GeekyKey currently uses a [manual runbook](../../infra/README.md) and deployment files. Only Portal has a Pulumi program in the repositories reviewed. This plan works while Portal approval is pending.

**Keep the first event running.** In both environments the [Worker](../../apps/geekykey-service/wrangler.jsonc) sends shared requests to the showcase API. Even with Portal claims enabled, [the service](../../apps/geekykey-service/src/config.ts) still needs the stand-in for token kinds. Deleting the API, its key or its database could break every event. The local removal test passes only after those dependencies and the registration have gone.

## State and authority

Give each stack its own state, lock and deploy identity. Keep state access outside event deploy roles. Pass public outputs by reviewed configuration. Never grant an event access to Portal state, the shared Worker, another event's secrets or a project-wide IAM policy. Use individual IAM members. Give the infrastructure operator the grants needed to provision resources separately from the release job. Protect existing databases and shared resources against deletion. Import existing resources once under their current names after a separate review of the provider diff.

| Owner | Resources and current names |
| --- | --- |
| Shared GeekyKey, project | Keep the Google project `geekykey-b035a`, billing link, proposed budget and notification channel, team log viewer grants, Run, Artifact Registry, Secret Manager, IAM, IAM Credentials and STS APIs. Keep the `github` workload identity pool and existing `geekykey` provider, Cloudflare account, DNS zone and TiDB cluster outside event lifecycles. Keep the existing `event-service` image repository and its shared staging and production images until both retire. Preserve the Firebase project, Auth providers, authorized domains, OAuth redirects, guest cleanup, quotas and rollback revision for the old login flow. |
| Shared GeekyKey, per environment | Own `geekykey-service` at `key-api.geekshacking.com`, `geekykey-service-staging` on workers.dev, `geekykey-web` at `key.geekshacking.com`, their builds, routes, logs, `ASSETS` and `GEEKYKEY_SERVICE` bindings. Own `STATION_SOCKETS`, its SQLite class `StationSockets` and Wrangler migration `v1`. Keep `STATION_LIMIT` (7101), `USER_LIMIT` (7102), `TOKEN_LIMIT` (7103), `TOKEN_WRITER_LIMIT` (7104), tap limits, deadlines, `GEEKYKEY_ADMINS`, `TOKEN_KIND_VIEWERS`, station routing, writer records and the event registry here. The staging Worker has separate objects and no matching web Worker in this checkout. |
| Portal | Keep identity, OpenIddict, the Web and machine registrations, issuer, signing keys, user UUIDs, future ownership and any approved role source in Portal. See the [Portal inventory](inventory.md#portal). No Portal stack per event. |
| Individual event, per environment | Own the Cloud Run service, revisions, traffic and warm instance setting, runtime and deploy accounts, their grants, pinned secrets, database, logins, migration journal, restricted backups, station registrations, app data, web Worker, assets, build, proxy, logs, API domain mapping, web route and individual DNS records. Allocate a dedicated image repository and repository trust grant per new stack. Retain backups separately through the agreed retention period. |

Today production uses `event-service`, `event-api.geekshacking.com`, `event-web`, `event.geekshacking.com`, database `geekykey` and logins `geekykey_app`, `geekykey_migrate`. Staging uses `event-service-staging`, its run.app URL, `geekykey_staging`, `geekykey_stg_app` and `geekykey_stg_mig`. Each runtime account takes the service name. Append `-deployer` for its release account. The current [login script](../../apps/event-service/scripts/logins.ts) hardcodes these targets. A copied deployment must replace those targets and the shared image path before use.

## Inputs for a new event

1. Record the immutable event ID, display name, environment, repository ID and owner, allowed ref, release approver and credential contacts. Reserve a unique physical name for each environment. The fixture accepts a narrower subset of the [login package](../../packages/login-link/src/login-link.ts) IDs so names fit the example accounts. Reject duplicate IDs within an environment, normalized names, logins, hostnames and key references before planning.
2. Supply `PROJECT_ID`, `REGION` (currently `asia-southeast1`), `WORKLOAD_IDENTITY_PROVIDER`, `IMAGE`, `SERVICE`, `DEPLOYER`, database and login names, `SECRETS` and `MIGRATION_SECRET` version references. Julian must authorize the new repository explicitly. Restrict production to its protected main branch. Bind workloadIdentityUser to its deployer alone. Grant it writer on its image repository, run.developer on its service, serviceAccountUser on its runtime and secretAccessor on its migration secret. Give the runtime secretAccessor on its app bundle only. Keep public run.invoker scoped to that service.
3. Choose separate HTTPS API and screen origins. Set `EVENT_API_URL`, `VITE_LIVE_API=1`, `VITE_GEEKYKEY_PUBLIC_URL`, `GEEKYKEY_SERVICE_URL`, `TAP_COOLDOWN_SECONDS`, `DEV_AUTH_ENABLED=false`, `ORGANIZERS` and `MAP_SCREENS`. Use local permission lists for the selected identity system. Cloud Run supplies `PORT`. For Portal login set `EVENT_ID` and `GEEKYKEY_PUBLIC_URL` together. Leave login disabled in an unconfigured staging environment.
4. Send the proposed `EVENT_SERVICES` entry (`id`, `name`, `url`, `public_url`, `portal_sign_in`, `meetings`) to the shared owner for separate review. Keep the screen host distinct from GeekyKey and the other events. Register the matching Worker key before activation. Only GeekyKey sets `PORTAL_OIDC_ISSUER`, `PORTAL_OIDC_CLIENT_ID`, `PORTAL_OIDC_REDIRECT_URI` and `PORTAL_CLAIMS_ENABLED`. [ADR 0010](../../docs/adr/0010-geekykey-signs-portal-users-in-to-events.md) gives the login flow. Keep branding, questions, venue, sponsor assets and optional games in the event repository.

## Rotation

Follow [operations](../../docs/operations.md) for current access. Assign Adam's event duties to a named operator for each copy. Never put credential values in stack outputs or the template.

| Owner and names | Who changes them |
| --- | --- |
| Event `<service>-app-secrets` as `APP_SECRETS`, currently version 1 in both environments | Adam versions the bundle and updates the reviewed pin. Julian can preserve unrelated fields when read access is needed. Rotate `DATABASE_URL` with the TiDB app login. Changing the event `SESSION_SECRET` signs out that event. |
| Event `<service>-migration-database-url`, currently version 1 | Adam changes the separate schema login and pin. The deploy job passes it as `TIDB_MIGRATION_URL` despite the older `MIGRATION_DATABASE_URL` wording in operations. Keep DDL off the app login. Julian controls the cluster root (`TIDB_USER`, `TIDB_PASSWORD`, endpoint `TIDB_HOST`, `TIDB_PORT`). |
| Event `EVENT_SERVICE_KEY` in the bundle and shared Worker copy `EVENT_SERVICE_KEY_<ID>` (currently `EVENT_SERVICE_KEY_SHOWCASE`) | Adam and Julian coordinate both ends outside event hours, test handoff and login, then retire old versions. Use a fresh key for each event and environment. |
| Shared `CLAIMS_STAND_IN_KEY` and `CLAIMS_STAND_IN_URL` | Adam and Julian rotate the current host and Worker together. Today's Event Service requires this fourth bundle field. Give any isolated test copy its own local key. Remove the mandatory dependency before distributing the template. Never distribute the active shared key. |
| Shared Worker `SESSION_SECRET`, optional `TOKEN_WRITER_KEY_HASH` | Julian rotates production, Adam the separate staging Worker. The writer operator replaces `WRITER_KEY` on the device and supplies its hash. Zi Tao manages `NTAG_PASSWORD` and `NTAG_PACK` with the hardware team. Preserve access to previously written tags. |
| Portal-issued `PORTAL_OIDC_CLIENT_SECRET` and separate `PORTAL_NFC_CLIENT_SECRET` | Portal reissues credentials for `geekykey` and `geekykey-service` respectively. Julian installs the corresponding Worker secrets and verifies each flow before revocation. No event receives either. |
| Event `STATION_KEY`, `WIFI_SSID`, `WIFI_PASSWORD`, `SERVER_URL` | Organizers replace each station key on the board and device. The venue operator rotates Wi-Fi credentials and device operators update setup, including writer Wi-Fi. Point stations at GeekyKey. |

## Release and retirement

The [job and migration inventory](inventory.md) assigns existing jobs. Each event keeps its own tests, image build, digest deploy and serialized migration before traffic moves. Scope concurrency to event and environment. Keep the previous revision compatible with schema changes. Run dependency audit in every extracted repository and keep the shared integration smoke test against a disposable event. GitHub issues `GITHUB_TOKEN` per job and short-lived OIDC credentials for deploys. Workers Builds deploys each production Worker separately. Staging GeekyKey currently deploys manually. The #391 backport prototype would belong to each event. Its App owner rotates `BACKPORT_PRIVATE_KEY` in the protected environment and maintains `BACKPORT_CLIENT_ID` as a variable. It is outside active CI.

Keep historical SQL intact. Before extraction choose a clean event baseline or keep unused stand-in tables isolated. Never seed another event with owners or writer data. For new events set `token_kinds` to `off` or `event` in the registry. Each event owns its optional catalogue (ADR 0011). Regenerate its references when rotating the event key. Keep the shared kind store only for legacy consumers. Plan the claims transition under BAC-219. Verify current owners, kind lookups and writer uploads on the replacement independently. Keep Firebase-era claims out of Portal imports.

Before retirement stop new sign-ins and station traffic for that event, drain retries, export its backup and confirm retention. The shared owner removes just its registry entry and required key in a separate release, then revokes the key. Verify the surviving event and shared lookups. Block removal while any shared URL, registration or data still depends on the event. Review the event-only removal diff, revoke deploy trust and retire only its resources. Require separate approval to release database protection. Keep the cluster, parent zone, project and other stacks intact.

## Reproduce the evidence

Run with Python 3 and PyYAML at the repository root.

```sh
python3 .scratch/repo-split/check-boundaries.py | diff -u .scratch/repo-split/evidence.txt -
```

At GeekyKey `793d4d9` the [offline check](check-boundaries.py) reads both Worker environments, the workflow job IDs, SQL files and journal. The [recorded diff](evidence.txt) adds 14 beta identities and removes 14 alpha identities in separate comparisons. No surviving property changes, including alpha staging. The fixtures group grants with their principals and model a separate shared store. Negative cases cover active registration, either shared lookup, duplicate physical identities and edits to surviving stacks.

This compares proposed names and properties in memory. It cannot verify cloud IAM, state imports, drift, provider replacements, data migration or live routing. No GeekyKey Pulumi program exists here. Repeat both comparisons with provider previews once the stacks exist. Confirm state storage, retention, DNS authority and who can approve each event's production releases before adoption.
