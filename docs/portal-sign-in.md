# Set up Portal sign-in

Keep this change off the production deploy branch until the Portal client is ready and the staging
checks pass. The current showcase revision keeps its Firebase access. Keep the `geekykey-b035a`
Google Cloud project for Cloud Run.

## Register GeekyKey with the Portal

Julian can connect Adam with the Portal team. The team supplies one confidential Web client
per GeekyKey environment, its registration details and the secret via the approved secret channel. Register
`https://<geekykey-screen-host>/auth/callback` exactly. The browser reaches this callback through
the GeekyKey screens' existing `/auth/*` proxy. Use a separate registration for production and
staging.

- The Portal's OpenIddict server enables authorization code flow and publishes OIDC discovery.
  Its routes include `/connect/authorize`, `/connect/token` and `/connect/userinfo`. The
  application mapper registers Web clients as confidential and allows the code response and
  `profile` scope. The OIDC Web Playground uses Firebase as its client adapter and checks the
  Web client, redirect URI and secret when login fails. GeekyKey is a direct confidential client
  and uses authorization code, PKCE S256, `client_secret_post` and `openid profile`.
  [Server configuration](https://github.com/GeeksHacking/portal/blob/21726dca910010b659a0f2443d45b9baf0e53b82/GeeksHackingPortal.Api/Program.cs#L216-L255) · [Client registration](https://github.com/GeeksHacking/portal/blob/21726dca910010b659a0f2443d45b9baf0e53b82/GeeksHackingPortal.Api/Endpoints/Admin/OAuthApplications/Shared/OAuthApplicationMapper.cs#L14-L72) · [Playground](https://github.com/GeeksHacking/portal/blob/21726dca910010b659a0f2443d45b9baf0e53b82/GeeksHackingPortal.OidcWebPlayground/app/app.vue#L26-L95)
- The authorization endpoint sets `sub` from `User.Id.ToString()`. GeekyKey uses the canonical
  lower-case UUID as `user_id` in its session and the Event login link. The claims backend must
  return that same UUID when resolving the owner of a station tap. The `profile` scope can give
  `name`, `given_name` and `family_name` in the ID token. GeekyKey reads only `name` for display.
  Organizer and map access come from Event Service settings.
  [Claims and token destinations](https://github.com/GeeksHacking/portal/blob/21726dca910010b659a0f2443d45b9baf0e53b82/GeeksHackingPortal.Api/Program.cs#L541-L602) · [Profile claims](https://github.com/GeeksHacking/portal/blob/21726dca910010b659a0f2443d45b9baf0e53b82/GeeksHackingPortal.Api/Program.cs#L792-L802)
- Confirm the exact discovery issuer and signing keys for each environment. The Portal
  infrastructure names `portal-api.geekshacking.com` and `hackomania-api.geekshacking.com`. Use
  the issuer the team confirms, including any path or trailing slash that discovery advertises.
  Confirm code flow with S256, `client_secret_post`, `openid profile` and query callbacks for
  this registration. Ask the team to confirm that the ID token `sub` and the owner ID planned
  for Portal #184 are the same UUID and whether the registration always supplies `name`.
  [Portal hostnames](https://github.com/GeeksHacking/portal/blob/21726dca910010b659a0f2443d45b9baf0e53b82/GeeksHackingPortal.Infra/Stacks/DefaultStack.cs#L610-L653) · [Portal #184](https://github.com/GeeksHacking/portal/issues/184)

## Configure GeekyKey and the events

Set these on the GeekyKey Service Worker.

| Setting | Value |
|---|---|
| `PORTAL_OIDC_ISSUER` | Exact Portal discovery issuer |
| `PORTAL_OIDC_CLIENT_ID` | The confidential Web client ID |
| `PORTAL_OIDC_REDIRECT_URI` | The registered GeekyKey screen URL ending in `/auth/callback` |
| `PORTAL_OIDC_CLIENT_SECRET` | The corresponding client secret, as a Worker secret |
| `EVENT_SERVICES` | Include `id`, `name`, backend `url`, screen origin `public_url` and `"portal_sign_in": true` for each participating event |
| `EVENT_SERVICE_KEY_<ID>` | The matching Event Service key, as a Worker secret. Replace `<ID>` with the upper-case event ID |

Each Event Service has its own screen hostname, database and `SESSION_SECRET`. Set `EVENT_ID`
to its registry ID and `GEEKYKEY_PUBLIC_URL` to the GeekyKey screen origin. Keep
`EVENT_SERVICE_KEY` and `SESSION_SECRET` in the Event Service's existing `APP_SECRETS` pattern
on Cloud Run. Set the Event screens' `VITE_GEEKYKEY_PUBLIC_URL` to the same GeekyKey origin for
the My tokens link. Build both frontends with `VITE_LIVE_API=1`. On hosted services use HTTPS,
leave `DEV_AUTH_ENABLED` off, and use the Portal UUIDs in the local organizer, map and GeekyKey
admin lists.

### Stage the paired services and screens

- For each Event Service, record `EVENT_ID`, `GEEKYKEY_PUBLIC_URL`, `ORGANIZERS` and
  `MAP_SCREENS` in its durable Cloud Run environment file. In this repo the staging file is
  [`infra/staging/settings.env`](../infra/staging/settings.env). The staging
  `workflow_dispatch` in [`deploy.yml`](../.github/workflows/deploy.yml) replaces Cloud Run
  environment settings from `infra/$TARGET/settings.env`. The staging Secret Manager version
  for `APP_SECRETS` is pinned in [`infra/staging/deploy.env`](../infra/staging/deploy.env).
- Put the staging `PORTAL_OIDC_ISSUER`, `PORTAL_OIDC_CLIENT_ID`, `PORTAL_OIDC_REDIRECT_URI`
  and event registry in `env.staging.vars` of
  [`apps/geekykey-service/wrangler.jsonc`](../apps/geekykey-service/wrangler.jsonc).
  At staging opt-in, declare `PORTAL_OIDC_CLIENT_SECRET` and the shared event key bindings
  in `env.staging.secrets.required`. The Cloudflare maintainer loads the matching values as
  secrets on `geekykey-service-staging`. Adam verifies the Portal UUIDs with staging accounts
  and records the intended Event organizer and map lists and the GeekyKey
  `GEEKYKEY_ADMINS` and `TOKEN_KIND_VIEWERS` lists.
- Give the staging screens their own hostnames. In the staging configuration of
  [`apps/geekykey-web/wrangler.jsonc`](../apps/geekykey-web/wrangler.jsonc), point the
  `GEEKYKEY_SERVICE` service binding at `geekykey-service-staging`. In each staging Event
  screen's [Wrangler configuration](../apps/event-web/wrangler.jsonc), set `EVENT_API_URL` to
  that event's staging Cloud Run service. Use the staging GeekyKey screen for the registered
  callback, Event Service `GEEKYKEY_PUBLIC_URL`, and Event screen build. Registry
  `public_url` entries must point at the paired staging Event screens.
- Both GeekyKey Worker configs use `observability.redact_query_string` with Wrangler
  4.151.1 and retain structured application logs. Both Workers handle the callback.
  Before using a real client, call the staging screen callback with synthetic query values
  and verify the full query is absent from both Workers' stored request URLs and trace data.
  Cloudflare's default query-key rules do not list `code` or `state`. Keep callback values
  and token form bodies out of application logging and shared traces. The GeekyKey screens
  send only the origin as referrer so the token page's UID stays out of referrer headers.
  [Cloudflare fetch request logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#fetch-request-data)
- Keep the Portal registry opt-ins and production deploy gated until the staging run and
  cutover are approved. A merge to `main` can deploy the Cloud Run service and trigger the
  Cloudflare builds for the Workers. Keep this branch in draft until those approvals.

### Run the local fixture

For local development, use a local OIDC issuer and loopback origins. In a local copy of the Worker
configuration, declare the test secrets under `secrets.required` and the other settings under
`vars`. Put test secrets in a gitignored `.dev.vars` or pass a gitignored file with
`wrangler dev --env-file`. Wrangler filters local files by the configured binding names. Keep
real credentials in Worker secrets. [Cloudflare secret configuration](https://developers.cloudflare.com/workers/configuration/secrets/#local-development-with-secrets)

The local service tests use a test issuer with discovery, one-use codes, PKCE and signed ID
tokens. Run `pnpm db:up`, then run the sign-in tests.

```sh
pnpm --filter @geekykey/geekykey-service test src/portal-routes.test.ts
pnpm --filter @geekykey/event-service test src/event/auth-routes.test.ts
pnpm --filter @geekykey/login-link test
```

To exercise the real screens against the same fixture, run
`node apps/geekykey-service/test-support/serve-test-portal.ts`. Its default issuer is
`http://127.0.0.1:9099/` and its registered callback is `http://localhost:5174/auth/callback`.
Use the client ID and test secret exported in
[`portal-provider.ts`](../apps/geekykey-service/test-support/portal-provider.ts). Start two local
Event Services on different ports and databases with different event IDs and shared keys.
Run GeekyKey screens at `localhost:5174` and the two Event screens on distinct loopback screen
hosts, for example `localhost:5173` and `127.0.0.1:5183`. Map each Event screen to its service with
`EVENT_API_URL` and register both screen origins in the local GeekyKey Worker. Cookies are
host-scoped, so ports alone do not isolate the two Event sessions. Use the UUID exported by the
fixture to seed an organizer for one event and an owned token in the local claims stand-in.
For the late-arrival check, enable meetings for the second event, set its connections rule to
groups, and allocate at least two other local participants before opening it from the
`no_group` button. Start with the fixture user outside any group in that event.

## Verify before enabling production

On staging, start a fresh browser on an Event deep link, then open a second configured event
from GeekyKey. Check the deep link and the Event organizer role, the reused GeekyKey session,
separate sessions, and the My tokens link. Open an owned token before any station tap and confirm its kind.
Exercise the meeting's `no_group` button as an ungrouped participant after allocation.
Verify the staging registration against the real Portal.
Use a staging claim with the same UUID to check that a station credits that user's passport
before migrating token ownership or retiring the showcase. Those changes are separate from
this sign-in release.

Before cutover, record the deployed showcase revisions, Worker versions and environment
and secret pins for both services and both screen Workers. If the real cutover fails,
restore that set together so the login routes, proxies and frontends agree. Verify the
showcase sign-in afterward with the original providers and existing data. Keep provider
retirement, user or data deletion, and claims migration outside this rollout.
