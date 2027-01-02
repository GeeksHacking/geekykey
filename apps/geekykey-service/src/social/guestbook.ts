import { z } from "zod";
import { projectRoom, type GuestArtwork } from "../memories/guest.ts";
import { now } from "./presence.ts";
import { digest } from "./store.ts";

const operation_id = z.uuid().toLowerCase();
export const mark = z.discriminatedUnion("kind", [
  z.strictObject({ operation_id, kind: z.enum(["wave", "heart"]) }),
  z.strictObject({
    operation_id,
    kind: z.literal("water"),
    slot: z.enum(["left", "right"]),
    asset: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  }),
]);
export type GuestbookNotify = (
  host: string,
  frame: { type: "changed"; resource: "guestbook" },
) => Promise<void>;
type Entry = { id: string; name: string; kind: string; asset: string | null; created: number };
function wire({ id, name, kind, asset, created }: Entry) {
  return { id, name, kind, asset, created_at: new Date(created).toISOString() };
}

const sessionValid = `EXISTS(SELECT 1 FROM visit_sessions WHERE account=?1 AND id=?2 AND expires>${now})`;
const active = `v.id=?3 AND v.guest=?1 AND v.guest_session=?2 AND v.state='active' AND ${sessionValid}`;
const current = `${active} AND v.layout=?4 AND v.settings=?5`;

export function guestbook(
  db: D1Database,
  actor: string,
  session: string,
  art: GuestArtwork,
  notify?: GuestbookNotify,
) {
  const query = (sql: string, ...args: (string | number | null)[]) =>
    db.prepare(sql).bind(actor, session, ...args);
  async function changed(host: string) {
    try {
      await notify?.(host, { type: "changed", resource: "guestbook" });
    } catch {
      // The mutation committed. Account sockets refresh lists on reconnect.
    }
  }
  return {
    async list() {
      const rows = await query(`SELECT id,name,kind,asset,created FROM guestbook_entries
        WHERE host=?1 AND ${sessionValid} ORDER BY seq DESC`).all<Entry>();
      return rows.results.map(wire);
    },
    async clear() {
      const result = await query(
        `DELETE FROM guestbook_entries WHERE host=?1 AND ${sessionValid}`,
      ).run();
      if (result.meta.changes) await changed(actor);
    },
    async add(id: string, input: z.infer<typeof mark>) {
      const host = await query(
        `SELECT host FROM current_visits v WHERE ${active}`,
        id,
      ).first<string>("host");
      if (!host) return null;
      const [environment, issuer, subject] = JSON.parse(host);
      const room = await projectRoom(db, { environment, issuer, subject }, art);
      if (!room) return null;
      const { kind, operation_id } = input;
      const asset = kind === "water" ? input.asset : null;
      const slot = kind === "water" ? input.slot : null;
      const decoration = slot && room.scene[slot]?.asset === asset ? room.waterable[slot] : null;
      const target =
        kind === "water" && !decoration
          ? null
          : await digest(JSON.stringify([id, kind, decoration]));
      const fingerprint = await digest(JSON.stringify([id, operation_id, kind, slot, asset]));
      if (room.artwork !== art.revision) return null;
      const entry = crypto.randomUUID();
      const args = [id, room.layout, room.settings, operation_id] as const;
      // D1 serializes the permission check, both uniqueness checks, retention
      // and replay lookup. Only a fresh entry ID can create a receipt.
      const [insert, , retry] = await db.batch<Entry & { fingerprint: string | null }>([
        query(
          `INSERT INTO guestbook_entries(id,host,author,name,kind,asset,created)
          SELECT ?7,v.host,v.guest,c.name,?8,?9,${now} FROM current_visits v
          JOIN social_contacts c ON c.account=v.host AND c.friend_id=v.friend_id
          WHERE ${current} AND ?10 IS NOT NULL AND NOT EXISTS(
            SELECT 1 FROM guestbook_operations WHERE visit=?3 AND (operation=?6 OR target=?10))
          RETURNING id,name,kind,asset,created`,
          ...args,
          entry,
          kind,
          asset,
          target,
        ),
        db
          .prepare(`INSERT INTO guestbook_operations(visit,operation,fingerprint,target,entry)
          SELECT ?,?,?,?,? WHERE changes()=1`)
          .bind(id, operation_id, fingerprint, target, entry),
        query(
          `SELECT o.fingerprint,e.id,e.name,e.kind,e.asset,e.created FROM current_visits v
          LEFT JOIN guestbook_operations o ON o.visit=v.id AND o.operation=?6
          LEFT JOIN guestbook_entries e ON e.id=o.entry WHERE ${current}`,
          ...args,
        ),
      ]);
      if (insert.results.length) {
        await changed(host);
        return { status: 201 as const, entry: wire(insert.results[0]) };
      }
      const row = retry.results[0];
      if (!row) return null;
      if (!row.fingerprint) return "mark_unavailable";
      if (row.fingerprint !== fingerprint) return "operation_conflict";
      return row.id ? { status: 200 as const, entry: wire(row) } : null;
    },
  };
}
