import type { Account } from "../memories/accounts.ts";
import { projectRoom, type GuestArtwork } from "../memories/guest.ts";
import { now } from "./presence.ts";

export type Mode = "invite" | "doorbell" | "offline";
export type Activity = "room" | "greenhouse";
type Visit = {
  id: string;
  friend_id: string;
  host: string;
  guest: string;
  mode: Mode;
  activity: Activity;
  state: "pending" | "active";
  expires: number;
  created: number;
  deadline: number;
};
export function wireVisit(v: Visit, caller: string) {
  return {
    id: v.id,
    friend_id: v.friend_id,
    role: v.host === caller ? "host" : "guest",
    mode: v.mode,
    activity: v.activity,
    state: v.state,
    expires_at: new Date(v.expires).toISOString(),
  };
}
function owner(key: string): Account {
  const [environment, issuer, subject] = JSON.parse(key);
  return { environment, issuer, subject };
}
const validSession = `EXISTS(SELECT 1 FROM visit_sessions WHERE account=?1 AND id=?2 AND expires>${now})`;
const participant = `(?1=host OR ?1=guest) AND ${validSession}`;
const preview = `EXISTS(SELECT 1 FROM room_previews p WHERE p.id=?4
 AND json_array(p.environment,p.issuer,p.subject)=r.owner
 AND p.settings_revision=r.settings AND p.layout_revision=r.layout
 AND p.artwork_revision=?5 AND p.show_origins=r.origins AND p.expires_at>${now})`;
const connected = "EXISTS(SELECT 1 FROM visit_online WHERE account=r.owner)";
const absence = `EXISTS(SELECT 1 FROM visit_absence WHERE account=r.owner AND after_ms<=${now} AND until_ms>${now})`;

export function visits(db: D1Database, actor: string, session: string, art: GuestArtwork) {
  const query = (sql: string, ...args: (string | number | null)[]) =>
    db.prepare(sql).bind(actor, session, ...args);
  const get = (id: string) =>
    query(`SELECT * FROM current_visits WHERE ${participant} AND id=?3`, id).first<Visit>();
  const consume = (id: string, token: string | null) =>
    db
      .prepare(`DELETE FROM room_previews WHERE id=? AND changes()=1
 AND EXISTS(SELECT 1 FROM visits WHERE id=?)`)
      .bind(token, id);
  const friend = (id: string) =>
    query(
      `SELECT peer FROM social_contacts c WHERE account=?1 AND friend_id=?3
 AND ${validSession} AND NOT EXISTS(SELECT 1 FROM social_denied d WHERE d.account=?1 AND d.peer=c.peer)`,
      id,
    ).first<string>("peer");

  return {
    async list(time: number, id: string) {
      return (
        await query(
          `SELECT * FROM current_visits WHERE ${participant} AND (created,id)>(?3,?4)
    ORDER BY created,id LIMIT 51`,
          time,
          id,
        ).all<Visit>()
      ).results;
    },
    async remove(id: string) {
      const [deleted] = await db.batch([
        query(
          `DELETE FROM visits WHERE id IN (SELECT id FROM current_visits WHERE ${participant} AND id=?3) RETURNING id`,
          id,
        ),
        db
          .prepare(
            "UPDATE visit_changes SET reason='ended' WHERE id=? AND reason IS NOT NULL AND changes()=1",
          )
          .bind(id),
      ]);
      return deleted.results.length === 1;
    },
    async create(friendId: string, mode: Mode, activity: Activity, token: string | null) {
      const peer = await friend(friendId);
      if (!peer) return null;
      const inviting = mode === "invite";
      const room = await projectRoom(db, owner(inviting ? actor : peer), art);
      if (!room) return inviting ? "space_unavailable" : "visit_unavailable";
      const id = crypto.randomUUID();
      const insert = query(
        `INSERT INTO visits
    SELECT ?6,c.friend_id,r.owner,iif(?7='invite',c.peer,?1),
     iif(?7='invite',?2,NULL),iif(?7='invite',NULL,?2),?7,?8,
     iif(?7='offline','active','pending'),${now},${now}+iif(?7='offline',1800000,600000)
    FROM social_contacts c JOIN visit_rooms r ON r.owner=iif(?7='invite',?1,c.peer)
    WHERE c.account=?1 AND c.friend_id=?3 AND ${validSession}
    AND NOT EXISTS(SELECT 1 FROM social_denied d WHERE d.account=?1 AND d.peer=c.peer)
    AND r.layout=?9 AND r.settings=?10
    AND CASE ?7 WHEN 'invite' THEN ${preview}
     WHEN 'doorbell' THEN ${connected}
     ELSE r.offline=1 AND ${absence} AND NOT ${connected}
      AND EXISTS(SELECT 1 FROM visit_online WHERE session=?2 AND kind='account') END
    ON CONFLICT(friend_id) DO NOTHING RETURNING *`,
        friendId,
        token,
        art.revision,
        id,
        mode,
        activity,
        room.layout,
        room.settings,
      );
      const [, result] = await db.batch<Visit>([
        db
          .prepare(
            "DELETE FROM visits WHERE friend_id=? AND id NOT IN (SELECT id FROM current_visits)",
          )
          .bind(friendId),
        insert,
        consume(id, token),
      ]);
      if (result.results.length) return result.results[0];
      if (!(await friend(friendId))) return null;
      if (
        await query(
          `SELECT id FROM current_visits WHERE ${participant} AND friend_id=?3`,
          friendId,
        ).first()
      )
        return "visit_exists";
      return inviting ? "stale_revision" : "visit_unavailable";
    },
    async accept(id: string, token: string | null) {
      const v = await get(id);
      if (!v || v.mode === "offline" || (v.mode === "invite" ? v.guest : v.host) !== actor)
        return null;
      if (v.mode === "invite" && token !== null) return "validation_failed";
      if (v.mode === "doorbell" && !token) return "stale_revision";
      const room = await projectRoom(db, owner(v.host), art);
      if (!room) return v.host === actor ? "space_unavailable" : "visit_unavailable";
      const update = query(
        `UPDATE visits SET state='active',expires=${now}+1800000,
    host_session=iif(mode='doorbell',?2,host_session),guest_session=iif(mode='invite',?2,guest_session)
    WHERE id IN (SELECT v.id FROM current_visits v JOIN visit_rooms r ON r.owner=v.host
     WHERE v.id=?3 AND v.state='pending' AND ${validSession} AND ${connected}
     AND r.layout=?6 AND r.settings=?7
     AND ((v.mode='invite' AND v.guest=?1) OR (v.mode='doorbell' AND v.host=?1 AND ${preview}))) RETURNING *`,
        id,
        token,
        art.revision,
        room.layout,
        room.settings,
      );
      const [result, , retry] = await db.batch<Visit>([
        update,
        consume(id, token),
        query(
          `SELECT v.* FROM current_visits v JOIN visit_rooms r ON r.owner=v.host WHERE v.id=?3 AND ${validSession}
     AND ${connected} AND r.layout=?4 AND r.settings=?5 AND state='active'
     AND ((mode='invite' AND guest=?1) OR (mode='doorbell' AND host=?1))`,
          id,
          room.layout,
          room.settings,
        ),
      ]);
      const active = result.results[0] ?? retry.results[0];
      if (active) return active;
      if (!(await get(id))) return null;
      if (
        token &&
        (await db.prepare("SELECT 1 FROM visit_online WHERE account=?").bind(actor).first())
      )
        return "stale_revision";
      return "visit_unavailable";
    },
    async scene(id: string) {
      const v = await get(id);
      if (v?.state !== "active") return null;
      const room = await projectRoom(db, owner(v.host), art);
      if (!room || room.artwork !== art.revision) return null;
      const row = await query(
        `SELECT expires,min(deadline,${now}+30000,
     (SELECT expires FROM visit_sessions WHERE id=?2),
     iif(mode='offline',(SELECT max(deadline) FROM visit_online WHERE session=guest_session AND kind='account'),deadline)) lease
     FROM current_visits WHERE ${participant} AND id=?3 AND state='active' AND layout=?4 AND settings=?5`,
        id,
        room.layout,
        room.settings,
      ).first<{ expires: number; lease: number }>();
      return row
        ? {
            scene: room.scene,
            expires_at: new Date(row.expires).toISOString(),
            lease_expires_at: new Date(row.lease).toISOString(),
          }
        : null;
    },
  };
}
