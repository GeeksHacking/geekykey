import { useQuery } from "@tanstack/react-query";

import { useApi } from "@/api/context";
import { queryKeys } from "@/api/keys";
import type { EventStationBoardResponse } from "@/api/types";
import { passportStationOptions } from "@/features/stations/station-options";

/** Volunteers read the station picker. Organisers reuse the board. */
export function useFallbackStations(volunteer = false) {
  const api = useApi();
  type Picker = Awaited<ReturnType<typeof api.listFallbackStations>>;
  function isBoard(data: Picker | EventStationBoardResponse): data is EventStationBoardResponse {
    return data.stations.some((station) => "passport" in station);
  }
  return useQuery({
    queryKey: volunteer ? queryKeys.fallbackStations : queryKeys.stationBoard,
    queryFn: async () => (volunteer ? api.listFallbackStations() : api.listStationBoard()),
    select: (data) => (isBoard(data) ? { stations: passportStationOptions(data.stations) } : data),
    staleTime: 60_000,
  });
}
