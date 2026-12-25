# Prepare one event release

Run these commands from the extracted event root. Use Node 24, the pinned
pnpm version and Docker with a cached `node:24.23.0-slim` image.

## Local development

Run `pnpm install --frozen-lockfile`, then `pnpm build` before `pnpm typecheck`.
The first build generates the route tree. Run `pnpm test` for the starter tests.

Create an empty TiDB database for this event. Supply its migration login as
a MySQL URL in `TIDB_MIGRATION_URL` and run
`pnpm --dir apps/event-service db:migrate`. Use this journal only for fresh
events and their subsequent upgrades. Never point it at an existing shared
database. Set `DATABASE_URL` to the event's runtime login in your shell or
`apps/event-service/.env`. Start each app with `pnpm --dir apps/event-service dev`
and `pnpm --dir apps/event-web dev` in separate terminals.

## Check a blank event

With the pnpm store populated, run these commands in a disposable copy.

```sh
pnpm install --offline --frozen-lockfile
bash deploy/check.sh
```

On Linux with unprivileged user namespaces, use
`unshare -Urn bash deploy/check.sh` to isolate the build tools from the network.
The test starts a read-only container without network access, checks its
health and two absent shared routes, then removes the container and image tag.
It builds the screens with fictional origins and runs Wrangler in dry-run
mode. It leaves the compiled files in the disposable checkout. It needs
no database, provider login or Pulumi state.

## Build the API image

```sh
bash deploy/build-image.sh event-api:review
```

The script compiles the starter locally. Docker receives only its bundle.
Use a Linux amd64 builder for Cloud Run. The release operator supplies
`handoff.IMAGE` as the destination for the approved image and records its
full commit SHA, registry digest and both secret versions in the stack's
release entry. A local build cannot authorize rollout. The operator must
verify the protected migration workflow's GitHub attestation under the
stack lock before Pulumi can register release resources.
Pulumi owns the service revision, settings and traffic.

Cloud Run supplies `PORT`. The runtime reads `APP_SECRETS` as JSON with
`DATABASE_URL`, `SESSION_SECRET` and `EVENT_SERVICE_KEY`. The migration
job alone receives `TIDB_MIGRATION_URL` from the separate migration secret.
Apply the event's reviewed migration baseline before moving traffic.
Keep credentials out of build inputs and the web handoff.

## Prepare the screens

Use the released stack's private `handoff` object as JSON on standard input.
The bootstrap output lacks the web settings. The example contains the
minimum fields for a local review.

```sh
node deploy/web.mjs < deploy/handoff.example.json
pnpm --dir apps/event-web exec wrangler deploy --dry-run --config ../../deploy/worker.json
```

The generator names the Worker after `SERVICE` with a `-web` suffix and
checks the event ID against the stack name. It uses
`proposed_registration.public_url` for the custom domain and checks
`proposed_registration.url` against `web.EVENT_API_URL`. Only the Worker
receives the API origin. The screens use same-origin requests and build
with `web.VITE_LIVE_API` set to `1` and `web.VITE_GEEKYKEY_PUBLIC_URL`
for links to GeekyKey.

Review the generated `deploy/worker.json` and assets together. The operator
still needs to confirm domain ownership, DNS, the API mapping and the
Worker release. The shared owner reviews registration and coordinates
the matching event key separately. Keep Portal sign-in off until ready.
