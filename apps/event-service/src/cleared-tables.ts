import { hintHuntPlayers, hintHuntRounds } from "./games/hint-hunt/schema.ts";
import type { MySqlTable } from "drizzle-orm/mysql-core";
import {
  groupAllocation,
  groupMembers,
  phraseWords,
  taps,
  userKinds,
  users,
} from "./event/schema.ts";
import { answers, connections, meetingHalves } from "./games/connections/schema.ts";

import { duelRounds, duelRoundPlayers, duels } from "./games/team-duels/schema.ts";

import { relayGames, relayLock, relayTransfers } from "./games/relay/schema.ts";

import { openSeatLock, openSeats } from "./games/open-seat/schema.ts";

/*
  Which tables the event clear empties, and which it keeps (spec, checkpoint
  8: `db:clear-test-data`, in event-clear.ts). event-tables.test.ts fails while
  a table in the database is on neither list, so a new table, such as a game's,
  gets a place here when it's made. event-clear.test.ts needs a row in it too.
*/

/** The event's own data: the taps, every game's records, and the people. */
export const clearedTables: readonly MySqlTable[] = [
  taps,
  hintHuntPlayers,
  hintHuntRounds,
  relayTransfers,
  relayGames,
  relayLock,
  openSeats,
  openSeatLock,
  duels,
  duelRoundPlayers,
  duelRounds,
  // The first kind seen at this event goes with the participant.
  userKinds,
  // The answers game's, and the connections game's halves and connections.
  answers,
  meetingHalves,
  connections,
  // Who has joined and where they went, and whether allocation has started.
  groupMembers,
  groupAllocation,
  // The word of the phrase each participant holds (BAC-169). The phrase stays, in event_settings.
  phraseWords,
  // So a name from a trial is free at the next event (BAC-124, BAC-145). Everyone logs in afresh.
  users,
];
