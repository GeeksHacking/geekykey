# Event modules (BAC-223)

## Starting an event

The developer chooses which modules the event offers. The organiser chooses which of those to enable and assigns games to stations. Organisers change the selection in Stations under Event modules.

Use `createApp(config, db)` for a blank event. It starts with Passport, no stations on a fresh database and no questions. Leave the database unseeded. The current deployment in `src/server.ts` passes its existing games and questions explicitly.

For an event that offers Groups and Relay, the developer can leave both off.

```ts
import { configureEvent } from "./event-modules.ts";

const event = configureEvent({ available: ["groups", "relay"] });
const app = createApp(config, db, event);
```

Run migration 0035 before starting the service. Each event has its own database. A missing row or null `event_settings.enabled_modules` uses the optional second argument to `configureEvent`, which defaults to an empty list. A saved empty list keeps all optional modules off after a restart.

In Stations, open Event modules and turn on Groups, then Relay. In Stations, create a reader and choose its game. For Passport, save the stamp name and points. Stations can also have no game. The service checks each assignment against the same catalogue that it sends to Stations.

## What belongs in the starter

| Scope                  | What belongs here and why                                                                                                                                                                                                                    |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core                   | GeekyKey sign-in, sessions, profiles, station registration and keys, tap handling and history, QR fallback, Passport, organiser summary, logs and CSV export let a blank event record and review its first tap.                              |
| Optional               | Groups and allocation, networking and requests, answers, team duels, relay, open seat, hint hunt, phrase, map, avatars and token kinds depend on the activities an organiser plans. Keep their code and tests. Start with all of them off.   |
| Event-specific         | Each event supplies its questions, choices, game rules, venue, booth layout, branding and art. HackOMania 2027 owns its Physical Intelligence theme.                                                                                         |
| Archive when splitting | The November exhibit, dated souvenir, floor plan, questionnaire, demo fixtures and seed data describe one event. Keep them available to the current deployment.                                                                              |
| Database               | Retain migrations 0000 through 0035 for upgrades and recovery, including the historical mode setting. Compare a fresh schema with the full history using `pnpm check:baseline`. Participant reset must preserve event settings and stations. |
| Ownership              | GeekyKey calls the shared stand-in on the showcase server. Keep Portal ownership off. The starter has no claims routes or shared key.                                                                                                        |

Relay needs groups. Open seat needs networking. Hint hunt needs groups and answers. Phrase needs groups and networking. An event that enables answers supplies its own nonempty question list.

The full history creates empty `tokens` and `token_kinds` tables. Leave both empty.
The starter uses `user_kinds` for event-local kinds. To inspect the event tables alone,
run `pnpm exec drizzle-kit export --sql --config drizzle.starter.config.ts`.
Use the default Drizzle config for all migrations against the existing journal.

## Draft API addition

For modular events, GET `/api/v1/me` includes `modules`, an array of enabled optional module IDs. An empty array means core only. Absence means the existing deployment. Event Web reads this field for navigation and setup. The service checks access independently. The station board lists the available modules and their current state. PUT `/api/v1/admin/modules` changes one at a time. See sections 8.1, 9.2 and 9.23 of the draft agreement.

Before turning off Relay, change the game on each Relay station, including disabled stations. Then turn off Relay before Groups. If Networking uses the groups rule, switch to unrestricted networking or token kinds in Groups first. The service keeps previous results, answers and settings. A request already in progress uses the selection it started with. Each instance reads the selection on the next request and shares rate limits across selections.

## Running a blank event

1. Give this event an empty database and apply the full migration chain. Set the service URL, `EVENT_SERVICE_KEY`, session secret, GeekyKey login settings and `ORGANIZERS` for this event as described in the [service guide](README.md). Leave the development seed and the November counting scripts alone.
2. In `apps/event-service`, edit the call to `configureEvent` in `src/starter.ts` if you want to offer optional modules. Build with `pnpm build:starter` and run `PORT=8001 node dist/starter.cjs` locally with the event settings. This entry point has no November questionnaire or game catalogue.
3. In `apps/event-web`, set `VITE_GEEKYKEY_PUBLIC_URL` to the GeekyKey screens for the event. Run `pnpm dev:starter` against the service on port 8001 or set `EVENT_API_URL` for the development proxy. For a built site, `pnpm build:starter` checks the output in `dist-starter/`. Serve the event API and sign-in routes on the same origin as the screens.
4. Sign in through GeekyKey as an organiser. Use Stations to add a station and save its Passport settings. A participant can now earn a stamp without joining a group or answering questions.

The starter uses the HTTP client even in development. It omits the seeded account picker, mock fixtures, exhibit route, print rules and November logos. Set the card text and venue in `apps/event-web/src/starter/profile.ts`. Without a plan the map lists stations by name and booth. The existing site keeps its profile in `src/showcase/profile.ts`. The usual builds still serve the November event.

## Reports and retained data

The tap log, summary totals and raw CSV cover every stored tap. Passport rows count Passport taps only. Groups controls the membership CSV. Networking controls group progress and challenges. Answers controls the match and shared answers on each connection. Switching an activity off hides those results until the organiser restores it. The map keeps station history when a developer withdraws a game and stops advertising that activity.

## Fresh database trial

Run `pnpm check:baseline` in `apps/event-service` with local TiDB running. It creates two temporary databases. One gets the current Drizzle schema and the other runs the original migrations. The check compares column definitions and indexes, verifies the migration hashes and checks that every application table is empty. It drops both trial databases when done.

Keep using the original migrations for installs, upgrades and recovery. The schema export has no migration journal. Before adopting a single initial migration in an extracted repo, decide how future migrations will track new installs alongside existing events. Keep the historical mode column until the older service revisions retire.

## Optional token kinds

For HackOMania, set `"token_kinds": "off"` in its GeekyKey `EVENT_SERVICES`
entry. Leave `token_kinds` out of the event's available modules. Use the writer's
`plain` command. No kind upload is needed. In Groups, organisers can let anyone
connect or require different groups. Neither choice requires a kind.

To offer kinds, deploy the updated readers first. Set `"token_kinds": "event"`
in the registry. Omission retains the legacy writer lookup for older deployments.
Supply a private catalogue of reference and kind pairs to the Event Service.

```ts
const event = configureEvent({
  available: ["networking", "token_kinds"],
  tokenKinds: new Map(catalogue),
});
```

Generate the pairs offline with the shared login-link package. Run this in
trusted provisioning code, outside the event runtime. Supply normalized uppercase
UIDs without separators and kind names of 1 to 32 characters.

```ts
import { eventTokenReferences } from "@geekshacking/login-link";

const reference = eventTokenReferences(eventServiceKey, eventId);
const catalogue = await Promise.all(
  rows.map(async ({ uid, kind }) => [await reference(uid), kind] as const),
);
```

Keep the input list private. Regenerate the catalogue when rotating the event key.
Enable Token kinds in Stations after checking the catalogue. The default connection
rule now requires different kinds. A missing entry prevents that connection.
Turn the module off to restore unrestricted connections. The cross-group rule
continues to require different groups in either mode.
