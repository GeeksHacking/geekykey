import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import {
  availableModules,
  changeModule,
  lockModules,
  type ModuleSettings,
} from "./module-settings.ts";
import type { EventModule } from "../event-modules.ts";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import type { Db } from "../db/pool.ts";
import { log } from "../lib/log.ts";
import { jsonBody, queryParams } from "../lib/validate.ts";
import { setChallenge, setConnectAcross } from "./event-settings.ts";
import type { ConnectionsGame } from "./connections.ts";
import type { GameOnStations } from "./games.ts";
import {
  requireRole,
  requireSession,
  type SessionEnv,
  type SessionOptions,
} from "./session-auth.ts";
import {
  CHALLENGES,
  CONNECT_ACROSS,
  PASSPORT_GAME_ID,
  passportStations,
  STORED_TAP_STATUSES,
  stations,
  taps,
} from "./schema.ts";
import { exportTapsCsv } from "./export.ts";
import { adminGroupRoutes } from "./group-routes.ts";
import type { Shuffle } from "./groups.ts";
import { optionalOrganizerText, organizerText } from "./organizer-text.ts";
import { runsThePassport } from "./stamp-slots.ts";
import { type BoardStation, loadBoardStation, loadStationBoard } from "./station-board.ts";
import { generateStationKey, hashStationKey } from "./station-keys.ts";
import { type EventStats, loadStats } from "./stats.ts";
import { type LoggedTap, loadTapLog } from "./tap-log.ts";
import { TapPipeline } from "./tap-pipeline.ts";

export interface AdminRouteDeps {
  settings?: ModuleSettings;
  modules?: readonly EventModule[];
  session: SessionOptions;
  /** The games this event runs, which judge a QR fallback tap as they judge a station's. */
  games: readonly GameOnStations[];
  /** The event's connections game, for the groups each group has reached, or null for none. */
  connections: ConnectionsGame | null;
  /** The clock the station board tells online stations by, and a QR fallback tap is received by. */
  now?: () => Date;
  /** For the groups' Allocate, at random unless given. */
  shuffle?: Shuffle;
  /**
   * Resets every participant, keeping the users given (BAC-202). src/app.ts hands it in, since it
   * empties every game's tables, which the base doesn't import.
   */
  resetParticipants: (db: Db, keep: ReadonlySet<string>) => Promise<{ participants: number }>;
}

/** Which challenge a new connection plays (BAC-161, agreement 0.14). */
const connectionChallengeSchema = z.object({ challenge: z.enum(CHALLENGES) });

/** The reset's body (BAC-202): the confirmation, so a stray request resets nobody. */
const resetParticipantsSchema = z.object({ confirm: z.literal("reset") });

/** A new station's label, the device's name. */
const createStationSchema = z.object({ label: organizerText("label") });

/**
 * A station's booth (9.1, 9.12): a blank or null one is none. Nullable, not
 * nullish like optionalOrganizerText, so a booth 9.1 leaves out stays
 * undefined and keeps the station's.
 */
const boothText = organizerText("booth", { blankAllowed: true })
  .nullable()
  .transform((text) => text || null);

/** The longest link to a group's page, in Unicode code points (the API agreement's 9.1). */
const LINK_MAX = 300;

/**
 * A URL a browser opens over https:, written with its `//`. A browser reads
 * `https:example.com` on our own https: page as a path on our own site.
 */
const httpsUrl = z.url({ protocol: /^https$/ }).regex(/^https:\/\//i);

/**
 * The group's page (9.1): trimmed, then a blank or missing one is none, and
 * any other must be an https: URL of at most 300 code points, kept as typed.
 */
const linkText = z
  .string()
  .trim()
  .refine(
    (text) => text === "" || ([...text].length <= LINK_MAX && httpsUrl.safeParse(text).success),
    `link must be an https: URL of at most ${LINK_MAX} characters`,
  )
  .nullish()
  .transform((text) => text || null);

/**
 * A station's passport settings. A blank or missing location or link is none,
 * and missing points are 1, so a PUT always sets all four. Points fit the
 * `int` column. The booth is the station's, and a missing one leaves it as it is.
 */
const passportSchema = z.object({
  name: organizerText("name"),
  location: optionalOrganizerText("location"),
  booth: boothText.optional(),
  points: z.int32().min(0).default(1),
  link: linkText,
});

/** A station's booth (9.12), which is never left out. */
const boothSchema = z.object({ booth: boothText });

/** A station as the station board lists it (the API agreement's 9.2). */
function stationBody(station: BoardStation) {
  return {
    id: station.id,
    label: station.label,
    created_at: station.createdAt,
    disabled_at: station.disabledAt,
    game: station.game,
    // A game no longer fixes, so always false, kept for one version so the screens don't break
    // (BAC-183, agreement 0.14, 9.2).
    game_fixed: false,
    booth: station.booth,
    passport: station.passport && {
      name: station.passport.name,
      location: station.passport.location,
      // The station's booth, kept in the passport because fields are never removed (9.2).
      booth: station.booth,
      points: station.passport.points,
      link: station.passport.link,
      added_at: station.passport.addedAt,
    },
    last_seen_at: station.lastSeenAt,
    online: station.online,
    firmware_version: station.firmwareVersion,
    buffered_taps: station.bufferedTaps,
    reader_ok: station.readerOk,
    last_tap_at: station.lastTapAt,
  };
}

/** Which taps the scan log lists (9.3). Unknown query parameters are ignored. */
const tapLogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  // At least 1, as every tap ID is, so an empty `before_id=`, which coerces to 0, fails too.
  before_id: z.coerce.number().int().min(1).optional(),
  station_id: z.string().optional(),
  status: z.enum(STORED_TAP_STATUSES).optional(),
});

/**
 * A QR fallback tap (9.4): the station it's logged at, and whose it is. The
 * user ID is checked as a station tap's is (packages/handoff), once trimmed,
 * since an organizer may type it.
 */
const fallbackTapSchema = z.object({
  station_id: z.string(),
  user_id: z.string().trim().min(1).max(128),
});

/** A tap as the scan log lists it (the API agreement's 9.3). */
function tapBody(tap: LoggedTap) {
  return {
    id: tap.id,
    client_tap_id: tap.clientTapId,
    station: { id: tap.stationId, name: tap.stationName },
    user: { id: tap.userId, display_name: tap.displayName },
    status: tap.status,
    source: tap.source,
    tapped_at: tap.tappedAt,
    received_at: tap.receivedAt,
  };
}

/** The organizers' totals as the summary reads them (the API agreement's 9.5). */
function statsBody(stats: EventStats) {
  return {
    total_taps: stats.totalTaps,
    accepted_taps: stats.acceptedTaps,
    unique_participants: stats.uniqueParticipants,
    stations: stats.stations.map((station) => ({
      station_id: station.stationId,
      name: station.name,
      accepted_taps: station.acceptedTaps,
      unique_participants: station.uniqueParticipants,
    })),
  };
}

/**
 * Mounted at /api/v1/admin: the organizer endpoints (the API agreement's
 * section 9). Nobody signed in gets `unauthenticated`, and anyone not on the
 * organizer list gets `forbidden`.
 */
export function adminRoutes({
  settings,
  modules,
  session,
  games,
  connections,
  now = () => new Date(),
  shuffle,
  resetParticipants,
}: AdminRouteDeps) {
  const app = new Hono<AppEnv & SessionEnv>();
  app.use(requireSession(session), requireRole("organizer"));

  const invalidModule = (message: string) => ({
    error: "validation_failed",
    issues: [{ path: ["module"], message }],
  });
  if (settings) {
    app.put(
      "/modules",
      jsonBody(z.strictObject({ module: z.string(), enabled: z.boolean() })),
      async (c) => {
        const { module, enabled } = c.req.valid("json");
        const problem = await changeModule(c.var.db, settings, module, enabled);
        if (problem) return c.json(invalidModule(problem), 400);
        return c.body(null, 204);
      },
    );
  }

  if (modules && !modules.includes("networking"))
    app.use("/connections/*", async (c) => c.notFound());
  if (modules && !modules.includes("phrase")) app.use("/groups/phrase", async (c) => c.notFound());
  if (!modules || modules.includes("groups"))
    app.route(
      "/groups",
      adminGroupRoutes({
        networking: modules?.includes("networking"),
        phraseEnabled: modules?.includes("phrase"),
        organizers: session.organizers,
        connections,
        now,
        shuffle,
      }),
    );

  // The Groups screen's switch: whether a connection needs different token kinds or different
  // groups. Each tap is judged by the setting at that tap, and connections already made stay.
  const connectionRuleSchema = z.object({
    connect_across:
      modules && !modules.includes("groups") ? z.literal("token_kinds") : z.enum(CONNECT_ACROSS),
  });
  app.put("/connections/rule", jsonBody(connectionRuleSchema), async (c) => {
    const { connect_across } = c.req.valid("json");
    if (settings) {
      const saved = await c.var.db.transaction(async (tx) => {
        const { enabled } = await lockModules(tx, settings);
        if (
          !enabled.includes("networking") ||
          (connect_across === "groups" && !enabled.includes("groups"))
        )
          return false;
        await setConnectAcross(tx, connect_across);
        return true;
      });
      if (!saved) return c.json(invalidModule("Refresh the page. The event modules changed."), 400);
    } else await setConnectAcross(c.var.db, connect_across);
    log("connection_rule_changed", { user_id: c.var.user.id, connect_across });
    return c.json({ connect_across });
  });

  // The Groups screen's choice of challenge: at random, or always the dice or the reaction test.
  // Each connection plays what the setting says when it's made, and connections already made keep theirs.
  app.put("/connections/challenge", jsonBody(connectionChallengeSchema), async (c) => {
    const { challenge } = c.req.valid("json");
    await setChallenge(c.var.db, challenge);
    log("connection_challenge_changed", { user_id: c.var.user.id, challenge });
    return c.json({ challenge });
  });

  // The Groups screen's reset of every participant (BAC-202): their accounts, taps, answers,
  // connections, requests, places in groups and game records go. The organizers and the map
  // screens keep their accounts. All token claims stay.
  app.post("/participants/reset", jsonBody(resetParticipantsSchema), async (c) => {
    const keep = new Set([...session.organizers, ...session.mapScreens]);
    const { participants } = await resetParticipants(c.var.db, keep);
    log("participants_reset", { user_id: c.var.user.id, participants });
    return c.json({ participants });
  });

  /** The games organizers choose a station's from, in the settings' order (9.2). */
  const gameChoices = games.flatMap((onStations) =>
    onStations.stations === "chosen" ? [{ id: onStations.game.id, name: onStations.name }] : [],
  );
  /** Whether organizers can choose the passport, so 9.1 may give it to a station with no game. */
  const offersThePassport = gameChoices.some((choice) => choice.id === PASSPORT_GAME_ID);
  /** A station's game (9.11): one of gameChoices by its ID, or null for none. Never left out. */
  const gameSchema = z.object({
    game: z
      .string()
      .nullable()
      .refine(
        (game) => game === null || gameChoices.some((choice) => choice.id === game),
        `game must be null or one of: ${gameChoices.map((choice) => choice.id).join(", ")}`,
      ),
  });

  /** The answer that issues a station's key (9.7, 9.8): the station as the board lists it, and the key. */
  const withKey = async (db: Db, stationId: string, key: string) => {
    const station = await loadBoardStation(db, now(), stationId);
    return { station: stationBody(station!), api_key: key };
  };

  // The station board, polled every 10 to 15 seconds (9.2), with the games organizers choose from.
  app.get("/stations", async (c) => {
    const board = await loadStationBoard(c.var.db, now());
    const available = settings ? availableModules(settings) : [];
    return c.json({
      ...(available.length && {
        modules: available.map((id) => ({ id, enabled: modules?.includes(id) ?? false })),
      }),
      games: gameChoices,
      stations: board.map(stationBody),
    });
  });

  // The scan log, newest first (9.3).
  app.get("/taps", queryParams(tapLogQuerySchema), async (c) => {
    const { limit, before_id, station_id, status } = c.req.valid("query");
    const page = await loadTapLog(c.var.db, {
      limit,
      beforeId: before_id,
      stationId: station_id,
      status,
    });
    return c.json({ taps: page.taps.map(tapBody), next_before_id: page.nextBeforeId });
  });

  // The QR fallback (9.4): an organizer logs a tap at a station for a
  // participant. It goes through the station taps' pipeline, so the cooldown
  // and the games treat it the same, with a client_tap_id of its own. Only a
  // stamp slot takes one, so the passport counts it or holds it back. It is
  // stored as no_game only if an organizer changes the station's game between
  // this check and the pipeline's lock, which can happen only before the
  // station's first counted tap (9.11).
  app.post("/taps", jsonBody(fallbackTapSchema), async (c) => {
    const { station_id, user_id } = c.req.valid("json");
    const { db, config } = c.var;
    const [inPassport] = await db
      .select({ stationId: passportStations.stationId })
      .from(passportStations)
      .innerJoin(stations, and(eq(stations.id, passportStations.stationId), runsThePassport))
      .where(eq(passportStations.stationId, station_id));
    if (!inPassport) return c.json({ error: "not_found" }, 404);
    const clientTapId = crypto.randomUUID();
    const pipeline = new TapPipeline(db, {
      cooldownSeconds: config.tapCooldownSeconds,
      games,
      now,
    });
    const [result] = await pipeline.ingest(
      station_id,
      [{ clientTapId, userId: user_id, tappedAt: null }],
      "qr_fallback",
    );
    // The tap's ID, which the pipeline doesn't give back. The pipeline has committed, so the
    // row is there.
    const [stored] = await db
      .select({ id: taps.id })
      .from(taps)
      .where(and(eq(taps.stationId, station_id), eq(taps.clientTapId, clientTapId)));
    log("qr_fallback_logged", {
      user_id: c.var.user.id,
      station_id,
      client_tap_id: clientTapId,
    });
    return c.json({ result: { id: stored!.id, status: result!.status } }, 201);
  });

  // The organizers' totals (9.5).
  app.get("/stats", async (c) => c.json(statsBody(await loadStats(c.var.db))));

  // The stored taps as a file (the API agreement's 9.6).
  app.get("/export.csv", async (c) => {
    const csv = await exportTapsCsv(c.var.db);
    return c.body(csv, 200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="geekykey-taps.csv"',
    });
  });

  // Creating a station (9.7). Its key is in this answer and nowhere else: only its hash is stored.
  app.post("/stations", jsonBody(createStationSchema), async (c) => {
    const { label } = c.req.valid("json");
    const id = crypto.randomUUID();
    const key = generateStationKey();
    await c.var.db.insert(stations).values({ id, label, apiKeyHash: await hashStationKey(key) });
    log("station_created", { user_id: c.var.user.id, station_id: id });
    return c.json(await withKey(c.var.db, id, key), 201);
  });

  // Replacing a station's key (9.8). Its ID, passport settings, stamps and
  // disabled_at stay; the GeekyKey Service drops the old key at its next refresh.
  app.post("/stations/:id/key", async (c) => {
    const id = c.req.param("id");
    const key = generateStationKey();
    const [result] = await c.var.db
      .update(stations)
      .set({ apiKeyHash: await hashStationKey(key) })
      .where(eq(stations.id, id));
    if (result.affectedRows === 0) return c.json({ error: "not_found" }, 404);
    log("station_key_replaced", { user_id: c.var.user.id, station_id: id });
    return c.json(await withKey(c.var.db, id, key));
  });

  // Disabling or enabling a station (9.9). Only a station in the other state
  // changes, so doing either twice keeps the first disabled_at and writes no
  // second log line. The GeekyKey Service refuses a disabled station's key, or
  // accepts an enabled one's again, at its next refresh of the registered stations.
  app.post("/stations/:id/:change{disable|enable}", async (c) => {
    const { id, change } = c.req.param();
    const disabling = change === "disable";
    const [result] = await c.var.db
      .update(stations)
      .set({ disabledAt: disabling ? now().toISOString() : null })
      .where(
        and(
          eq(stations.id, id),
          disabling ? isNull(stations.disabledAt) : isNotNull(stations.disabledAt),
        ),
      );
    if (result.affectedRows > 0) {
      log(disabling ? "station_disabled" : "station_enabled", {
        user_id: c.var.user.id,
        station_id: id,
      });
    }
    const station = await loadBoardStation(c.var.db, now(), id);
    if (!station) return c.json({ error: "not_found" }, 404);
    return c.json({ station: stationBody(station) });
  });

  // Setting the game a station runs, or none (9.11), at any time: each tap
  // records the game that judged it, so another game's taps never count for
  // the new one (BAC-183). The station's row is locked, as the tap pipeline
  // locks it, so a tap can't be judged by one game while the station changes
  // to another. The same game again changes nothing and writes no log line.
  app.put("/stations/:id/game", jsonBody(gameSchema), async (c) => {
    const id = c.req.param("id");
    const { game } = c.req.valid("json");
    const outcome = await c.var.db.transaction(async (tx) => {
      if (settings && game && game !== PASSPORT_GAME_ID) {
        const { enabled } = await lockModules(tx, settings);
        if (!enabled.some((id) => game === id)) return "disabled";
      }
      const [station] = await tx
        .select({ game: stations.game })
        .from(stations)
        .where(eq(stations.id, id))
        .for("update");
      if (!station) return "not_found";
      if (station.game === game) return "unchanged";
      await tx.update(stations).set({ game }).where(eq(stations.id, id));
      return "changed";
    });
    if (outcome === "disabled") return c.json(invalidModule("Choose an enabled game."), 400);
    if (outcome === "not_found") return c.json({ error: "not_found" }, 404);
    // Once the transaction has committed, as 9.1's lines are.
    if (outcome === "changed") {
      log("station_game_changed", { user_id: c.var.user.id, station_id: id, game });
    }
    const station = await loadBoardStation(c.var.db, now(), id);
    return c.json({ station: stationBody(station!) });
  });

  // Setting the booth a station stands at, or none (9.12), at any time and
  // whatever game it runs. Only a different booth changes the row, so the
  // same booth again writes no log line.
  app.put("/stations/:id/booth", jsonBody(boothSchema), async (c) => {
    const id = c.req.param("id");
    const { booth } = c.req.valid("json");
    const [result] = await c.var.db
      .update(stations)
      .set({ booth })
      // <=> is equality that counts two nulls as equal.
      .where(and(eq(stations.id, id), sql`not (${stations.booth} <=> ${booth})`));
    if (result.affectedRows > 0) {
      log("station_booth_changed", { user_id: c.var.user.id, station_id: id });
    }
    const station = await loadBoardStation(c.var.db, now(), id);
    if (!station) return c.json({ error: "not_found" }, 404);
    return c.json({ station: stationBody(station) });
  });

  // Adding a station to the passport, or changing its settings (9.1). A
  // station added takes the last stamp slot, since slots follow added_at, and
  // a change keeps added_at, so it never moves. A save that changes nothing
  // writes no log line, as a repeated disable doesn't.
  app.put("/stations/:id/passport", jsonBody(passportSchema), async (c) => {
    const id = c.req.param("id");
    const { name, location, booth, points, link } = c.req.valid("json");
    const saved = await c.var.db.transaction(async (tx) => {
      // The station's row, locked, so two organizers saving at once take turns
      // and the second changes what the first added.
      const [station] = await tx
        .select({ game: stations.game, booth: stations.booth })
        .from(stations)
        .where(eq(stations.id, id))
        .for("update");
      if (!station) return null;
      // The booth is the station's (9.12), so a save that leaves it out keeps it.
      const boothChanged = booth !== undefined && booth !== station.booth;
      if (boothChanged) {
        await tx.update(stations).set({ booth }).where(eq(stations.id, id));
      }
      const savedBooth = booth === undefined ? station.booth : booth;
      // A station with no game runs the passport from now on, so its next taps
      // count, unless this event doesn't run the passport. Any other game stays.
      const givenThePassport = offersThePassport && station.game === null;
      if (givenThePassport) {
        await tx.update(stations).set({ game: PASSPORT_GAME_ID }).where(eq(stations.id, id));
      }
      const [current] = await tx
        .select({
          name: passportStations.name,
          location: passportStations.location,
          points: passportStations.points,
          link: passportStations.link,
          addedAt: passportStations.addedAt,
        })
        .from(passportStations)
        .where(eq(passportStations.stationId, id))
        // To see the latest settings once the lock is held, as the tap pipeline's reads do.
        .for("update");
      if (current) {
        const same =
          current.name === name &&
          current.location === location &&
          current.points === points &&
          current.link === link;
        if (!same) {
          await tx
            .update(passportStations)
            .set({ name, location, points, link })
            .where(eq(passportStations.stationId, id));
        }
        return {
          added: false,
          changed: !same,
          givenThePassport,
          boothChanged,
          booth: savedBooth,
          addedAt: current.addedAt,
        };
      }
      const addedAt = now().toISOString();
      await tx
        .insert(passportStations)
        .values({ stationId: id, name, location, points, link, addedAt });
      return {
        added: true,
        changed: true,
        givenThePassport,
        boothChanged,
        booth: savedBooth,
        addedAt,
      };
    });
    if (!saved) return c.json({ error: "not_found" }, 404);
    // Once the transaction has committed, so a line never names a change that was rolled back.
    if (saved.changed) {
      log(saved.added ? "station_added_to_passport" : "station_passport_changed", {
        user_id: c.var.user.id,
        station_id: id,
      });
    }
    // The same line 9.11 writes, so every change of game is in the logs.
    if (saved.givenThePassport) {
      log("station_game_changed", {
        user_id: c.var.user.id,
        station_id: id,
        game: PASSPORT_GAME_ID,
      });
    }
    // And the line 9.12 writes, for a change of the station's booth.
    if (saved.boothChanged) {
      log("station_booth_changed", { user_id: c.var.user.id, station_id: id });
    }
    return c.json(
      {
        passport: {
          station_id: id,
          name,
          location,
          booth: saved.booth,
          points,
          link,
          added_at: saved.addedAt,
        },
      },
      saved.added ? 201 : 200,
    );
  });

  return app;
}
