# GeekyKey Service

The GeekyKey Service is what stations and tokens talk to. It is a Hono app on a Cloudflare Worker at
`https://key-api.geekshacking.com`, with no database. Every GeeksHacking event shares it, while
each event runs its own Event Service.

It does six jobs:

- checks each station's key, and hands the station's taps and heartbeats to the Event Service that
  registered it
- asks the configured claims service who owns each token, so an Event Service only ever sees users
- logs users in to the GeekyKey screens (`apps/geekykey-web`), makes login links into an
  event's screens, and keeps its own session
- claims and releases tokens, and lets a GeekyKey admin load token kinds
- passes one half of a connection to the events that run connections
- carries station messages from an Event Service down each station's WebSocket

The routes and their shapes are in [the API agreement](../API-AGREEMENT.md): section 6 for
stations, 7 and 8 for the screens, 11 for what it sends an Event Service.

## Layout

`src/worker.ts` reads the settings once and hands each request to `src/app.ts`, which mounts the
routes. Each file in `src/` is one area, with its test beside it:

| File                                                                              | What it does                                                                                           |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `station-routes.ts`, `station-auth.ts`, `station-keys.ts`                         | `POST /api/v1/taps` and `POST /api/v1/stations/heartbeat`, and the key check                           |
| `station-message-routes.ts`, `station-sockets.ts`                                 | `GET /api/v1/stations/socket` and `POST /api/v1/station-messages`, with one Durable Object per station |
| `stations-copy.ts`                                                                | The in-memory copy of each Event Service's registered stations                                         |
| `claims.ts`, `portal-claims.ts`, `claims-deadline.ts`                             | Ownership, token kinds and the shared deadline                                                         |
| `event-service.ts`, `service-request.ts`                                          | Calls to an Event Service                                                                              |
| `auth-routes.ts`, `portal-routes.ts`, `session.ts`                                | Portal sign-in and the `gk_session` cookie                                                             |
| `me-routes.ts`, `token-routes.ts`, `login-link-routes.ts`, `token-kind-routes.ts` | The screens' endpoints                                                                                 |
| `rate-limit.ts`                                                                   | The four rate limits in `wrangler.jsonc`                                                               |
| `config.ts`                                                                       | Every setting, checked at start-up                                                                     |

## Portal ownership (BAC-219)

The Worker uses the claims stand-in by default. Leave `PORTAL_CLAIMS_ENABLED` unset or
false in production until the checks below pass. Portal sign-in alone does not switch ownership.

For staging, deploy the stand-in's authenticated `POST /claims-stand-in/v1/token-kinds/lookup`
first. Keep `CLAIMS_STAND_IN_URL` and `CLAIMS_STAND_IN_KEY` for kinds. Follow
[Portal #249](https://github.com/GeeksHacking/portal/pull/249) to verify the unique UID index
and register the confidential client `geekykey-service`. Store the migrator's
`GEEKYKEY_CLIENT_SECRET` as the Worker's `PORTAL_NFC_CLIENT_SECRET` (32 random bytes as
64 lowercase hex digits). Give it a separate value from the browser client and service keys.
Set `PORTAL_CLAIMS_ENABLED=true` with the existing Portal sign-in settings.
`PORTAL_OIDC_ISSUER` must be the HTTPS origin that serves both `/connect/token` and `/nfc/v1`.

The Worker requests `nfc.ownership` with client credentials and reuses the bearer token until
shortly before expiry. Every ownership read goes to Portal. The Worker asks the stand-in for
kinds only for UIDs that Portal reports as claimed. A failed call returns
`503 claims_unavailable`. The Worker never retries a mutation or consults old owners.
After a timeout, check current ownership before acting again. A conditional release cannot
distinguish a later claim by the same person.

### Before switching production

- Test all four calls with staging Portal accounts, including competing claims and a release
  after reassignment. Confirm unrelated clients get no access. Verify the Portal SDK in CI.
- Freeze writes and inventory both stores. Exclude every Firebase claim (ADR 0004).
  Identify newer claims made through Portal sign-in while the stand-in still held ownership.
  Reconcile these with any existing Portal rows by UID, verified account and claim time.
  Stop on conflicts. Agree on a preservation and rollback procedure before switching writes.
  The claim endpoint assigns a fresh time, so replay can change a user's first token.
  Switching back after new writes also requires reconciliation.
- Resolve kind storage with BAC-221. Loads, writer uploads, totals and tap kinds use the
  existing list. Portal lacks a complete claims feed and a way to lock a claim against kind
  deletion. In Portal mode the admin list and kind removal return `503 claims_unavailable`
  until both operations can meet section 10 of the API agreement.
- Agree on account deletion. Until then, block claims for the account, release its tokens and
  verify an empty list before deletion. Ownership stays uncached. Any future cache needs a
  lifetime and cross-region invalidation for successful and uncertain mutations.
- Resolve [Portal #237](https://github.com/GeeksHacking/portal/issues/237). Load-test cold
  starts and concurrent 500-UID batches in staging. Include station registration, machine
  authentication, owner lookup, kind lookup and event hand-off in the same four seconds.
  Stations time out after five seconds.

## How a tap travels

1. A station sends `POST /api/v1/taps` with its station key: one tap, or up to 500 saved ones.
2. The Worker counts the request against the station's rate limit, then starts one deadline,
   `TAP_DEADLINE_MS` (4 seconds), for every step after this one. Each call gets the time left.
3. It finds the key's hash in its copy of the registered stations, filling the copy first if it is
   empty. The match says which station sent it and which Event Service registered that station.
   An unknown key gets `401`.
4. It asks the configured claims service who owns each token. A token nobody
   owns gets `unknown_token` and goes no further. No proper answer in time fails the request with
   `503 claims_unavailable`.
5. It sends the rest as users to the Event Service's `POST /geekykey/v1/taps`, with that Event
   Service's key. No proper answer in time fails the request with `503 event_service_unavailable`.
6. It answers the station with each tap's status, in the order the station sent them.

The Worker makes no retries. On a `503` the station keeps its taps and sends them again later, so a
slow Event Service costs the station's answer, never the tap.

**The registered stations.** The Worker fills its copy from each Event Service's
`GET /geekykey/v1/stations` on the first station request after it starts, then refreshes it at most
once a minute. A list that fails to load is asked for again at most once a minute too. So a new,
replaced or disabled station key takes up to a minute to take effect.

**The heartbeat.** `POST /api/v1/stations/heartbeat` checks the key the same way and answers
`server_time` at once. The Worker then passes the station's health to the Event Service's
`POST /geekykey/v1/heartbeats`. A failed hand-off writes `heartbeat_handoff_failed` and isn't
retried, since the station sends another a minute later. So a heartbeat sets a station's clock even
while the Event Service is down.

Work that happens after the answer, such as the heartbeat hand-off and refreshing the copy, runs in
the Worker's `waitUntil`, so the station doesn't wait for it.

## Users and the screens

GeekyKey signs Portal users in, then returns them to their local page or to an event's screen
origin from `EVENT_SERVICES`. An event login link is bound to the event and its browser
transaction. See [Portal sign-in setup](../../docs/portal-sign-in.md).

**`GET /api/v1/me`** reads the session, asks the claims service for the user's tokens, and
lists the events configured for Portal sign-in. The claims service has four seconds to answer.

**Token kinds.** A GeekyKey admin loads kinds with `POST /api/v1/admin/token-kinds`, up to 500
tokens at a time, which writes a `token_kinds_loaded` log line. A GeekyKey admin, or an organizer
on `TOKEN_KIND_VIEWERS`, reads the count of each kind with `GET` on the same path. The Worker passes
both to the claims stand-in, so a UID never reaches an Event Service.

**Connections.** When the token page shows someone else's token, it calls
`POST /api/v1/tokens/{uid}/meet`. The Worker looks up the user's first-claimed token, the owner of
the token they tapped, and both kinds. It then sends the half to `POST /geekykey/v1/meetings` on
every Event Service whose `EVENT_SERVICES` entry has `"meetings": true`, all at once, within 4
seconds. Each answers `waiting`, `connected`, `already_connected` or `same_kind`. One that doesn't
answer in time gets `unavailable` and a `meeting_handoff_failed` log line. One that answers `404`,
as an Event Service from before connections does, is left out.

## Station messages

A station opens `GET /api/v1/stations/socket` with its station key and a WebSocket upgrade. The
key check and rate limit are the same as for a heartbeat. A new connection closes the station's
older connection with code `4000`, `replaced`. The station sends text `ping` every 30 seconds and
gets `pong` without waking the object.

An Event Service sends `POST /api/v1/station-messages` with its shared Event Service key and one
of its own station IDs. The body has `lines` and optional `countdown` and `beep`, as the agreement
sets out. The Worker checks the sender's registered stations and sends a JSON `station_message`
frame. It answers `{ delivered: true }` if an open socket took it. Otherwise the message is dropped
and the answer is `{ delivered: false }`, including when the object fails or times out. Nothing is
queued, and there is no rate limit on this trusted Event Service route.

`STATION_SOCKETS` binds the `StationSockets` Durable Object class exported by `src/worker.ts`.
Each station has its own object, named by its Event Service and its ID, so a message never reaches
another event's station with the same ID. It has a best-effort `apac` location hint. The
object uses the Hibernation API. It stores only the hint hunt's pending wake times, from
`POST /api/v1/station-wakes`, and sets an alarm for the earliest. When the alarm fires it calls the
Event Service's `POST /geekykey/v1/wake`, and a failed call is retried by Cloudflare up to six times
(BAC-206). Messages are never stored. Its migration uses `new_sqlite_classes`, which Cloudflare's
free plan requires.

## Settings

`wrangler.jsonc` holds the settings, and Cloudflare holds the secrets. A deploy overwrites anything
changed in the Cloudflare dashboard, so change settings in a pull request.

| Setting                                                                        | What it is                                                                                                                                                                                          |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EVENT_SERVICES`                                                               | The Event Services: each one's ID, name, address, public address for the screens' buttons, and whether it runs connections                                                                          |
| `EVENT_SERVICES[].portal_sign_in`                                              | Set to `true` for events that use [Portal sign-in](../../docs/portal-sign-in.md).                                                                                                                   |
| `PORTAL_OIDC_ISSUER`, `PORTAL_OIDC_CLIENT_ID`, `PORTAL_OIDC_REDIRECT_URI`      | Portal issuer, Web client ID and registered GeekyKey callback URL.                                                                                                                                  |
| `PORTAL_OIDC_CLIENT_SECRET`                                                    | Production Worker secret for the Portal client. [Staging setup](../../docs/portal-sign-in.md#optional-staging-setup) is optional.                                                                   |
| `GEEKYKEY_ADMINS`                                                              | User IDs who can release others' tokens and load token kinds                                                                                                                                        |
| `TOKEN_KIND_VIEWERS`                                                           | User IDs who can read the count of each kind. It is the Worker's own list, because it can't read an Event Service's `ORGANIZERS`                                                                    |
| `CLAIMS_STAND_IN_URL`                                                          | The claims stand-in's address, on the Event Service                                                                                                                                                 |
| `TAP_DEADLINE_MS`, `MAX_TAPS_PER_REQUEST`                                      | 4 seconds for a station's request, and 500 taps in one                                                                                                                                              |
| `MAX_TOKENS_PER_USER`                                                          | How many tokens one user may claim: 3                                                                                                                                                               |
| `STATION_SOCKETS`                                                              | The Durable Object namespace holding each station's WebSocket                                                                                                                                       |
| `STATION_LIMIT`, `USER_LIMIT`, `TOKEN_LIMIT`, `TOKEN_WRITER_LIMIT`             | Rate limits, a minute each: 60 requests per station, 60 per user, and 20 token lookups, claims and meetings per user, and 60 uploads per writer key. A request over a limit gets `429 rate_limited` |
| Secrets: `SESSION_SECRET`, `CLAIMS_STAND_IN_KEY`, `EVENT_SERVICE_KEY_SHOWCASE` | Required. The Worker stops at start-up, naming the setting, if one is missing or malformed                                                                                                          |

Locally, `mise run dev:geekykey-service` runs the package's `dev` command, which passes
`dev.env`, `DEV_AUTH_ENABLED:true` and the dev writer hash to `wrangler dev`. The committed
`dev.env` holds no real secret. It points `EVENT_SERVICES` at the Event Service on `localhost:8001` and the Event screens on
`localhost:5173`, and uses the keys the Event Service's dev sign-in uses. `DEV_AUTH_ENABLED` adds
`POST /auth/dev-login`, which accepts any user ID, and drops `Secure` from the cookie. It never
appears in `wrangler.jsonc`, so it is off in production. A setting in your shell wins over
`dev.env` for one run: `TAP_DEADLINE_MS=1000 mise run dev:geekykey-service`. `wrangler dev` reads no
`.dev.vars`, and takes only the settings `wrangler.jsonc` names.

## Token writer uploads

The writer sends `POST /api/v1/token-writer/tokens` with its own bearer key (agreement 10.4).
It can only add to the token kinds list. A later write replaces an earlier one even if the
earlier upload arrives last. Admin paste loads still work and keep the writer's write time.

`TOKEN_WRITER_KEY_HASH` is an optional Worker secret, the key's SHA-256 as 64 lower-case hex
characters. An unset or malformed hash disables writer uploads with `401 unauthenticated`;
it never stops the Worker starting. It is deliberately absent from `secrets.required`.
Make a key and its hash locally:

```bash
KEY="gk_wri_$(openssl rand -hex 32)"
printf %s "$KEY" | shasum -a 256
```

Only the hash goes to the Worker as `TOKEN_WRITER_KEY_HASH`. The key goes in the writer's
`secrets.h`. Neither belongs in the repo. Set the optional secret on staging separately too.

Local `pnpm dev` accepts `gk_wri_` followed by 64 zeroes:
`gk_wri_0000000000000000000000000000000000000000000000000000000000000000`.
This public dev key must never be used in production.
The dev command passes its hash with `--var`, because Wrangler ignores optional names in
`dev.env`. Set `TOKEN_WRITER_KEY_HASH` in your shell to override that dev hash.

Deploying either service first keeps paste loads working: an old stand-in strips the unknown
`written_at` field and omits `outdated`, which the new client reads as 0. An old client ignores
the new stand-in's extra count. Writer ordering takes effect only after the stand-in is updated.

## Commands

From any folder:

```bash
mise run dev:geekykey-service      # wrangler dev on 8000, with dev sign-in on
mise run test:geekykey-service     # Vitest inside workerd. No database needed
mise run format:geekykey-service   # format in place (oxfmt)
```

From `apps/geekykey-service`:

```bash
mise exec -- pnpm lint            # oxlint
mise exec -- pnpm format:check    # list unformatted files without changing them
mise exec -- pnpm typecheck       # writes types from wrangler.jsonc, then tsc
mise exec -- pnpm check:build     # wrangler deploy --dry-run
```

CI's GeekyKey Service job runs those four and the tests. Cloudflare's Workers Builds deploys the
Worker from `main` ([docs/operations.md](../../docs/operations.md)).

## Staging

The `staging` environment in `wrangler.jsonc` deploys `geekykey-service-staging` by hand to its
`workers.dev` address, with no custom domain. It repeats the bindings and vars Wrangler does not
inherit, and points both the Event Service and the claims stand-in at staging's Cloud Run address
from [infra/README.md](../../infra/README.md). Its socket objects are separate from production's.
There is no staging screens address, so its Event Service entry leaves `public_url` out.

It needs `SESSION_SECRET`, `CLAIMS_STAND_IN_KEY` and `EVENT_SERVICE_KEY_SHOWCASE`, as production
does, and a deploy fails without them. On the first deploy, pass them in a JSON file with
`--secrets-file`, kept outside the repo; later ones keep them. The two shared keys must match the
Event Service it points at. It lives on Adam's own Cloudflare account for now
([docs/operations.md](../../docs/operations.md)).

From `apps/geekykey-service`, check the build and deploy staging first:

```bash
mise exec -- pnpm exec wrangler deploy --dry-run --env staging
mise exec -- pnpm exec wrangler deploy --env staging
```

Wrangler prints the Worker's `workers.dev` address after the deploy. Set the staging Event
Service's `GEEKYKEY_SERVICE_URL` to that address when testing station messages.
