import type { Account } from "../memories/accounts.ts";
import { accountKey } from "./store.ts";

export const now = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
export type Change = {
  seq: number;
  id: string;
  host: string;
  guest: string;
  reason: "expired" | "ended" | "unavailable" | null;
};
export type Notify = (change: Change) => Promise<void>;

// Keep routing keys on the server. A coordinator must authorize a new
// snapshot itself. A terminal change closes both seats, even on replay.
export function socketNotifications(sockets: {
  account(key: string, frame: { type: "changed"; resource: "visits" }): Promise<void>;
  refresh(id: string): Promise<void>;
  close(
    id: string,
    frame: { type: "ended"; reason: NonNullable<Change["reason"]> },
    code: 4000,
  ): Promise<void>;
}): Notify {
  return async ({ host, guest, id, reason }) => {
    await Promise.all([
      sockets.account(host, { type: "changed", resource: "visits" }),
      sockets.account(guest, { type: "changed", resource: "visits" }),
      reason ? sockets.close(id, { type: "ended", reason }, 4000) : sockets.refresh(id),
    ]);
  };
}

// Internal coordinator interface. Notifications are idempotent invalidations,
// never grants. Re-read D1 before replacing any scene.
export function presence(db: D1Database, notify: Notify) {
  async function flush() {
    // Skip failed deliveries for this pass. Never acknowledge another
    // coordinator's pending changes or let a bad recipient starve later pages.
    let cursor = 0;
    for (;;) {
      const { results } = await db
        .prepare("SELECT * FROM visit_changes WHERE seq>? ORDER BY seq LIMIT 50")
        .bind(cursor)
        .all<Change>();
      if (!results.length) return;
      const outcomes = await Promise.allSettled(results.map(async (change) => notify(change)));
      const delivered = results.filter((_, i) => outcomes[i].status === "fulfilled");
      if (delivered.length)
        await db
          .prepare("DELETE FROM visit_changes WHERE seq IN (SELECT value FROM json_each(?))")
          .bind(JSON.stringify(delivered.map((row) => row.seq)))
          .run();
      if (results.length < 50) return;
      cursor = results[results.length - 1].seq;
    }
  }
  async function commit(...statements: D1PreparedStatement[]) {
    const rows = await db.batch(statements);
    await flush();
    return rows;
  }
  const expiredDevices = db.prepare(`DELETE FROM visit_devices WHERE until_ms<=${now}`);
  return {
    flush,
    commit,
    // Called once by the trusted login lifecycle, never on request or reconnect.
    async login(owner: Account, id: string, expires: number) {
      await db
        .prepare("INSERT INTO visit_sessions VALUES(?,?,?)")
        .bind(id, accountKey(owner), expires)
        .run();
    },
    logout: (id: string) => commit(db.prepare("DELETE FROM visit_sessions WHERE id=?").bind(id)),
    purge: () =>
      commit(
        db.prepare(`DELETE FROM visit_sessions WHERE expires<=${now}`),
        expiredDevices,
        db.prepare(`DELETE FROM visits WHERE expires<=${now}`),
      ),
    // The account coordinator confirms all devices absent. Missing or stale
    // evidence cannot open the room, even if the device table is empty.
    async absent(owner: Account) {
      await db
        .prepare(`INSERT INTO visit_absence SELECT ?1,0,${now}+30000
    WHERE NOT EXISTS(SELECT 1 FROM visit_online WHERE account=?1)
    ON CONFLICT(account) DO UPDATE SET until_ms=excluded.until_ms`)
        .bind(accountKey(owner))
        .run();
    },
    // Only after socket authorization. Wait for offline revocation and
    // notification before allowing the new connection to proceed.
    async connect(session: string, id: string, kind: "account" | "visit") {
      await commit(
        expiredDevices,
        db
          .prepare(`INSERT INTO visit_devices(id,session,kind,until_ms)
    SELECT ?1,id,?3,min(expires,${now}+30000) FROM visit_sessions WHERE id=?2 AND expires>${now}`)
          .bind(id, session, kind),
      );
      // While delivery is pending the device blocks absence but cannot
      // authorize doorbells or acceptance. Recheck logout and lease expiry.
      return !!(await db
        .prepare(`UPDATE visit_devices SET ready=1
        WHERE id=? AND session=? AND until_ms>${now}
        AND NOT EXISTS(SELECT 1 FROM visit_changes c JOIN visit_sessions s ON s.account=c.host WHERE s.id=?2 AND c.reason IS NOT NULL)
        AND EXISTS(SELECT 1 FROM visit_sessions WHERE id=session AND expires>${now})
        RETURNING id`)
        .bind(id, session)
        .first());
    },
    async renew(id: string) {
      const row = await db
        .prepare(`UPDATE visit_devices SET until_ms=min(${now}+30000,
    (SELECT expires FROM visit_sessions WHERE id=session))
    WHERE id=? AND id IN (SELECT id FROM visit_online) RETURNING until_ms`)
        .bind(id)
        .first();
      return !!row;
    },
    disconnect: (id: string) =>
      commit(
        db
          .prepare(`UPDATE visit_absence SET after_ms=${now}+30000,until_ms=0
    WHERE account=(SELECT account FROM visit_online WHERE id=?)`)
          .bind(id),
        db.prepare("DELETE FROM visit_devices WHERE id=?").bind(id),
      ),
  };
}
