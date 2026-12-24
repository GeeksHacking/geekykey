# GeekyKey at the 2026 Capstone Showcase

[Browse the showcase source](https://github.com/GeeksHacking/geekykey/tree/78d49a0ad691a7b0d26841f9b59fb89d3ddafe42) · [Read the API agreement at the time](https://github.com/GeeksHacking/geekykey/blob/78d49a0ad691a7b0d26841f9b59fb89d3ddafe42/apps/API-AGREEMENT.md)

Adam, Ethan, Joshua and Zi Tao built GeekyKey with GeeksHacking for the Capstone Showcase
at Ngee Ann Polytechnic on 17 November 2026. Visitors claimed NFC tokens, tapped them at
ESP32 stations to collect passport stamps and used their phones to connect with other visitors.
Organisers could follow the games on a map of the hall.

## How a tap became a stamp

When a visitor tapped at a passport station, the station sent the tap to the GeekyKey Service
on Cloudflare Workers. The service checked the station key, looked up the token's owner and
passed the tap to the Event Service on Google Cloud Run.

The Event Service applied the passport rules and recorded the result in TiDB. The station
could tell the visitor where to go next. The visitor could see the stamp on their phone.

## Adam's backend work

In the relay, a tap at one station gave a group 20 seconds to answer at the other station.
When two people tapped almost together, the server could process their taps out of order. [Adam's relay fix](https://github.com/GeeksHacking/geekykey/commit/196a338655cc51d30b352ab394b197c1daf1b997)
let a tap reset the game's idle timer without answering a call that began after that tap.

In Hint Hunt, players waited for clues on the station display between taps.
[Station messaging](https://github.com/GeeksHacking/geekykey/commit/d405c76c9017aec4c77f9faa560987bbedb69de3)
let the Event Service send a clue over the station's open WebSocket connection to GeekyKey.
During testing, clues could arrive late or never appear if nobody had the map open.
Adam added [scheduled alarms](https://github.com/GeeksHacking/geekykey/commit/519b120e43c9ee56fee5f8e92466218f5879d3c7)
so the game could advance on time even when the map was closed.

## What the snapshot covers

The source link points to the commit deployed to Cloud Run for the Event Service on the
morning of 17 November. Cloudflare built the Worker and screens separately. Their deployed
versions may differ from this snapshot.

After the [handover to GeeksHacking](../handover.md), the team added Portal sign-in and
separated the reusable event code from the showcase games and venue map. This repository
still holds the shared GeekyKey services and the showcase event. Organisers can export a
standalone starter with its own Event Service, screens and database. GeeksHacking still needs to review the
export before publishing it in the separate template repository.

See the [architecture guide](../architecture.md) for the current split and the
[project README](../../README.md) for local setup.
