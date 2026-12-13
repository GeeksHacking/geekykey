# Set up Portal sign-in

The first live test uses production. The Portal Web client is `geekykey`, the issuer is
`https://hackomania-api.geekshacking.com/` and the callback is
`https://key.geekshacking.com/auth/callback`. The production GeekyKey Service Worker
holds `PORTAL_OIDC_CLIENT_SECRET`. Keep the previous deployment available for rollback.
Cloud Run still uses the `geekykey-b035a` Google Cloud project.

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
  By default, organizer and map access come from Event Service settings.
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

### Optional staging setup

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

### Run the local fixture

For local development, use a local OIDC issuer and loopback origins. Copy `dev.env` to a
gitignored file and fill in the four empty Portal settings with the test values below.
Enable `portal_sign_in` on the local event and run `wrangler dev --env-file` with that file. Wrangler filters local files by the configured binding names. Keep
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

## Verify the production rollout

Before merging, record the current Cloud Run revision, Worker versions, environment settings
and secret versions. Confirm the production Worker has the client secret. The old Firebase
IDs in the access lists grant no roles to Portal accounts. Use verified Portal UUIDs for
organizers, map screens, GeekyKey admins and token kind viewers.

After the approved merge, check that Cloud Run and all three Workers deployed successfully.

- Both GeekyKey Worker configs use `observability.redact_query_string` with Wrangler
  4.151.1 and retain structured application logs. Both Workers handle the callback.
  Before using a real client, call the screen callback with synthetic query values
  and verify the full query is absent from both Workers' stored request URLs and trace data.
  Cloudflare's default query-key rules do not list `code` or `state`. Keep callback values
  and token form bodies out of application logging and shared traces. The GeekyKey screens
  send only the origin as referrer so the token page's UID stays out of referrer headers.
  [Cloudflare fetch request logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#fetch-request-data)
- Open an Event deep link in a fresh browser. Sign in, check the return path and open My tokens.
  Confirm the Event and GeekyKey sessions have the intended permissions. When a second event
  is available, check that it reuses the GeekyKey session and assigns its own roles.
- Claim an unused test token. Check that the station tap credits the same Portal UUID and
  that the passport shows the stamp. Keep the claims stand-in in place for this test.

If sign-in fails, restore the recorded revisions and settings together and verify the
previous sign-in flow. Claims migration and provider retirement are separate changes.

## Opt in one event to Portal roles (draft)

Keep both role settings absent until the event owner approves the switch. Sign-in alone
continues to use the local organizer list. The code and tests use the contract in
[section 7.6](../apps/API-AGREEMENT.md#76-portal-event-permissions-draft-off-by-default).
The live dependencies are still open.

- Confirm [Portal PR 248](https://github.com/GeeksHacking/portal/pull/248) has reached the
  target issuer. The Portal team must allow the GeekyKey Web client to request `roles` and
  include its ID in `OpenIddict:OrganizerRoleClients`. Check that the token response includes
  `expires_in`, and UserInfo returns an explicit JSON null for a non-organizer.
- Confirm the permission table with Qin Guan. Admin manages the event. Volunteer can log
  manual check-ins, read the passport station picker and open the live map. A participant
  plays games and can join a group. A Portal root account still needs event membership.
  Keep dedicated map users in `MAP_SCREENS` and platform admins in `GEEKYKEY_ADMINS`.
- Confirm the event's hackathon UUID with the Portal owner. Each Event Service needs its
  own database, hostname, session secret and Event Service key. Keep clocks synchronized.
  Before the repository split, carry the same login-link schema and role tests into both builds.

### Prepare the services

1. Apply Event migration `0035_portal_permissions` before starting the updated Event binary.
   It adds a nullable JSON column to `users`. Upgrade both services and the Event screens
   with the role settings absent. Older screens cannot read the volunteer role.
2. Bind a private Workers KV namespace named `PORTAL_ROLE_GRANTS` to the GeekyKey Service
   in the target environment only. Restrict access as for secrets. It holds bearer tokens
   under random grant IDs until expiry, capped at 12 hours. KV keeps entries for at least
   60 seconds. GeekyKey checks expiry itself and never sends a token to Event or the screens.
   Keep grant values, authorization headers, links and callback parameters out of logs.
3. In the chosen `EVENT_SERVICES` entry retain `portal_sign_in: true` and add
   `"hackathon_id": "11111111-1111-4111-8111-111111111111"` using the actual UUID.
   Set `PORTAL_HACKATHON_ID` to the same value on that Event Service. Set
   `GEEKYKEY_SERVICE_URL` to the GeekyKey backend origin for authenticated rechecks.
   Keep `GEEKYKEY_PUBLIC_URL` pointing at the screens. Leave dev login off.
   Coordinate both changes. A mismatch blocks new logins. Switch Event first if local
   permissions must stop immediately. Existing legacy cookies then fail verification.

### Verify and roll back

Run the local fixture tests above with the local databases. The Worker tests use an
in-memory grant store and mock Portal. The Event tests use signed links and a fake GeekyKey
recheck endpoint. For a manual local run, add the KV binding to a private local Wrangler
configuration and set the fixture's `roles` map by hackathon UUID. By default it returns
null. Use separate local screen hosts and the same test client as the sign-in fixture.

Start from My tokens with an existing session. Open two events with different memberships.
Each mapped event goes through Portal again to obtain the scope and check its own membership.
Portal can reuse its login. A token launch still requires the same user and expires after
60 seconds. Check that a volunteer can submit a tap and open the map, and receives 403 for
the scan log, key rotation, exports and group changes. Check that a listed local organizer
with null membership sees participant setup and can join a group.

Change the membership while the screens are open. The next request after two minutes checks
again through GeekyKey. Promotion removes the existing group place. Demotion allows a new
join. Event retains the last known staff exclusion while the user is inactive. Event returns 401 when a check fails. A later request with the same cookie can succeed
if the service recovers before expiry. An expired token requires a new sign-in.

The browser callback and the Event Service recheck can reach different Cloudflare data
centres. The [Workers Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)
keeps entries local to one centre. GeekyKey writes each grant once under a random KV key
and asks Portal for the current role on each recheck. [KV propagation](https://developers.cloudflare.com/kv/concepts/how-kv-works/)
can lag. If the grant is missing, GeekyKey returns 503 and Event denies the request.

To roll back, verify the intended local `ORGANIZERS` first. Remove the two UUID settings
together and rotate the Event session secret to prevent earlier local cookies working again.
Keep the additive migration. Group places removed on promotion need a new join or manual
placement. Remove the KV binding only after the last mapped event stops using it.
