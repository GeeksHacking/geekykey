# Event Service

The Event Service runs one event's games and keeps the database. It is a Hono server on Node 24,
deployed to Google Cloud Run at `https://event-api.geekshacking.com`, with Drizzle ORM over TiDB.
This copy is the one for the Capstone Showcase.

Two kinds of caller reach it:

- **The Event screens** (`apps/event-web`), through `/api` and `/auth`, as participants and
  organizers.
- **The GeekyKey Service** (`apps/geekykey-service`), with a key, through two sets of routes:
  `/geekykey/v1` for taps, heartbeats, meetings and the registered stations, and `/claims-stand-in/v1`
  for who owns each token.

It has no station endpoints. A tap sent here straight from a station gets `404`. The routes and their
shapes are in [the API agreement](../API-AGREEMENT.md), sections 9 to 11.

Start a fresh laptop at [docs/getting-started.md](../../docs/getting-started.md). How it's
deployed is in [docs/operations.md](../../docs/operations.md), and the Google Cloud setup in
[infra/README.md](../../infra/README.md).

## Layout

```text
apps/event-service/
├── src/
│   ├── server.ts          the entry point: reads the settings, starts the server, stops it cleanly
│   ├── app.ts             mounts the event routes, given the settings and the database
│   ├── base-app.ts        what every response shares: no caching, errors as JSON, /api/health
│   ├── config.ts          every setting, with its default and what it does
│   ├── event/             the base every event gets (below)
│   ├── games/             one folder per game
│   ├── showcase/          this event's own settings: which games run, and the questions
│   ├── claims-stand-in/   who owns each token, until the Portal can say
│   ├── db/                the connection pool, the migrator, shared column types
│   └── lib/               small helpers: validation, log lines, token UIDs, the key check
├── drizzle/               SQL migrations, generated from the schema files
├── scripts/               the dev server, the database tasks, the seed, the smoke test
├── test-support/          test setup, and a proxy that breaks database connections on purpose
├── Dockerfile             the image Cloud Run runs
├── dev.env                the settings for local runs, committed, with no real secret
├── .env.example           a template for .env, your own local settings
└── CODING_STANDARDS.md    how the code here is written
```

Each test sits next to the code it tests, as a `.test.ts` file.

## The areas

The server has two areas that share one process, one settings object and one database pool, and
never import each other.

**The Event side** is split in three, so that it can become a template for other events:

- `src/event/` is the base every event gets. It stores each tap, applies the cooldown, and asks
  the games on the tap's station for a status: `accepted` if any game counted it, otherwise
  `cooldown` if one held it back, otherwise `no_game`. It also has logins, login links, `/me`,
  stations and their keys, the station board, groups and allocation, the tap log, stats, the
  export, the map's data and the QR fallback.
- `src/games/` holds one folder per game, each behind the interface in `src/event/games.ts`.
  `passport/` gives stamps and points. `connections/` handles connection requests, the answers
  game's match, and the challenges (dice and the reaction test). The other games live in
  `hint-hunt/`, `open-seat/`, `relay/` and `team-duels/`.
- `src/showcase/` holds this event's settings: which games run on which stations, and the
  questions.

The base imports neither `games/` nor `showcase/`. `src/app.ts` hands it the games the settings
name.

**The starter** (`src/starter.ts`) serves event routes only. Give it its own
`DATABASE_URL`, `SESSION_SECRET` and `EVENT_SERVICE_KEY`. These are the only fields
its `APP_SECRETS` bundle accepts. See [Running a blank event](EVENT-MODULES.md#running-a-blank-event).

**The showcase server** (`src/server.ts`) also mounts `/claims-stand-in/v1`.
The claims stand-in (`src/claims-stand-in/`) stores ownership until the switch to Portal.
The legacy writer stores the UID, kind and latest write time in `token_kinds`. The stand-in
hosts that list even when Portal handles ownership. Only GeekyKey calls the stand-in, with
`CLAIMS_STAND_IN_KEY`. Each event stores the first kind it saw for a user in `user_kinds`.

Neither the Groups screen's participant reset nor `db:clear-test-data` releases tokens or
clears writer records. Release a returned token through GeekyKey before issuing it again.
The old migration plan assumed one event at a time and released claims between trials.
This change applies to event resets only. Dropping the database still destroys the stand-in.

The lint rule in `.oxlintrc.json` stops an import across these lines, and `src/areas.test.ts`
checks the rule.

## The database

One TiDB database holds both areas' tables. Each area keeps its tables in its own `schema.ts`, and
no foreign key crosses between them. Drizzle writes one set of migrations from all of them.

| Area                              | Tables                                                                                                                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/event/schema.ts`             | `users`, `user_kinds`, `stations`, `passport_stations`, `taps`, `used_login_links`, `participant_groups`, `group_members`, `group_allocation`, `event_settings`, `phrase_words` |
| `src/games/connections/schema.ts` | `answers`, `meeting_halves`, `connections`                                                                                                                                      |
| `src/games/hint-hunt/schema.ts`   | `hint_hunt_rounds`, `hint_hunt_players`                                                                                                                                         |
| `src/games/open-seat/schema.ts`   | `open_seat_lock`, `open_seats`                                                                                                                                                  |
| `src/games/relay/schema.ts`       | `relay_lock`, `relay_games`, `relay_transfers`                                                                                                                                  |
| `src/games/team-duels/schema.ts`  | `duel_rounds`, `duel_round_players`, `duels`                                                                                                                                    |
| `src/claims-stand-in/schema.ts`   | `tokens`, `token_kinds`                                                                                                                                                         |

Locally, TiDB runs in Docker from the root `compose.yaml`, at the version GeeksHacking's cluster
runs. It holds `geekykey_dev` for the dev server and the seed, and `geekykey_test` for the tests,
so running the tests never wipes your data.

| Task                  | What it does                                                                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `mise run db:up`      | Start TiDB, then create and migrate both databases. Run it again after quitting Docker Desktop                                            |
| `mise run db:migrate` | Apply new migrations to both databases, after a pull                                                                                      |
| `mise run db:down`    | Stop TiDB and keep its data                                                                                                               |
| `mise run db:reset`   | Throw away all data and start with empty, migrated databases. Seed again after                                                            |
| `mise run seed`       | Add a station and the two dev users to `geekykey_dev`. `-- --station "Name"` names it, `--outside-passport` leaves it out of the passport |

### Changing a table

1. Edit the area's `schema.ts`.
2. From `apps/event-service`, run `mise exec -- pnpm db:generate`, which writes a migration into
   `drizzle/`. Commit it.
3. Run `mise run db:migrate` to apply it locally.

Every migration must work with the version still running, because production migrates before the
new version starts. Add first, switch the code, drop later: to rename a column, add the new one,
move the code to it, and drop the old one in a later deploy.

CI runs `check:migrations`, which fails when a schema change has no migration. When it fails, run
it locally. It usually writes the missing migration: look it over and commit it. If it writes
nothing, you probably renamed something, so run `db:generate` and answer its question about the
rename.

## Portal sign-in

Set `EVENT_ID` and `GEEKYKEY_PUBLIC_URL` to enable browser sign-in through GeekyKey. The Event
Service keeps its own sessions and organizer list. See [Portal sign-in setup](../../docs/portal-sign-in.md).

## Settings

Every setting is an environment variable, read once at start-up. `src/config.ts` explains each one
and gives its default. Locally, `mise run dev:event-service` reads them from three places, each
winning over the one before:

1. `dev.env`, committed. It turns dev sign-in on and points at `geekykey_dev`. Change it only for
   something everyone should get, and never put a secret in it.
2. `.env`, your own, which git ignores. Copy `.env.example` to start it.
3. Your shell, for one run: `TAP_COOLDOWN_SECONDS=0 mise run dev:event-service`.

In production, `infra/production/settings.env` sets the settings and Secret Manager holds the
secrets ([docs/operations.md](../../docs/operations.md#secrets)).

| Setting                                                      | What it is                                                                                                                                                                                                           |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                               | The database's `mysql://` address. Required. It connects over TLS, checking the certificate and name, unless the host is on your laptop                                                                              |
| `SESSION_SECRET`, `CLAIMS_STAND_IN_KEY`, `EVENT_SERVICE_KEY` | Only the showcase needs `CLAIMS_STAND_IN_KEY`. Both servers require the session secret and event key. Keys use 64 lowercase hex characters. Dev sign-in supplies local defaults.                                     |
| `EVENT_ID`, `GEEKYKEY_PUBLIC_URL`                            | Set both for [Portal sign-in](#portal-sign-in). Use the registered event ID and the GeekyKey screens origin.                                                                                                         |
| `GEEKYKEY_SERVICE_URL`                                       | The GeekyKey Service's address for station messages. Optional: unset or empty turns messages off. Use `https://`, or `http://` to this machine. Trailing slashes are removed. Local runs use `http://localhost:8000` |
| `DEV_AUTH_ENABLED`                                           | `true` adds `POST /auth/dev-login`, which signs in a seeded user without a real login. Never on in production                                                                                                        |
| `ORGANIZERS`                                                 | User IDs who are organizers, separated by commas. Everyone else is a participant. With dev sign-in on, unset means `dev-organizer-1`                                                                                 |
| `MAP_SCREENS`                                                | User IDs that may read the map and nothing else an organizer can, for the screen at the booth                                                                                                                        |
| `TAP_COOLDOWN_SECONDS`                                       | `300`. Set it to `0` so repeat taps count while you test                                                                                                                                                             |
| `PORT`                                                       | `8001` in `dev.env`, since the GeekyKey Service holds 8000. The Event screens' dev server and the GeekyKey Service's `dev.env` expect 8001                                                                           |

The server reads `ORGANIZERS` and `MAP_SCREENS` at start-up, so a change takes a restart, or a
deploy in production. Locally the server listens on your whole network, not only `localhost`, so
anyone on the same Wi-Fi can reach it, dev sign-in included. Stations don't call it: point a
station at the GeekyKey Service on port 8000.

## Station messages

A station message changes a station's screen without a tap: one or two lines, an optional
countdown and an optional attention beep. The sender in `src/event/station-messages.ts` asks
the GeekyKey Service to pass it down the station's open socket, with the Event Service key.
A message for a station with no socket is dropped. Games must work when messages are dropped,
fail or are off.

`createApp` builds one sender. Its optional `games` factory receives it as `stationMessages`,
so a game can take it when constructed. Relay, Open Seat and Hint Hunt send messages.
`send(stationId, message)` resolves to `"delivered"`, `"dropped"`, `"failed"` or `"off"` and never
throws. A request times out after two seconds and never follows a redirect. The caller decides
whether to await it.

## How it behaves in production

**Logs.** Every line is one JSON object whose `message` is a fixed name, such as `server_started`
or `internal_error`, from the list in `src/lib/log.ts`. Cloud Logging shows that name as the
headline and takes its `severity`. A line never holds a key, a cookie or a name. An
`internal_error` keeps the error's class, code and where it was thrown, but not its message, which
can hold a query's values. An uncaught error, such as a missing setting at start-up, stops the
server with one `fatal_error` line instead of Node's own report, which would print a
`DATABASE_URL` with its password.

**The pool.** One pool of up to 10 connections, shared by every request (`src/db/pool.ts`). Cloud
Run pauses the server between requests, so a connection can die unnoticed. The pool closes
connections unused for a minute, and pings one before reusing it after more than a second. A dead
one is replaced before the query is sent, so no query is ever sent twice.

**The image.** `pnpm build` uses Rolldown to bundle `src/server.ts` and everything it imports into
one file, `dist/server.cjs`, and the `Dockerfile` runs it on Node 24. To build and start it
yourself, with Docker running, from `apps/event-service`:

```bash
mise exec -- pnpm build:image
docker run --rm --publish 8001:8000 \
  --env DATABASE_URL=mysql://geekykey:geekykey@127.0.0.1:4000/geekykey_dev \
  --env SESSION_SECRET=any-16-characters-or-more \
  --env CLAIMS_STAND_IN_KEY=$(openssl rand -hex 32) \
  --env EVENT_SERVICE_KEY=$(openssl rand -hex 32) \
  geekykey-event-service
```

Then http://localhost:8001/api/health answers. Inside the container `127.0.0.1` is the container
itself, so routes that need the database fail.

## Commands

From any folder:

```bash
mise run dev:event-service      # the server on 8001, reloading on save, with dev sign-in on
mise run test:event-service     # every test, once, against geekykey_test. Needs db:up
mise run test:smoke             # both services on 8100 and 8101, then a tap and a heartbeat through them
mise run format:event-service   # format in place (oxfmt)
```

Test runs take turns across checkouts, since they share `geekykey_test`. Failed tests are listed in
`test-results/failures.log`.

From `apps/event-service`:

```bash
mise exec -- pnpm lint               # oxlint
mise exec -- pnpm format:check       # list unformatted files without changing them
mise exec -- pnpm typecheck          # tsc
mise exec -- pnpm db:generate        # write a migration after a schema change
mise exec -- pnpm check:migrations   # fail if a schema change has no migration
mise exec -- pnpm build              # bundle into dist/server.cjs
mise exec -- pnpm build:image        # the image Cloud Run runs
mise exec -- pnpm db:token-kinds     # load a token writer's log into geekykey_dev
```

Three scripts run against GeeksHacking's cluster with a login kept outside the repo: `db:logins`
(makes the database logins), `db:test-station` (a station and a test participant), and
`db:migrate --production`. `db:clear-test-data` empties an event's data before a session
([docs/operations.md](../../docs/operations.md#clearing-an-events-data)). `db:backup` copies the
database to a file on Adam's laptop, and `db:restore` puts chosen tables back from a copy, so each
table holds exactly the copy's rows and the others stay as they are
([docs/operations.md](../../docs/operations.md#copies-and-restores)). The comment at the top
of each script in `scripts/` says what it does and which options it takes.

CI's Event Service job (`.github/workflows/event-service.yml`) runs the lint, format, type and
test checks here and in `packages/handoff` and `packages/login-link`, builds and starts the image, and runs
`check:migrations`. The deploy workflow runs the same job first.

## Two-event isolation check (BAC-221)

From the repository root, run `pnpm --filter @geekykey/event-service test:isolation` with
Docker running. The test starts a disposable TiDB on a random loopback port and migrates
two fresh databases. It starts GeekyKey and two Event Services in separate Node processes,
follows redirects with cookies over loopback HTTP and uses a local Portal fixture.
The [split CI check](../../.scratch/repo-split/trial/integration.md) runs these same cases
with a separate install for each repository. Event A hosts the shared stand-in so the test
catches a reset that deletes global records.

On 23 December 2026, one sign-in opened both events. The owner could organise B and
received 403 when trying to reset A. A platform admin could read and load token records.
A viewer could read totals only. A's organiser had neither platform permission.

Both stations accepted the same token and tap ID. A mapped the token to R. B stored
no kind. Neither used the legacy writer's E. A's organiser reset three participants.
A lost its taps and participant kinds and rejected the owner's old session. GeekyKey still
returned the same claim and claim time. The writer upload, its timestamp and a second kind
loaded from a sample serial log survived. B kept its users, taps and signed-in profile.
The separate event clear tests also checked the complete claim and kind rows.

### Before the split

- Repeat with Portal ownership after Portal #184 and with hackathon roles after BAC-217.
  The local run used separate organiser lists. Verify the admin and viewer subjects separately
  under BAC-228 before changing either list.
- Keep explicit event selection until BAC-23 settles navigation for simultaneous events.
  Check that no legacy event or writer needs the old catalogue before retiring its host.
  See [Event modules](EVENT-MODULES.md) for event-specific kinds.
- HAR-31 needs Zi Tao's board. Check the startup message for enabled uploads, interrupt WiFi
  during five writes, restore it and compare all five kinds with the serial log. Record the
  result and test a paste from the board. The firmware prints each line before queueing the
  upload. The local writer and parser tests passed. The board's settings and five-token
  result remain unknown.
