import { LINE_LENGTH } from "@geekshacking/handoff";
import { and, eq, inArray, ne } from "drizzle-orm";
import { forTheScreen, greetingNames } from "../../event/display-names.ts";
import type { Game, JudgedTap, StationText, Tx } from "../../event/games.ts";
import { type NextStop, nextStop, quietestFirst } from "../../event/next-stop.ts";
import { PASSPORT_GAME_ID, passportStations, stations, taps } from "../../event/schema.ts";
import { countedByThePassport, runsThePassport } from "../../event/stamp-slots.ts";

/**
 * The passport: a participant collects a stamp at each station that runs it
 * and has passport settings, worth that station's points. It counts a tap at
 * one of its stations unless the cooldown holds it back. Its record of what
 * it counted is the accepted taps that record it as their game, so it writes
 * nothing of its own, and a tap another game counted at the same station
 * never earns a stamp, before or after the station's game changes (BAC-183).
 *
 * Organizers choose the stations it runs on, and its settings are their data
 * too, in `passport_stations`. A station that runs it with no settings yet
 * isn't one of its stamp slots, so it checks them itself.
 *
 * After each tap it counted or held back, the station shows the participant's
 * progress, by name when they have one, and their next stop, such as
 * `Alex: 3 of 6` and `Next: B3`. With no next stop it says what happened
 * instead, `Tap counted!` or `Already counted`. The tap that earns the last
 * stamp says `All 6 done!`, and finishes the game.
 */
export const passport: Game = {
  id: PASSPORT_GAME_ID,
  // The idle screen of a passport station (the API agreement's 6.2 and 11.1, BAC-181). The
  // wording can change.
  idleLines: ["Passport", "Tap your token"],
  async judge(taps, { stationId, tx, cooldown }) {
    const [settings] = await tx
      .select({ stationId: passportStations.stationId })
      .from(passportStations)
      .where(eq(passportStations.stationId, stationId))
      .limit(1)
      // To see the latest settings, as the pipeline's reads do.
      .for("update");
    if (settings === undefined) return taps.map(() => "no_game");
    const heldBack = await cooldown(taps);
    return heldBack.map((held) => (held ? "cooldown" : "accepted"));
  },

  async lines(judged, { stationId, now, tx }) {
    // A tap judged here means the station is a stamp slot, and the participant has its stamp:
    // one they had, which held the tap back or which it counted again, or one it just earned.
    const userIds = [...new Set(judged.map((tap) => tap.userId))];
    const { slots, elsewhere } = await stampsElsewhere(tx, stationId, userIds);
    const finishing = await newStamps(tx, stationId, judged);
    const names = await greetingNames(tx, userIds);
    const quietest = await quietestFirst(tx, now);

    return judged.map((tap): StationText => {
      const stamped = new Set([stationId, ...(elsewhere.get(tap.userId) ?? [])]);
      const complete = finishing.has(tap.clientTapId) && stamped.size === slots;
      return {
        lines: [
          progressLine(names.get(tap.userId), stamped.size, slots),
          complete
            ? `All ${slots} done!`
            : (nextStopLine(nextStop(quietest, stamped)) ??
              (tap.status === "accepted" ? "Tap counted!" : "Already counted")),
        ],
        complete,
      };
    });
  },
};

/**
 * How many stamp slots there are, and the ones other than `stationId` that
 * each of `userIds` has the stamp of, in one read.
 *
 * Not a locking read, unlike the pipeline's: it would lock every stamp slot's
 * station row, so each passport station's taps would wait for every other's.
 * So it sees the other stations as they were when the ingest began, which
 * misses only a stamp the same participant earned at another station in that
 * moment. The pipeline's lock keeps this station's own taps up to date, and
 * they're counted apart.
 */
async function stampsElsewhere(tx: Tx, stationId: string, userIds: readonly string[]) {
  const rows = await tx
    .selectDistinct({ slot: passportStations.stationId, userId: taps.userId })
    .from(passportStations)
    .innerJoin(stations, and(eq(stations.id, passportStations.stationId), runsThePassport))
    .leftJoin(
      taps,
      and(
        eq(taps.stationId, passportStations.stationId),
        ne(taps.stationId, stationId),
        countedByThePassport,
        inArray(taps.userId, userIds),
      ),
    );
  const elsewhere = new Map<string, string[]>();
  for (const { slot, userId } of rows) {
    if (userId !== null) elsewhere.set(userId, [...(elsewhere.get(userId) ?? []), slot]);
  }
  return { slots: new Set(rows.map((row) => row.slot)).size, elsewhere };
}

/**
 * The taps among `judged` that earned the participant this station's stamp: for
 * each participant with no tap here the passport counted before these, their
 * first accepted one by when it happened.
 */
async function newStamps(
  tx: Tx,
  stationId: string,
  judged: readonly JudgedTap[],
): Promise<Set<string>> {
  const accepted = judged
    .filter((tap) => tap.status === "accepted")
    .sort((a, b) => a.effectiveAt.localeCompare(b.effectiveAt));
  if (accepted.length === 0) return new Set();

  const these = new Set(judged.map((tap) => tap.clientTapId));
  const rows = await tx
    .select({ userId: taps.userId, clientTapId: taps.clientTapId })
    .from(taps)
    .where(
      and(
        eq(taps.stationId, stationId),
        countedByThePassport,
        inArray(taps.userId, [...new Set(accepted.map((tap) => tap.userId))]),
      ),
    )
    // To see the latest rows, as the pipeline's reads do.
    .for("update");
  const hadOne = new Set(rows.filter((row) => !these.has(row.clientTapId)).map((r) => r.userId));

  const earned = new Set<string>();
  for (const tap of accepted) {
    if (hadOne.has(tap.userId)) continue;
    hadOne.add(tap.userId);
    earned.add(tap.clientTapId);
  }
  return earned;
}

/**
 * The participant's progress in one row of the screen: `Alex: 3 of 6`, with as
 * much of their name as fits, or `3 of 6 stamps` without one.
 */
function progressLine(name: string | undefined, stamps: number, slots: number): string {
  const progress = `${stamps} of ${slots}`;
  const room = LINE_LENGTH - progress.length - ": ".length;
  if (name !== undefined && room > 0) return `${name.slice(0, room)}: ${progress}`;
  const withWord = `${progress} stamps`;
  return withWord.length <= LINE_LENGTH ? withWord : progress;
}

/**
 * The next stop in one row of the screen, `Next: B3`, with as much of the
 * booth as fits and its accents taken off, or null without one, or for a
 * booth the screen can't show, such as one in Chinese characters.
 */
function nextStopLine(stop: NextStop | null): string | null {
  if (stop === null) return null;
  const booth = forTheScreen(stop.booth);
  return booth === null ? null : `Next: ${booth}`.slice(0, LINE_LENGTH);
}
