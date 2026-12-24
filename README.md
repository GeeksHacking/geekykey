# GeekyKey

GeekyKey is the NFC token system for GeeksHacking events. Each person claims a physical token, an
NFC tag with an address written on it. They tap it at ESP32 reader stations to collect stamps and
points, and tap their phone on someone else's token to connect with them. Organizers run the event
from the Event screens: stations, groups, the tap log and a map of the hall.

A capstone team built it with GeeksHacking for the Capstone Showcase at Ngee Ann Polytechnic on
Tue 17 Nov 2026, and handed it over to GeeksHacking afterwards. The [showcase archive](docs/archive/capstone-2026.md)
links to the original source and explains how the stations handled taps and timed clues.
[The handover](docs/handover.md)
says what runs where, what costs money, what is unfinished and what is still to agree.

## The pieces

```text
NFC token ──tap──▶ ESP32 station ──▶ GeekyKey Service ──▶ Event Service ──▶ TiDB
                                     (Cloudflare Worker)   (Node on Cloud Run)
phone ──▶ GeekyKey screens ──────────────────┘                  ▲
phone ──▶ Event screens ────────────────────────────────────────┘
```

Each part has its own README:

| Part | What it does | Address | Read |
|---|---|---|---|
| GeekyKey Service | What stations and tokens talk to. Checks station keys, finds each token's owner and hands taps on. Keeps no database. A Cloudflare Worker | `key-api.geekshacking.com` | [apps/geekykey-service](apps/geekykey-service/README.md) |
| GeekyKey screens | The token page a phone opens when it taps a token, and My tokens | `key.geekshacking.com` | [apps/geekykey-web](apps/geekykey-web/README.md) |
| Event Service | Runs one event's games (the passport, connections) and keeps the database. Node on Google Cloud Run, with TiDB | `event-api.geekshacking.com` | [apps/event-service](apps/event-service/README.md) |
| Event screens | The participant's dashboard and passport, and the organizer console | `event.geekshacking.com` | [apps/event-web](apps/event-web/README.md) |
| Shared packages | The hand-off's schemas and signed login links, used by both services | | [packages](packages/README.md) |
| Stations and tokens | The ESP32 station, the token writer and the setup page. Arduino sketches, outside the pnpm workspace | | [firmware](firmware/README.md) |
| Cloud setup | The runbook for Google Cloud and the Cloudflare builds | | [infra](infra/README.md) |
| Updates site | A public timeline of the project for the capstone mentors | | [apps/updates](apps/updates/README.md) |

The GeekyKey Service is the part every GeeksHacking event shares. Each event runs its own Event
Service, and this repo has the one for the showcase. Until the GeeksHacking Portal can store who
owns each token, a claims stand-in on the Event Service's server keeps that list. The words used
here (claim, kind, station key, connection and so on) are defined in [CONTEXT.md](CONTEXT.md).

## Quick start

You need [mise](https://mise.jdx.dev), which installs the pinned Node and pnpm, and Docker for the
database.

```bash
mise install           # the pinned Node and pnpm
mise run install       # every package's dependencies
mise run db:up         # TiDB in Docker, with its two databases
mise run seed          # a station and two dev users; prints a curl command that sends a tap
mise run dev           # both services and both sets of screens
```

Then open the Event screens at http://localhost:5173 and the GeekyKey screens at
http://localhost:5174. To work on the Event screens alone, skip Docker and run
`mise run dev:event-web`, which runs on mock data.
[Getting started](docs/getting-started.md) goes through each step and what to do when one fails.

## Documentation

Besides each part's README:

| Read | For |
|---|---|
| [docs/architecture.md](docs/architecture.md) | Current vs planned architecture after #402: login, ownership, starter export, packages, backports, Pulumi, onboarding, and external organiser limits |
| [docs/handover.md](docs/handover.md) | The 20 Nov 2026 showcase handover (accounts, access to remove, costs, hardware) plus what changed on `main` since |
| [docs/getting-started.md](docs/getting-started.md) | Setting up a laptop, running everything locally, sending a tap, the mise tasks |
| [docs/operations.md](docs/operations.md) | Deploying, staging, rolling back, clearing an event's data, secrets, who can do what |
| [docs/portal-sign-in.md](docs/portal-sign-in.md) | Portal OIDC sign-in setup, local issuer fixture, and staging or production rollout checks |
| [apps/event-service/EVENT-MODULES.md](apps/event-service/EVENT-MODULES.md) | Optional event modules, the blank starter entry point, and event-local token kinds |
| [apps/API-AGREEMENT.md](apps/API-AGREEMENT.md) | The contract between the screens, the services and the stations. It wins over every other document, and over the code |
| [CONTEXT.md](CONTEXT.md) and [docs/adr/](docs/adr/) | The glossary, and the decisions that would be hard to undo |
| [.scratch/db-hosting/spec.md](.scratch/db-hosting/spec.md) | The plan the services were built to, with the reasons behind each choice |

Work is tracked in Linear, in the `geekykey` workspace. `docs/agents/` says how tickets and labels
work, and `AGENTS.md` holds the rules for coding agents in this repo.

## Current status vs planned

See [docs/architecture.md](docs/architecture.md) for the full breakdown after PR #402, and
[docs/handover.md](docs/handover.md) for the historical 20 Nov 2026 showcase handover.

**Implemented and running for the showcase (built since October 2026):**

- claiming tokens, by tapping or by typing a token's UID, as a signed-in user or a guest
- stations sending taps and heartbeats, and organizers creating, disabling and replacing the keys of
  stations on the station board
- the passport: stamps, points, and the next stop, which the station's answer names
- connections between participants: a connection request, the answers game's match, and a
  challenge (dice or a reaction test)
- groups: organizers split participants into groups, and the Event Service places latecomers as
  they join
- four more station games, each defined in [CONTEXT.md](CONTEXT.md): team duels, the relay on two
  stations, the open seat, and the hint hunt
- station messages: the Event Service sends a station new lines, a beep and a countdown through a
  Durable Object on the GeekyKey Service ([ADR 0009](docs/adr/0009-the-geekykey-service-carries-station-messages-in-a-durable-object.md))
- an organiser action to reset all participants while keeping groups, settings, token claims, and
  writer records (BAC-221, PR #394)
- token kinds, loaded by a GeekyKey admin from the token writer's log (ADR 0006)
- the map of the hall, and the export of every tap

**Implemented on `main` since handover (through PR #402):**

- GeeksHacking-run events use [GeekyKey Portal sign-in](docs/portal-sign-in.md) ([ADR 0010](docs/adr/0010-geekykey-signs-portal-users-in-to-events.md)). The deployed showcase rollback revision still offers its original [Firebase sign-in](docs/adr/0004-the-showcase-logs-in-through-firebase.md) until cutover.
- Optional Portal token ownership (BAC-219, PR #390) is implemented behind `PORTAL_CLAIMS_ENABLED`, which stays off by default.
- Modular events, blank starter defaults, and event-local token kinds ([EVENT-MODULES.md](apps/event-service/EVENT-MODULES.md), [ADR 0011](docs/adr/0011-event-token-kinds.md)).
- Only the showcase server (`src/server.ts`) mounts `/claims-stand-in/v1` and accepts `CLAIMS_STAND_IN_KEY` (PR #401).
- Shared packages (`@geekshacking/handoff` `0.1.1` and `@geekshacking/login-link` `0.1.0`) build and run outside the workspace as private tarballs (PR #389, PR #398).
- A local standalone event exporter, fresh baseline journal (`drizzle-starter/`), and cross-revision integration CI job (`split-integration`) exist (PR #399, PR #402).
- `infra/event/` holds an unapplied Pulumi program for isolated event stacks (BAC-224, PR #400), tested with mocks only.

**Planned or pending approval:**

- **Publishing and licensing (BAC-225).** The repo has no licence yet, and the shared packages remain `"private": true`. Julian approved Apache 2.0 for the reusable Event code and shared packages. Check the export for third-party assets and confirm release permissions before release.
- **Portal ownership cutover (BAC-219)** and **Portal organiser roles** (drafted in open [PR #387](https://github.com/GeeksHacking/geekykey/pull/387), BAC-217; admin/viewer UUID checks under BAC-228).
- **Live Pulumi stacks and template repo extraction.** Showcase production and staging still run from the manual runbook in `infra/README.md`, and automated template backports remain a prototype on open [PR #391](https://github.com/GeeksHacking/geekykey/pull/391).
- **Token writer uploads** stay off in production until Julian sets the Worker secret `TOKEN_WRITER_KEY_HASH` on `geekykey-service` after HAR-31 board verification. Until then the writer still writes and logs every token, and a GeekyKey admin loads its log on the Token kinds screen.
- **Simultaneous event navigation (BAC-23).** Events still use explicit selection in GeekyKey.

Some steps need a production database login, such as migrating by hand, copies and restores.
Julian holds the TiDB root login, which makes new logins with `db:logins`.
[Operations](docs/operations.md#who-can-do-what) lists the steps, and
[the handover](docs/handover.md#known-problems) lists historical and remaining issues.
