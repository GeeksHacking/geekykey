import { DurableObject } from "cloudflare:workers";
import type { GuestArtwork } from "../memories/guest.ts";
import { visits } from "./visits.ts";
import { type Change, now } from "./presence.ts";
import { admission, coordination, type Channels, type Device, type Resource } from "./live.ts";
import { board, parseFrame, play, roles, start, type Role } from "./play.ts";

type Reason = NonNullable<Change["reason"]>;
type Connection = Device & { until: number };
type Seat = Connection & { role: Role; id: string; window: number; count: number };
type View = NonNullable<Awaited<ReturnType<ReturnType<typeof visits>["scene"]>>>;
type Match = {
  id: string;
  seq: number;
  renewAt: number;
  game: ReturnType<typeof start>;
  view: View;
  seats: Partial<Record<Role, Seat>>;
  paused: Partial<Record<Role, number>>;
};
const deny = (error: string, status: number) =>
  Response.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });
const missing = () => deny("not_found", 404);
const read = (req: Request): Device & { id: string } =>
  JSON.parse(decodeURIComponent(req.headers.get("X-Device")!));
const attachment = (socket: WebSocket): Seat => socket.deserializeAttachment();
function close(socket: WebSocket, reason?: Reason) {
  try {
    if (reason && socket.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify({ type: "ended", reason }));
  } catch {
    // A lost peer must not prevent the other seat from receiving the end.
  } finally {
    socket.close(4000);
  }
}

abstract class Sockets extends DurableObject<unknown> {
  constructor(
    ctx: DurableObjectState,
    protected db: D1Database,
    protected channels: Channels,
  ) {
    super(ctx, {});
  }
  protected open(connection: Connection) {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(connection);
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  protected async verify(d: Device, kind: "visit" | "account") {
    return this.db
      .prepare(`UPDATE visit_devices SET until_ms=min(${now}+30000,(SELECT expires FROM visit_sessions WHERE id=session))
 WHERE id=? AND session=? AND kind=? AND id IN (SELECT id FROM visit_online WHERE account=?)
 RETURNING until_ms`)
      .bind(d.device, d.session, kind, d.actor)
      .first<number>("until_ms");
  }
  protected drop(d: Device) {
    // A disconnect can enqueue notifications back to this object. Do not
    // wait for the resulting RPC while holding the object's input gate.
    this.ctx.waitUntil(coordination(this.db, this.channels).live.disconnect(d.device));
  }
}

export class AccountSockets extends Sockets {
  private async check(resource: Resource | null) {
    let next = Infinity;
    await Promise.all(
      this.ctx.getWebSockets().map(async (ws) => {
        const d: Connection = ws.deserializeAttachment();
        const until =
          d.until > Date.now() ? await this.verify(d, "account").catch(() => null) : null;
        if (!until || Date.now() >= Math.min(until, d.until) || ws.readyState !== WebSocket.OPEN) {
          this.drop(d);
          close(ws);
          return;
        }
        d.until = until;
        ws.serializeAttachment(d);
        next = Math.min(next, until);
        if (resource) ws.send(JSON.stringify({ type: "changed", resource }));
      }),
    );
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(Math.min(next, Date.now() + 15000));
    else await this.ctx.storage.deleteAlarm();
  }
  async changed(resource: Resource | null) {
    await this.ctx.blockConcurrencyWhile(() => this.check(resource));
  }
  override async alarm() {
    await this.changed(null);
  }
  override async fetch(req: Request) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const d = read(req);
      const until = await this.verify(d, "account");
      if (!until || Date.now() >= until) return deny("unauthenticated", 401);
      const alarm = await this.ctx.storage.getAlarm();
      await this.ctx.storage.setAlarm(Math.min(alarm ?? Infinity, until, Date.now() + 15000));
      return this.open({ ...d, until });
    });
  }
  override async webSocketMessage(ws: WebSocket) {
    this.drop(attachment(ws));
    close(ws);
  }
  override async webSocketClose(ws: WebSocket) {
    this.drop(attachment(ws));
    close(ws);
  }
  override async webSocketError(ws: WebSocket) {
    this.drop(attachment(ws));
    close(ws);
  }
}

function deadline(m: Match) {
  return Math.min(
    Date.parse(m.view.lease_expires_at),
    ...Object.values(m.seats).map((s) => s.until),
    ...Object.values(m.paused),
  );
}
export class VisitSockets extends Sockets {
  constructor(
    ctx: DurableObjectState,
    db: D1Database,
    channels: Channels,
    private art: GuestArtwork,
  ) {
    super(ctx, db, channels);
  }
  private get match() {
    return this.ctx.storage.kv.get<Match>("match");
  }
  private sockets() {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
  }
  private async stop(reason: Reason, id = this.match?.id) {
    for (const ws of this.ctx.getWebSockets()) {
      this.drop(attachment(ws));
      close(ws, reason);
    }
    if (id) {
      // Leave a retry alarm if D1 cannot confirm termination.
      this.ctx.storage.kv.put("ending", { id, reason });
      await this.ctx.storage.setAlarm(Date.now() + 5000);
      const removed = await this.db
        .prepare("DELETE FROM visits WHERE id=? RETURNING id")
        .bind(id)
        .first();
      if (removed) this.ctx.waitUntil(coordination(this.db, this.channels).flush());
    }
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.deleteAlarm();
  }
  async end(reason: Reason) {
    await this.ctx.blockConcurrencyWhile(() => this.stop(reason));
  }
  // Serialize upgrades, RPC notifications, alarms and frames across every
  // D1 await. Re-read object storage after hibernation, never client state.
  private async run<T>(work: (m: Match | undefined) => Promise<T>, failure: T) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const m = this.match;
      const ending = this.ctx.storage.kv.get<{ id: string; reason: Reason }>("ending");
      if (ending) {
        await this.stop(ending.reason, ending.id);
        return failure;
      }
      if (m && !(Date.now() < deadline(m))) {
        await this.stop("expired");
        return failure;
      }
      if (!m && this.ctx.getWebSockets().length) {
        await this.stop("unavailable", attachment(this.ctx.getWebSockets()[0]).id);
        return failure;
      }
      try {
        return await work(m);
      } catch {
        await this.stop("unavailable");
        return failure;
      }
    });
  }
  private async view(id: string, d: Device) {
    return visits(this.db, d.actor, d.session, this.art).scene(id);
  }
  private async renew(m: Match, joining?: string) {
    const prior = deadline(m);
    const connected = Object.values(m.seats).filter((s) => !m.paused[s.role]);
    const devices = new Set(this.sockets().map((ws) => attachment(ws).device));
    for (const s of connected) {
      if (!devices.has(s.device) && s.device !== joining) return false;
      const until = await this.verify(s, "visit");
      if (!until) return false;
      s.until = until;
    }
    const fresh = await this.view(m.id, connected[0]);
    if (!fresh || Date.now() >= prior) return false;
    m.view = fresh;
    m.renewAt = Date.now() + 15000;
    return Date.now() < deadline(m);
  }
  private async publish(m: Match, wave?: Role) {
    const until = deadline(m);
    if (Date.now() >= until) return this.stop("expired");
    m.seq++;
    this.ctx.storage.kv.put("match", m);
    await this.ctx.storage.setAlarm(
      Object.keys(m.paused).length ? until : Math.min(until, m.renewAt),
    );
    if (Date.now() >= until) return this.stop("expired");
    const sockets = this.sockets();
    const players = roles.map((role) => ({
      role,
      ...m.game.players[role],
      connected: sockets.some((ws) => attachment(ws).role === role),
    }));
    for (const ws of sockets) {
      const { role } = attachment(ws);
      if (wave) ws.send(JSON.stringify({ type: "wave", role: wave }));
      ws.send(
        JSON.stringify({
          type: "snapshot",
          seq: m.seq,
          role,
          ...m.view,
          lease_expires_at: new Date(until).toISOString(),
          players,
          board: board(m.game, role),
        }),
      );
    }
  }
  async refresh() {
    await this.run(async (m) => {
      if (!m) return;
      if (!this.sockets().length) {
        if (Object.keys(m.paused).length !== Object.keys(m.seats).length)
          return this.stop("unavailable");
        await this.ctx.storage.setAlarm(deadline(m));
        return;
      }
      if (!(await this.renew(m))) return this.stop("unavailable");
      await this.publish(m);
    }, undefined);
  }
  override async alarm() {
    await this.refresh();
  }
  override async fetch(req: Request) {
    const d = read(req);
    return this.run(
      async (m) => {
        const row = await admission(this.db, d.id, d.actor, d.session);
        if (!row) {
          // The Worker already verified this participant before forwarding.
          if (m) await this.stop("unavailable");
          return missing();
        }
        const { role, activity } = row;
        if (m?.seats[role] && !m.paused[role]) return deny("seat_taken", 409);
        const prior = m ? deadline(m) : Infinity;
        const until = await this.verify(d, "visit");
        const view = await this.view(d.id, d);
        if (
          !until ||
          !view ||
          Date.now() >= Math.min(prior, until, Date.parse(view.lease_expires_at))
        ) {
          if (m) await this.stop(Date.now() >= prior ? "expired" : "unavailable");
          return missing();
        }
        if (!m) {
          const marker = await this.db
            .prepare(`INSERT INTO live_visits SELECT id FROM current_visits WHERE id=? AND state='active' AND mode!='offline'
 ON CONFLICT DO NOTHING RETURNING id`)
            .bind(d.id)
            .first();
          if (!marker) {
            await this.stop("unavailable", d.id);
            return missing();
          }
          m = { id: d.id, game: start(activity), seq: 0, renewAt: 0, seats: {}, paused: {}, view };
        }
        const last = m.seats[role];
        const seat = { ...d, role, until, count: last?.count ?? 0, window: last?.window ?? 0 };
        m.seats[role] = seat;
        delete m.paused[role];
        if (!(await this.renew(m, d.device)) || Date.now() >= prior) {
          await this.stop("unavailable", d.id);
          return missing();
        }
        const response = this.open(seat);
        await this.publish(m);
        return response;
      },
      deny("social_unavailable", 503),
    );
  }
  override async webSocketMessage(ws: WebSocket, frame: string | ArrayBuffer) {
    await this.run(async (m) => {
      const { role, device } = attachment(ws);
      const seat = m?.seats[role];
      if (
        !m ||
        !seat ||
        seat.device !== device ||
        m.paused[role] ||
        ws.readyState !== WebSocket.OPEN
      )
        return;
      if (Date.now() >= seat.window) {
        seat.count = 0;
        seat.window = Date.now() + 1000;
      }
      if (++seat.count > 20) return this.stop("unavailable");
      this.ctx.storage.kv.put("match", m);
      const { action, id } = parseFrame(frame);
      const reply = (data: object) => ws.send(JSON.stringify({ ...data, operation_id: id }));
      const reject = (error: string) => reply({ type: "error", error });
      if (!action) return reject("validation_failed");
      const key = role + ":" + id;
      const previous = this.ctx.storage.kv.get<{ action: string; seq: number }>(key);
      const content = JSON.stringify(action);
      if (previous || action.type === "turn" || action.type === "share") {
        const fresh = await this.view(m.id, seat);
        if (!fresh) return this.stop("unavailable");
        if (Date.now() >= deadline(m)) return this.stop("expired");
        m.view = fresh;
        if (Date.now() >= deadline(m)) return this.stop("expired");
      }
      if (previous)
        return previous.action === content
          ? reply({ type: "ack", seq: previous.seq })
          : reject("operation_conflict");
      if (this.sockets().length !== 2 || Object.keys(m.paused).length)
        return reject("action_unavailable");
      if (!play(m.game, role, action)) return reject("action_unavailable");
      // BAC-250 must commit both decisions before announcing a solution.
      if (m.game.puzzle?.solved) return reject("action_unavailable");
      this.ctx.storage.kv.put(key, { action: content, seq: m.seq + 1 });
      await this.publish(m, action.type === "wave" ? role : undefined);
      if (ws.readyState === WebSocket.OPEN && Date.now() < deadline(m))
        reply({ type: "ack", seq: m.seq });
    }, undefined);
  }
  override async webSocketClose(ws: WebSocket) {
    // A closing socket can already be missing from getWebSockets(), even
    // when the deadline check below terminates the whole visit.
    const d = attachment(ws);
    this.drop(d);
    close(ws);
    await this.run(async (m) => {
      if (!m || m.seats[d.role]?.device !== d.device || m.paused[d.role]) return;
      m.paused[d.role] = Math.min(Date.now() + 30000, deadline(m));
      await this.publish(m);
    }, undefined);
  }
  override async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws);
  }
}
