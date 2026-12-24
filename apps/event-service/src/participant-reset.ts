import { notInArray, sql } from "drizzle-orm";
import type { MySqlColumn, MySqlTable } from "drizzle-orm/mysql-core";
import type { Db } from "./db/pool.ts";
import { userKinds, users } from "./event/schema.ts";
import { clearedTables } from "./cleared-tables.ts";

/*
  The Groups screen resets all participants in one transaction (BAC-202). It clears the same
  tables as the event clear, but keeps the accounts of the organizers and the map screens,
  with their event kinds, so they stay logged in. Everyone else is logged out at their next
  request. Both resets keep all token claims, writer records, stations, groups and settings.

  It lives here, not in src/event/, because it empties every game's tables, which only this
  level may import (CODING_STANDARDS.md, "Games").
*/

/** The tables that keep the rows of the people the reset keeps, by the column naming them. */
const keptPeople = new Map<MySqlTable, MySqlColumn>([
  [users, users.id],
  [userKinds, userKinds.userId],
]);

/** What a reset removed, for its log line. */
export interface ResetOutcome {
  /** The participants whose accounts went. */
  participants: number;
}

/** Resets every participant, keeping the users in `keep`: the organizers and the map screens. */
export async function resetParticipants(db: Db, keep: ReadonlySet<string>): Promise<ResetOutcome> {
  return db.transaction(async (tx) => {
    let participants = 0;
    for (const table of clearedTables) {
      const column = keptPeople.get(table);
      const where = column && keep.size > 0 ? notInArray(column, [...keep]) : sql`true`;
      const [result] = await tx.delete(table).where(where);
      if (table === users) participants = result.affectedRows;
    }
    return { participants };
  });
}
