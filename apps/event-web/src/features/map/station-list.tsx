import { MapPinSimpleArea, Prohibit } from "@phosphor-icons/react";

import type { MapStation } from "@/api/types";
import { CornerBrackets } from "@/components/look/corner-brackets";
import type { PlacedStation } from "@/features/map/place-stations";
import { seatText, type SeatMark } from "@/features/map/seat-marks";
import { BOOTH_NAMES } from "@/lib/booth";
import { gameName } from "@/lib/games";
import { formatCount } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Beside the booth plan: every station by name, since the booth plan itself shows only booth names. The
 * stations it couldn't place come last, under their own heading, so an organizer sees which
 * ones need a booth.
 */
export function StationList({
  placed,
  unplaced,
  seatMarks,
}: {
  placed: readonly PlacedStation[];
  unplaced: readonly MapStation[];
  seatMarks?: ReadonlyMap<string, SeatMark>;
}) {
  if (!BOOTH_NAMES.length)
    return (
      <section>
        <h2 className="type-section">People who tapped by station</h2>
        <ul className="divide-y divide-border">
          {unplaced.map((station) => (
            <StationRow
              key={station.station_id}
              station={station}
              booth={station.booth}
              seat={seatMarks?.get(station.station_id)}
            />
          ))}
        </ul>
      </section>
    );
  return (
    <div className="space-y-8">
      <section aria-labelledby="map-stations-heading" className="space-y-3">
        <div className="flex items-baseline justify-between gap-4">
          <h2 id="map-stations-heading" className="type-section">
            On the map
          </h2>
          <span className="look-label text-muted-foreground">People who tapped</span>
        </div>
        {placed.length === 0 ? (
          <p className="text-muted-foreground">
            No station has a booth on this plan yet. Give one a booth such as {BOOTH_NAMES[0]} and
            it appears here.
          </p>
        ) : (
          <div className="relative">
            <CornerBrackets />
            <ul className="divide-y divide-border rounded-lg border border-border bg-card">
              {placed.map(({ station, booth }) => (
                <StationRow
                  key={station.station_id}
                  station={station}
                  booth={booth.name}
                  seat={seatMarks?.get(station.station_id)}
                />
              ))}
            </ul>
          </div>
        )}
      </section>

      {unplaced.length > 0 ? (
        <section aria-labelledby="map-unplaced-heading" className="space-y-3">
          <div>
            <h2 id="map-unplaced-heading" className="type-section flex items-center gap-2">
              <MapPinSimpleArea className="h-5 w-5 text-status-cooldown" aria-hidden />
              Not on the map
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              These have no booth, or a booth this plan doesn't name.
            </p>
          </div>
          <ul className="divide-y divide-border rounded-lg border border-status-cooldown/40 bg-card">
            {unplaced.map((station) => (
              <StationRow
                key={station.station_id}
                station={station}
                booth={null}
                seat={seatMarks?.get(station.station_id)}
              />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function StationRow({
  station,
  booth,
  seat,
}: {
  station: MapStation;
  booth: string | null;
  seat?: SeatMark;
}) {
  return (
    <li className="grid grid-cols-[5rem_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3">
      <span
        className={cn(
          "grid h-9 place-items-center overflow-hidden whitespace-nowrap rounded-md border font-mono text-sm font-bold",
          booth === null
            ? "border-dashed border-muted-foreground text-muted-foreground"
            : station.disabled
              ? "border-dashed border-muted-foreground bg-muted text-muted-foreground"
              : "border-primary-edge bg-primary text-primary-foreground",
        )}
      >
        {booth ? (
          <span className="max-w-full truncate" title={booth}>
            {booth}
          </span>
        ) : (
          <MapPinSimpleArea className="h-4 w-4" aria-hidden />
        )}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-base font-medium">{stationTitle(station)}</span>
        {seat ? (
          <span
            className={cn(
              "mt-0.5 block text-lg font-semibold",
              seat.state === "open" ? "text-primary-text" : "text-muted-foreground",
            )}
          >
            {seatText(seat)}
          </span>
        ) : null}
        {booth === null ? (
          <span
            className="mt-0.5 block truncate text-sm text-muted-foreground"
            title={station.booth ?? undefined}
          >
            {station.booth ? `Booth ${station.booth} isn't on this plan` : "No booth"}
          </span>
        ) : null}
        {station.disabled ? (
          <span className="mt-0.5 flex items-center gap-1 text-sm text-muted-foreground">
            <Prohibit className="h-3.5 w-3.5" aria-hidden />
            Disabled
          </span>
        ) : null}
      </span>
      <span className="font-mono text-lg font-semibold tabular-nums">
        {formatCount(station.unique_participants)}
      </span>
    </li>
  );
}

/**
 * A stamp slot has its passport name. Any other station is named by its game's name from 9.2;
 * an id the map doesn't know shows as itself, and no game says "No game yet".
 */
function stationTitle(station: MapStation): string {
  if (station.name) return station.name;
  if (station.game === null) return "No game yet";
  return gameName(station.game);
}
