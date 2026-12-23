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

| Scope                  | What belongs here and why                                                                                                                                                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core                   | GeekyKey sign-in, sessions, profiles, station registration and keys, tap handling and history, QR fallback, Passport, organiser summary, logs and CSV export let a blank event record and review its first tap.               |
| Optional               | Groups and allocation, networking and requests, answers, team duels, relay, open seat, hint hunt, phrase, map and avatars depend on the activities an organiser plans. Keep their code and tests. Start with all of them off. |
| Event-specific         | Each event supplies its questions, choices, game rules, venue, booth layout, branding and art. HackOMania 2027 owns its Physical Intelligence theme.                                                                          |
| Archive when splitting | The November exhibit, dated souvenir, floor plan, questionnaire, demo fixtures and seed data describe one event. Keep them available to the current deployment.                                                               |
| Database               | Retain migrations 0000 through 0035 for upgrades and recovery, including the historical mode setting. A fresh baseline for new databases needs a separate trial. Participant reset must preserve event settings and stations. |
| Ownership              | Keep the claims stand-in active. Portal ownership stays off.                                                                                                                                                                  |

Relay needs groups. Open seat needs networking. Hint hunt needs groups and answers. Phrase needs groups and networking. An event that enables answers supplies its own nonempty question list.

## Draft API addition

For modular events, GET `/api/v1/me` includes `modules`, an array of enabled optional module IDs. An empty array means core only. Absence means the existing deployment. Event Web reads this field for navigation and setup. The service checks access independently. The station board lists the available modules and their current state. PUT `/api/v1/admin/modules` changes one at a time. See sections 8.1, 9.2 and 9.23 of the draft agreement.

Before turning off Relay, change the game on each Relay station, including disabled stations. Then turn off Relay before Groups. If Networking uses the groups rule, switch to token kinds in Groups first. The service keeps previous results, answers and settings. A request already in progress uses the selection it started with. Each instance reads the selection on the next request and shares rate limits across selections.

## Remaining work

Check reports, mixed configurations and event-specific assets before a starter trial. Keep sponsor collectibles and rooms for after the split.
