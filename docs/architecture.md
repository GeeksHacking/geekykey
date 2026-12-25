# Architecture and multi-event guide

This guide records how GeekyKey works on `main` after [PR #402](https://github.com/GeeksHacking/geekykey/pull/402), what still runs the original Capstone Showcase setup, and what waits on review or approval. It covers both human maintainers and coding agents.

For the local quick start, see [getting started](getting-started.md). For deploying and operating the showcase, see [operations](operations.md) and [infra/README.md](../infra/README.md). For the November 2026 project handover, see [handover](handover.md).

## Current vs planned

| Area | Current on `main` or deployed | Planned or pending approval |
| --- | --- | --- |
| Sign-in | Portal OIDC sign-in through GeekyKey is implemented on `main` and configured for production ([ADR 0010](adr/0010-geekykey-signs-portal-users-in-to-events.md), [portal-sign-in.md](portal-sign-in.md)). The deployed showcase rollback revision keeps its original Firebase sign-in ([ADR 0004](adr/0004-the-showcase-logs-in-through-firebase.md)). | Retire the Firebase rollback revision and reverse login-link flow ([ADR 0007](adr/0007-an-event-service-logs-a-user-in-on-the-geekykey-screens.md)) only after Portal cutover and approval. |
| Token ownership | Both shared Workers still default to the claims stand-in on the showcase Event Service. Optional Portal ownership ([BAC-219](https://linear.app/geekykey/issue/BAC-219)) is merged behind `PORTAL_CLAIMS_ENABLED`, which stays off by default. | Enable `PORTAL_CLAIMS_ENABLED` only after staging tests, Portal #249 and #237 checks, write freeze and reconciliation, and legacy token-kind migration. |
| Organiser and admin roles | Event Services read static Portal UUID lists from `ORGANIZERS` and `MAP_SCREENS`. GeekyKey reads `GEEKYKEY_ADMINS` and `TOKEN_KIND_VIEWERS`. | Portal event permissions are drafted in open [PR #387](https://github.com/GeeksHacking/geekykey/pull/387) (BAC-217). Admin and viewer UUIDs need verification under BAC-228. |
| Event codebase | This monorepo holds the showcase (`src/server.ts`), modular event code (`configureEvent`), optional modules (BAC-223), event-local token kinds (ADR 0011), and a local starter exporter (PR #402). | Publish the starter to the existing `GeeksHacking/event-template` repository after the export review (BAC-225). |
| Database schema | Production and staging run historical `drizzle/` migrations `0000` to `0035`, which include `tokens` and `token_kinds`. Fresh exported events get `drizzle-starter/0000_event_baseline.sql` as their own `drizzle/` journal (24 event tables, no shared tables). | Adopt the single-baseline journal in the extracted template repository once BAC-225 clears publication. Keep historical migrations intact for the showcase. |
| Shared packages | `@geekshacking/handoff` `0.1.1` and `@geekshacking/login-link` `0.1.0` are `"private": true`. The monorepo uses `workspace:*`. Local exports copy versioned `.tgz` tarballs into `vendor/`. | Confirm the release owner before publishing packages. |
| Template backports | Manual PR workflow: isolate reusable fixes, copy them by hand, and track upgrade PRs per event. | A prototype GitHub Actions workflow lives on open [PR #391](https://github.com/GeeksHacking/geekykey/pull/391) (`docs/bac-220-template-notes`), outside `.github/workflows/`. |
| Infrastructure | Showcase production and staging run from the manual runbook ([infra/README.md](../infra/README.md)) and `.github/workflows/deploy.yml`. Production Workers deploy through Workers Builds; `geekykey-service-staging` deploys by hand on Adam's Cloudflare account. | `infra/event/` holds an unapplied Pulumi program (BAC-224, [PR #400](https://github.com/GeeksHacking/geekykey/pull/400)) tested with mocks only. Live state backend, `event-releases` WIF pool, and provider trials remain pending. |
| Token writer uploads | Production keeps `TOKEN_WRITER_KEY_HASH` unset, so uploads return `401`. Admins paste the writer log on the Token kinds screen. | Finish HAR-31 board verification on Zi Tao's hardware and set `TOKEN_WRITER_KEY_HASH` on the Worker. |
| Simultaneous events | Events use explicit event selection in GeekyKey. Two-event isolation tests pass locally and in CI (`split-integration`). | Settle navigation when a participant attends overlapping events (BAC-23). |

## Source of truth

Documents rank in this order (higher wins when two disagree):

1. [apps/API-AGREEMENT.md](../apps/API-AGREEMENT.md). On `main`, this is version `0.15 (draft)` (23 December 2026), including the modular-events and event-local `token_kinds` draft amendment. Open [PR #387](https://github.com/GeeksHacking/geekykey/pull/387) carries its own draft amendment for Portal organiser roles (BAC-217); read it with `git show origin/t3/portal-organiser-permissions:apps/API-AGREEMENT.md` when reviewing that PR.
2. [.scratch/db-hosting/spec.md](../.scratch/db-hosting/spec.md). Decides what gets built and removed, while deferring wire shapes and wording to the API agreement.
3. [CONTEXT.md](../CONTEXT.md) and [docs/adr/](adr/). Key superseding decisions:
   - [ADR 0004](adr/0004-the-showcase-logs-in-through-firebase.md) narrowed [ADR 0002](adr/0002-each-service-logs-in-through-the-portal.md) for the showcase (Firebase login).
   - [ADR 0010](adr/0010-geekykey-signs-portal-users-in-to-events.md) supersedes ADR 0002 for GeeksHacking-run events: GeekyKey is the Portal's only human OIDC client and issues short-lived login links to events.
   - [ADR 0011](adr/0011-event-token-kinds.md) supersedes [ADR 0006](adr/0006-a-token-carries-its-kind.md) for modular events: each event owns its optional token-kind catalogue using opaque HMAC references instead of raw UIDs.
   - [ADR 0003](adr/0003-event-service-on-cloud-run-geekykey-service-without-a-database.md) and [ADR 0009](adr/0009-the-geekykey-service-carries-station-messages-in-a-durable-object.md) explain the Cloud Run plus stateless Worker split and station message Durable Objects.
4. Linear tickets (`geekykey` workspace) and the showcase and testing plan document.
5. Code and tests.

If a lower source contradicts a higher one, raise a Linear issue for Adam rather than resolving the conflict silently in code.

## Sign-in, token ownership, and pending organiser work

### Current sign-in vs legacy showcase sign-in

GeeksHacking-run events use Portal OIDC sign-in through GeekyKey ([ADR 0010](adr/0010-geekykey-signs-portal-users-in-to-events.md)). GeekyKey holds the confidential Web client (`geekykey`), completes authorization code + PKCE S256 against the Portal, stores its `gk_session` cookie, and issues a one-use login link bound to the target event and browser transaction. Each Event Service redeems that link once and sets its own `event_session` cookie. Both services key users by the canonical lower-case Portal UUID.

The deployed showcase rollback revision keeps Firebase sign-in ([ADR 0004](adr/0004-the-showcase-logs-in-through-firebase.md)) and reverse login links ([ADR 0007](adr/0007-an-event-service-logs-a-user-in-on-the-geekykey-screens.md)). Old Firebase user IDs grant no roles to Portal accounts. Setup steps and local OIDC fixture instructions live in [portal-sign-in.md](portal-sign-in.md).

### Optional Portal token ownership (BAC-219)

Portal sign-in does not switch token ownership. The GeekyKey Worker keeps calling the claims stand-in unless `PORTAL_CLAIMS_ENABLED=true` is set alongside `PORTAL_NFC_CLIENT_SECRET` and `PORTAL_OIDC_ISSUER`. See [apps/geekykey-service/README.md](../apps/geekykey-service/README.md#portal-ownership-bac-219) for the full configuration.

Even when Portal ownership is enabled, the Worker still calls the showcase stand-in's `POST /claims-stand-in/v1/token-kinds/lookup` for legacy token kinds on UIDs Portal reports as claimed. In Portal mode, the admin kind list and kind removal endpoints return `503 claims_unavailable` because Portal lacks a complete claims feed and kind-deletion lock. Before turning `PORTAL_CLAIMS_ENABLED` on in production:

- verify all four ownership calls, competing claims, and release after reassignment in staging, and confirm Portal #249's unique UID index and client registration;
- resolve Portal #237 and load-test cold starts and 500-UID batches inside the 4-second tap deadline (stations time out after 5 seconds);
- freeze writes, inventory both stores, exclude every Firebase-era claim (ADR 0004), and reconcile newer Portal claims by UID, account, and claim time;
- resolve legacy kind storage and agree on an account-deletion rule (block claims, release tokens, verify empty list before deleting).

### Pending organiser work

On `main`, event access comes from static comma-separated Portal UUID lists in environment config:

- `ORGANIZERS` and `MAP_SCREENS` on each Event Service (`infra/production/settings.env` and `infra/staging/settings.env` for the showcase);
- `GEEKYKEY_ADMINS` and `TOKEN_KIND_VIEWERS` on the GeekyKey Worker (`apps/geekykey-service/wrangler.jsonc`).

Changing any list requires a redeploy or restart. [GeekyKey PR #387](https://github.com/GeeksHacking/geekykey/pull/387) (BAC-217) proposes a two-minute permission recheck backed by private Worker KV. The two open PRs currently disagree on the UserInfo response.

- GeekyKey #387 sends `hackathon_id` and expects one `organizer_role`.
- [Portal PR #248](https://github.com/GeeksHacking/portal/pull/248) returns an `organizer_roles` array for approved clients requesting the roles scope. Each membership has an `event_id` and an Admin or Volunteer role. An empty array means the user has no explicit memberships.

Before rollout, align the draft agreement and GeekyKey client with the approved Portal response. Select only the configured Portal event UUID and test that a role in another event grants no access. Confirm the permission table with Qin Guan, configure the Portal client allowlist and private KV binding, and verify the integration against the deployed Portal. Verify platform `GEEKYKEY_ADMINS` and `TOKEN_KIND_VIEWERS` UUIDs separately under BAC-228 before changing either list.

## Legacy showcase vs standalone event export

| Aspect | Legacy showcase (in this repo) | Standalone event export (`event-template/`) |
| --- | --- | --- |
| Server entry point | `apps/event-service/src/server.ts` mounts showcase games, questions, and `/claims-stand-in/v1`. | `apps/event-service/src/starter.ts` calls `configureEvent()` (Passport only by default) with no claims routes. |
| App secrets (`APP_SECRETS`) | `DATABASE_URL`, `SESSION_SECRET`, `EVENT_SERVICE_KEY`, and `CLAIMS_STAND_IN_KEY`. | `DATABASE_URL`, `SESSION_SECRET`, and `EVENT_SERVICE_KEY` only. Passing `CLAIMS_STAND_IN_KEY` fails start-up. |
| Migrations | `apps/event-service/drizzle/` (`0000` to `0035`, including `tokens` and `token_kinds`). | `apps/event-service/drizzle-starter/0000_event_baseline.sql` exported as `drizzle/` (24 event tables, no `tokens` or `token_kinds`). |
| Event data and branding | `src/showcase/` games and questions, `apps/event-web/src/showcase/profile.ts`, floor plan, exhibit route, demo fixtures, and dev seeds. | Blank venue plan and generic card text in `apps/event-web/src/starter/profile.ts`, placeholder avatar shapes, live HTTP client only. |
| Optional modules | All showcase games wired explicitly in `src/server.ts`. | Developer picks `available` modules in `configureEvent`; organiser enables them in Stations (see [EVENT-MODULES.md](../apps/event-service/EVENT-MODULES.md)). |
| Token kinds | Shared `token_kinds` table in the claims stand-in, populated by writer uploads or admin paste (ADR 0006). | `token_kinds: "off"` (plain tokens) or `token_kinds: "event"` (per-event catalogue keyed by HMAC reference, ADR 0011). |
| Shared packages | `workspace:*` inside this monorepo. | Pinned local tarballs under `vendor/` (`geekshacking-handoff-0.1.1.tgz`, `geekshacking-login-link-0.1.0.tgz`). |
| Build and deploy files | Root `apps/event-service/Dockerfile`, `infra/production/`, `infra/staging/`, `.github/workflows/deploy.yml`. | `deploy/build-image.sh`, `deploy/Dockerfile`, `deploy/web.mjs`, and `deploy/check.sh` from `.scratch/repo-split/deploy/`. |

Key isolation rules:

- **Keep the showcase service running.** Both Worker environments point `CLAIMS_STAND_IN_URL` at the showcase Event Service (`event-api.geekshacking.com` and `event-service-staging`). Even with Portal ownership on, legacy token kinds still read from it. Removing the showcase service, its key, or its database breaks shared lookups.
- **Never mix migration journals.** Use `drizzle/` (`drizzle.config.ts`) for existing showcase databases and `drizzle-starter/` (`drizzle.starter.config.ts`, exported as `drizzle/` inside `event-template/`) only for fresh event databases.
- **Resets preserve claims.** Neither the Groups participant reset nor `db:clear-test-data` releases token claims or clears writer records (BAC-221, [PR #394](https://github.com/GeeksHacking/geekykey/pull/394)). Release returned tokens explicitly through GeekyKey.

## Running, testing, and exporting safely

Every command runs from the repo root unless noted. Use `mise run` or `mise exec --` so the pinned Node `24.22.1` and pnpm `12.10.0` from [`.mise.toml`](../.mise.toml) are used (do not use Corepack).

### Everyday local development

```bash
mise install
mise run install
mise run dev:event-web    # http://localhost:5173, mock data, no Docker needed
mise run db:up            # TiDB in Docker with geekykey_dev and geekykey_test
mise run seed             # dev station + dev-user-1 / dev-organizer-1
mise run dev              # GeekyKey (8000), Event (8001), Event Web (5173), GeekyKey Web (5174)
```

For checks before opening a PR:

```bash
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm check:dashes
mise run test:event-web
mise run test:geekykey-web
mise run test:geekykey-service
mise run test:event-service
mise run test:smoke
```

### Shared packages, starter checks, and isolation

```bash
# Pack @geekshacking/handoff and @geekshacking/login-link and test both outside the workspace
mise exec -- pnpm test:packages

# Build the blank Event Service and Event Web starters (from each app folder)
mise exec -- pnpm --filter @geekykey/event-service build:starter
mise exec -- pnpm --filter @geekykey/event-web build:starter

# Verify starter schema against historical migrations (requires local TiDB from db:up)
mise exec -- pnpm --filter @geekykey/event-service check:baseline
mise exec -- pnpm --filter @geekykey/event-service check:starter

# Run the two-event isolation check on disposable TiDB (requires Docker)
mise exec -- pnpm --filter @geekykey/event-service test:isolation
```

### Local standalone export and cross-revision trials

Commit local changes before running `extract.py`, `run.sh`, or `integration.sh`, because they read Git archives. Keep exported trees in temporary directories and do not publish them before BAC-225 closes.

```bash
# Export only the blank event starter into a temp folder and verify it
root=$(mktemp -d)
python3 -B .scratch/repo-split/trial/extract.py "$root" event
bash .scratch/repo-split/trial/check.sh "$root/event-template"

# Full extraction + backport propagation trial + boundary diff
bash .scratch/repo-split/trial/run.sh
python3 .scratch/repo-split/check-boundaries.py | diff -u .scratch/repo-split/evidence.txt -

# Cross-revision integration matrix (also runs in CI as split-integration)
bash .scratch/repo-split/trial/integration.sh geekykey
bash .scratch/repo-split/trial/integration.sh event
bash .scratch/repo-split/trial/integration.sh both
```

Inside an exported `event-template/` checkout, verify the container, Worker proxy, and image build without touching cloud resources (see [.scratch/repo-split/deploy/README.md](../.scratch/repo-split/deploy/README.md)):

```bash
pnpm install --offline --frozen-lockfile
bash deploy/check.sh
bash deploy/build-image.sh event-api:review
node deploy/web.mjs < deploy/handoff.example.json
pnpm --dir apps/event-web exec wrangler deploy --dry-run --config ../../deploy/worker.json
```

### Pulumi offline tests

```bash
cd infra/event
uv sync --locked
uv run --locked --offline python -m unittest -v
uv run --locked --offline python ../../.scratch/repo-split/check-boundaries.py | diff -u ../../.scratch/repo-split/evidence.txt -
```

### What local checks do not cover

- Cloud IAM, live Pulumi state imports, drift, provider diffs, and real DNS or domain mappings.
- Live Cloudflare Worker runtime behavior (rate limit bindings, Durable Objects, real Workers Builds) and cross-domain browser cookie enforcement.
- Real Portal OIDC credentials, Portal #248/#249 endpoints, or Portal #237 cold-start timing under 500-UID batches.
- Physical ESP32 stations and the token writer board (`HAR-31`).

Keep real secrets, TiDB migration logins, and `db:backup` copies out of Git, CI, chats, and Pulumi config. Never run `db:clear-test-data --production`, `db:restore --production`, or `drizzle-starter/` migrations against a shared or live database without following [operations.md](operations.md).

## Package pins and proposed publishing/upgrade policy

Both shared packages stay `"private": true` in this repo while BAC-225 is open:

- `@geekshacking/handoff` `0.1.1` (wire schemas in Zod plus generated `json-schema/` files; packed exports support both ESM `import` and Node 24 `require()` so Drizzle Kit can load the Event schema).
- `@geekshacking/login-link` `0.1.0` (signed event login links, path validation, and event-scoped HMAC token references).

Exact archive and lockfile hashes for the local trial are recorded in [`.scratch/repo-split/trial/pins.sha256`](../.scratch/repo-split/trial/pins.sha256). The cross-revision integration baseline pins the peer consumer to commit `4524ac77f741221ecbbe8471537709594e408137` ([PR #397](https://github.com/GeeksHacking/geekykey/pull/397)).

**Publication scope (BAC-225).** Julian approved Apache 2.0 for the reusable Event code and both shared packages. This does not cover the whole repository or establish rights to third-party assets. Review the export, include the licence and required notices, and confirm release permissions before publishing.

Once publication is approved, the proposed release and upgrade flow is:

1. Change shared package source in GeekyKey, bump only the changed package using semantic versioning (patch for compatible fixes, minor for additive changes, major for breaking changes; independent of the API protocol version), and run `pnpm test:packages`.
2. Publish the package to the approved registry.
3. Update exact version pins and lockfiles separately in the Event template and in each event repository through its own dependency PR (frozen install, typechecks, build, service tests, and compatibility check against the previous peer version).
4. For breaking wire changes, deploy dual-format readers first, switch writers one event at a time while keeping old images, pins, and lockfiles, and roll back writers first if needed. Keep dual-format readers until every writer reverts and retries drain.

See [packages/README.md](../packages/README.md) for the packing command and JSON Schema regeneration.

## Template backport policy

Keep event branding, venue data, questions, and sponsor assets in each event repository. For reusable fixes:

1. Start in the template when possible. If a live event needs an urgent fix, ship it there first in an isolated commit with its regression test.
2. Until automation is approved and live, open a separate PR against the template repository (once published) for each reusable fix. Link the original PR and Linear ticket.
3. Test the fix against a blank event (`check.sh` or template CI) and review every changed line for event-specific content.
4. Tag a template release listing migrations and compatible package versions. Existing event copies only receive fixes through an explicit upgrade PR per event.
5. Fix shared packages at their source in GeekyKey and upgrade their pins separately.

Automated backporting is **only a prototype**. The draft workflow (`backport-template.yml`), local patch tests (`test-backport.py`), and `docs/agents/event-template.md` live on open [PR #391](https://github.com/GeeksHacking/geekykey/pull/391) (`docs/bac-220-template-notes`), outside `.github/workflows/`. Before enabling it, complete BAC-225, adjust paths for the extracted layout, install a dedicated GitHub App on the template repository, protect the `template-backport` environment, configure `BACKPORT_CLIENT_ID` and `BACKPORT_PRIVATE_KEY`, and test it in a disposable repository.

## Pulumi and resource boundaries

Today, showcase production and staging still run from the manual runbook ([infra/README.md](../infra/README.md)) on Google Cloud project `geekykey-b035a` (`asia-southeast1`), with TiDB Cloud on GeeksHacking's cluster and three Workers on GeeksHacking's Cloudflare account.

`infra/event/` ([BAC-224](https://linear.app/geekykey/issue/BAC-224), [PR #400](https://github.com/GeeksHacking/geekykey/pull/400)) proposes one isolated Pulumi stack per new event and environment (`ev-<id>-stg` or `ev-<id>-prod`). Bootstrap needs no migration evidence. A selected release requires [operator verification of a GitHub migration attestation](../infra/event/README.md#verify-a-migration-before-pulumi-runs) from an approved public downstream repository. Rollback, maintenance and retirement of released stacks still need a separate authorization path. No GeekyKey Pulumi stack is applied in the cloud yet. Portal owns its separate Pulumi project (`hackomania-infra`, Google project `hackomania-event-portal`).

Resource ownership boundaries (full inventory in [`.scratch/repo-split/boundaries.md`](../.scratch/repo-split/boundaries.md) and [`inventory.md`](../.scratch/repo-split/inventory.md)):

- **Shared GeekyKey (project and per environment):** Google project `geekykey-b035a`, APIs, existing `github` WIF pool, Cloudflare account, DNS zone, TiDB cluster, `event-service` image repository (while showcase runs), `geekykey-service`, `geekykey-service-staging`, `geekykey-web`, `STATION_SOCKETS`, rate limits (`7101` to `7104`), `GEEKYKEY_ADMINS`, `TOKEN_KIND_VIEWERS`, `EVENT_SERVICES`, and Firebase rollback config.
- **Portal:** OpenIddict server, Web (`geekykey`) and machine (`geekykey-service`) OAuth registrations, issuer, signing keys, user UUIDs, future NFC ownership, and any approved role source.
- **Individual event (per environment):** Cloud Run service, runtime and deployer accounts, dedicated Artifact Registry repository, `APP_SECRETS` and migration secret, TiDB database, app/migration logins, migration journal, backups, web Worker, custom domain/DNS records, and event data.

`infra/event/` enforces a retirement gate before clearing Pulumi protection or revoking release trust: the operator must supply `geekykey-event:retirement` attesting `traffic_drained`, `backup_retained`, `registration_removed`, `worker_key_revoked`, `claims_detached`, `kinds_detached`, and `survivors_verified` are all `true`. Those flags are operator attestations; the Pulumi program cannot inspect the shared Workers.

## Onboarding a new event

Follow these steps to bring up a new event safely:

1. **Reserve names and owners.** Record an immutable event ID (lowercase letter plus up to 11 lowercase letters, digits, or underscores for the Pulumi naming rule), display name, environment, repository owner, release approver, credential contacts, unique HTTPS API and screen hostnames, TiDB database and login names, and Worker key name (`EVENT_SERVICE_KEY_<ID>`). Confirm no collisions with the shared owner.
2. **Confirm publishing rights (BAC-225).** Until BAC-225 closes, do not publish the template repository or shared package tarballs publicly; work from a local export only.
3. **Prepare the event repository.** Start from the exported blank starter (`extract.py` today, or the published template after BAC-225). Keep `vendor/` tarball pins and lockfile committed (or exact registry pins once approved). Update `apps/event-web/src/starter/profile.ts` with card text, branding, and venue plan, and add any optional modules in `apps/event-service/src/starter.ts` via `configureEvent` ([EVENT-MODULES.md](../apps/event-service/EVENT-MODULES.md)).
4. **Choose token-kind mode.** Use `"token_kinds": "off"` with plain tokens (no writer upload or catalogue needed), or `"token_kinds": "event"` with an event-scoped catalogue generated offline via `eventTokenReferences(eventServiceKey, eventId)` from `@geekshacking/login-link` ([ADR 0011](adr/0011-event-token-kinds.md)).
5. **Provision database and logins.** Create an empty TiDB database for this event alone, with a DML-only app login and a DDL/DML migration login. Do not reuse `apps/event-service/scripts/logins.ts` unchanged, because it hardcodes showcase targets (`geekykey` and `geekykey_staging`). Apply the starter's `drizzle/` migration journal before shifting traffic. Never seed showcase claims or writer records.
6. **Provision secrets and deploy Event Service and Event screens.**
   - Populate `APP_SECRETS` JSON with `DATABASE_URL`, `SESSION_SECRET`, and a fresh 64-hex `EVENT_SERVICE_KEY` (no `CLAIMS_STAND_IN_KEY`).
   - Supply `TIDB_MIGRATION_URL` only to the migration job.
   - Set `DEV_AUTH_ENABLED=false`, `EVENT_ID`, `GEEKYKEY_PUBLIC_URL`, `GEEKYKEY_SERVICE_URL`, `ORGANIZERS`, and `MAP_SCREENS` (verified Portal UUIDs).
   - Build the image (`deploy/build-image.sh` on Linux amd64) and generate the Event screens Worker config (`node deploy/web.mjs`) with `VITE_LIVE_API=1` and `VITE_GEEKYKEY_PUBLIC_URL`.
7. **Register with GeekyKey (shared owner review).** Send `proposed_registration` (`id`, `name`, `url`, `public_url`, `portal_sign_in`, `meetings`, `token_kinds`) to the shared GeekyKey owner for a reviewed PR to `apps/geekykey-service/wrangler.jsonc`. Coordinate installing `EVENT_SERVICE_KEY_<ID>` out of band (Julian for production, Adam for staging). Keep `portal_sign_in` false until both sides are verified.
8. **Verify before opening to participants.** Confirm `/api/health`, Portal sign-in redirect and return path, organizer access, My tokens navigation, station registration and heartbeat, tap stamping in the passport, and that no showcase data appears. Record the operator, rollback procedure, and backup retention period.

## External organiser limitations

External teams and event organisers outside GeeksHacking's core infrastructure operators cannot yet operate independently. Today:

- **No public template or package registry (BAC-225).** The repository has no licence yet, and both `@geekshacking/*` packages stay private. External teams cannot pull official releases from a registry or clone an approved public template.
- **No self-service registration or Worker changes.** Only GeeksHacking's Cloudflare owner (Julian) can update production Worker secrets (`EVENT_SERVICE_KEY_<ID>`), Workers Builds, routes, or logs. Adding an event to `EVENT_SERVICES` requires a reviewed PR in this repo.
- **No Portal-managed event roles yet.** Static Portal UUID lists (`ORGANIZERS`, `MAP_SCREENS`) require a deploy or restart to update. Portal event permissions ([PR #387](https://github.com/GeeksHacking/geekykey/pull/387), BAC-217) remain open and unmerged.
- **No delegated platform admin or kind lists.** `GEEKYKEY_ADMINS` and `TOKEN_KIND_VIEWERS` live on the shared Worker and require BAC-228 verification before changes. Legacy token kinds remain tied to the showcase claims stand-in.
- **No live Pulumi automation yet.** `infra/event/` has mock tests only. There is no shared Pulumi state backend, `event-releases` WIF pool, or self-service GCP/TiDB provisioning. The existing `logins.ts` script hardcodes showcase targets, and Julian holds TiDB root access.
- **No automatic template backports.** [PR #391](https://github.com/GeeksHacking/geekykey/pull/391) is an inactive prototype. Fixes move manually between repos.
- **Pending operational items.** Production token writer uploads remain off (`TOKEN_WRITER_KEY_HASH` unset; HAR-31 board check pending), overlapping-event navigation is unresolved (BAC-23), and Firebase sign-ins cannot be reused on new Portal-based events.
