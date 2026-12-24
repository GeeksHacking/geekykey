import type { MySqlTable } from "drizzle-orm/mysql-core";
import { tokenKinds, tokens } from "./claims-stand-in/schema.ts";
import {
  eventSettings,
  participantGroups,
  passportStations,
  stations,
  usedLoginLinks,
} from "./event/schema.ts";
export { clearedTables } from "./cleared-tables.ts";

/** Event settings, login replay protection and global token records. */
export const keptTables: readonly MySqlTable[] = [
  // Before `stations`, which it points at, so test-support/empty-tables.ts can delete in this order.
  passportStations,
  stations,
  // The stand-in can serve several events. Only an explicit release ends ownership.
  tokens,
  tokenKinds,
  // Each row goes a minute after its link expires anyway, and emptying it could let a used link in again.
  usedLoginLinks,
  // The event's groups, with its other settings. Their members are cleared.
  participantGroups,
  // The connection rule, the challenge and the phrase, which organizers set with the groups
  // (BAC-140, BAC-161, BAC-169).
  eventSettings,
];
