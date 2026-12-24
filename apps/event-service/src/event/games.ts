import type { Countdown } from "@geekshacking/handoff";
import type { AnswersGame } from "./answers.ts";
import type { Db } from "../db/pool.ts";
import type { ConnectionsGame, ReadyToConnect } from "./connections.ts";
import type { StationMessages } from "./station-messages.ts";

/**
 * The interface every game is behind. The base stores the taps, and runs no
 * game itself: src/app.ts hands the pipeline the games this event's settings
 * run (src/showcase/games.ts), and each game lives in a folder of its own
 * under src/games/. Organizers choose the game each station runs from the
 * event's list, and the base stores the game's ID on the station. The only
 * game it knows by name is the passport, whose tables are still the base's
 * (schema.ts, at PASSPORT_GAME_ID).
 */

/**
 * The database inside a transaction: one ingest's, with the station's row
 * locked, or a route's, such as PATCH /api/v1/me's.
 */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * What a game makes of one tap: it counted it, it held it back, or the tap
 * isn't one it counts. The pipeline combines every game's (spec section
 * 3.7): `accepted` if any game counted the tap, otherwise `cooldown` if one
 * held it back, otherwise `no_game`.
 */
export type GameStatus = "accepted" | "cooldown" | "no_game";

/** A tap that isn't a replay, as the games see it. */
export interface GameTap {
  clientTapId: string;
  userId: string;
  /** The station's time for the tap, or null when it sent none or one too far off to trust. */
  tappedAt: string | null;
  /** `tappedAt` when there is one, else when the tap arrived. The cooldown goes by it. */
  effectiveAt: string;
}

export interface GameContext {
  stationId: string;
  /** When the ingest began, which every tap it stores is received at. */
  now: Date;
  /**
   * The ingest's transaction. The station's row is locked, so the station's
   * ingests take turns, and the taps are written in it after every game has
   * judged them. A game reads with `FOR UPDATE`, as the pipeline does, to see
   * the latest rows (tap-pipeline.ts says why, at #lockStation), and writes
   * its own record of what it counted here, so the record is stored with the
   * taps or not at all.
   */
  tx: Tx;
  /**
   * The base's cooldown, for a game that uses it: for each of `taps`, whether
   * the same user has a tap this game accepted at this station, stored or
   * earlier in `taps`, inside the cooldown on either side of it. Another
   * game's taps there never hold one back (the API agreement's 6.1 and
   * section 4). Taps are taken in the order they happened, so a station's
   * saved taps are judged by when they were made, not when they arrived.
   */
  cooldown(taps: readonly GameTap[]): Promise<boolean[]>;
  /**
   * Starts work only after the ingest commits. Station messages run without awaiting them
   * in the tap answer (11.12); bounded wake registration uses beforeReply to keep CPU until
   * it finishes (11.13). A rolled-back ingest runs none of its callbacks.
   * Delivery may fail or be dropped, so a game must not depend on the result.
   */
  afterCommit(work: () => Promise<unknown>, options?: { beforeReply: boolean }): void;
}

/** A tap a game counted or held back, with the status it was stored with. */
export interface JudgedTap extends GameTap {
  status: "accepted" | "cooldown";
}

/**
 * What a station shows after one tap, from its game (the API agreement's
 * 6.1): one or two lines, each a row of its 16x2 screen, so up to 16
 * printable ASCII characters, and whether the tap finished the game, which
 * the station plays its own tune for. A game can also give a countdown,
 * which a station that knows it shows in place of the lines, counting down
 * to a moment the game sets (BAC-181).
 */
export interface StationText {
  lines: string[];
  complete: boolean;
  countdown?: Countdown;
}

export interface Game {
  /** A station's `game` when it runs this one (the API agreement's 9.11), and the game in errors. */
  id: string;
  /**
   * Judges one station's taps from one request, and returns a status for
   * each, in the same order.
   */
  judge(taps: readonly GameTap[], context: GameContext): Promise<GameStatus[]>;
  /**
   * What the station shows for each of `taps`, in the same order, or null
   * for a tap it shows nothing for. Optional: a game without it gives the
   * station none, which then shows its own text for the status. Called only
   * on a station's own game, for the taps from a station that a game counted
   * or held back, once they're written in the same transaction, so a tap's
   * lines can count the tap itself.
   */
  lines?(taps: readonly JudgedTap[], context: GameContext): Promise<(StationText | null)[]>;
  /**
   * What a station running this game shows between taps, its idle screen:
   * one or two lines with the rules of StationText's. The registered
   * stations give them to the GeekyKey Service, which gives them to the
   * station in the heartbeat's answer (the API agreement's 6.2 and 11.1,
   * BAC-181). Optional: a station whose game has none keeps its own.
   */
  idleLines?: readonly string[];
}

/**
 * What a game may be built with, before any taps arrive: the shared sender of station messages
 * (BAC-184), and the event's connections game, with its setup check, for a game whose taps send
 * connection requests, as the open seat's do (BAC-190).
 */
export interface GameDeps {
  db: Db;
  now: () => Date;
  answers: AnswersGame | null;
  stationMessages: StationMessages;
  /** The event's connections game, or null for an event without one. */
  connections: ConnectionsGame | null;
  /** Whether a user has finished setup (the API agreement's 11.10), as the meetings judge it. */
  isReady: ReadyToConnect;
}

/**
 * One game this event runs, and the stations it runs on: those organizers
 * give it, one game to a station, or every station. Only a game organizers
 * choose has a name for them.
 */
export type GameOnStations =
  | {
      game: Game;
      stations: "chosen";
      /** What organizers see in the list of games (9.2), such as "Passport". */
      name: string;
    }
  | {
      game: Game;
      /**
       * Every station, whatever game organizers gave it, for a game that
       * watches them all, such as Find Gatsby's crew check-in would.
       */
      stations: "all";
    };

/** Whether `onStations` judges the taps at a station that runs `stationGame`, or no game when null. */
export function runsAt(onStations: GameOnStations, stationGame: string | null): boolean {
  return onStations.stations === "all" || onStations.game.id === stationGame;
}

/**
 * The status a tap is stored with, from every game's, and the game it records
 * (the API agreement's section 4, "Games"): the first that counted it,
 * otherwise the first that held it back, otherwise none, for `no_game`.
 */
export function combinedStatus(byGame: readonly { gameId: string; status: GameStatus }[]): {
  status: GameStatus;
  game: string | null;
} {
  for (const status of ["accepted", "cooldown"] as const) {
    const judged = byGame.find((judgement) => judgement.status === status);
    if (judged) return { status, game: judged.gameId };
  }
  return { status: "no_game", game: null };
}
