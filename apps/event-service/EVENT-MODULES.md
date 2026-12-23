# Event modules (BAC-223)

## Starting an event

The developer chooses which modules the event offers. The organiser chooses which of those to enable and assigns games to stations. The first version reads both lists at startup. A developer still has to apply the organiser's selection. The console already supports station assignments.

Use `createApp(config, db)` for a blank event. It starts with Passport, no stations on a fresh database and no questions. Leave the database unseeded. The current deployment in `src/server.ts` passes its existing games and questions explicitly.

For an event that offers groups and relay, an organiser can start with groups alone.

```ts
import { configureEvent } from "./event-modules.ts";

const event = configureEvent({ available: ["groups", "relay"] }, ["groups"]);
const app = createApp(config, db, event);
```

To run relay, include both names in the second list. In Stations, create a reader and choose its game. For Passport, save the stamp name and points. Stations can also have no game. The service checks each assignment against the same catalogue that it sends to Stations.

## What belongs in the starter

| Scope                  | What belongs here and why                                                                                                                                                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core                   | GeekyKey sign-in, sessions, profiles, station registration and keys, tap handling and history, QR fallback, Passport, organiser summary, logs and CSV export let a blank event record and review its first tap.               |
| Optional               | Groups and allocation, networking and requests, answers, team duels, relay, open seat, hint hunt, phrase, map and avatars depend on the activities an organiser plans. Keep their code and tests. Start with all of them off. |
| Event-specific         | Each event supplies its questions, choices, game rules, venue, booth layout, branding and art. HackOMania 2027 owns its Physical Intelligence theme.                                                                          |
| Archive when splitting | The November exhibit, dated souvenir, floor plan, questionnaire, demo fixtures and seed data describe one event. Keep them available to the current deployment.                                                               |
| Database               | Retain migrations 0000 through 0034 for upgrades and recovery, including the historical mode setting. A fresh baseline for new databases needs a separate trial. Participant reset must preserve event settings and stations. |
| Ownership              | Keep the claims stand-in active. Portal ownership stays off.                                                                                                                                                                  |

Relay needs groups. Open seat needs networking. Hint hunt needs groups and answers. Phrase needs groups and networking. An event that enables answers supplies its own nonempty question list.

## Draft API addition

For modular events, GET `/api/v1/me` includes `modules`, an array of enabled optional module IDs. An empty array means core only. Absence means the existing deployment. Event Web reads this field for navigation and setup. The service checks access independently. Section 8.1 of the API agreement contains the draft for service and screens owner review.

## Remaining work

Persist the organiser's choices and add console controls. Decide how to handle existing assignments and historical results when switching off a module. Check reports, mixed configurations and event-specific assets before a starter trial. Keep sponsor collectibles and rooms for after the split.
