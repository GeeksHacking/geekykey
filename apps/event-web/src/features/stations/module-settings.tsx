import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApi } from "@/api/context";
import { isApiError } from "@/api/errors";
import { queryKeys } from "@/api/keys";
import type { EventStationBoardResponse } from "@/api/types";

export function ModuleSettings({
  modules,
}: {
  modules: NonNullable<EventStationBoardResponse["modules"]>;
}) {
  const api = useApi();
  const client = useQueryClient();
  const change = useMutation({
    mutationFn: (input: { module: string; enabled: boolean }) => api.setModule(input),
    onSettled: async () => {
      await Promise.all(
        [
          queryKeys.me,
          queryKeys.stationBoard,
          queryKeys.groupBoard,
          queryKeys.myGroup,
          queryKeys.map,
          queryKeys.mapRelay,
          queryKeys.mapHintHunt,
        ].map((queryKey) => client.invalidateQueries({ queryKey })),
      );
    },
  });
  return (
    <details className="rounded-lg border p-4">
      <summary className="cursor-pointer font-semibold">Event modules</summary>
      <p className="my-3 text-sm text-muted-foreground">
        Changes apply immediately. Passport stays on. Turning a module off keeps its settings and
        results.
      </p>
      <fieldset disabled={change.isPending} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <legend className="sr-only">Available modules</legend>
        {modules.map(({ id, enabled }) => (
          <label className="flex items-center gap-2 py-1" key={id}>
            <input
              type="checkbox"
              checked={enabled}
              onChange={() => change.mutate({ module: id, enabled: !enabled })}
            />
            {id.charAt(0).toUpperCase() + id.slice(1).replaceAll("_", " ")}
          </label>
        ))}
      </fieldset>
      {change.isPending && <p role="status">Saving changes...</p>}
      {change.isError && (
        <p role="alert" className="mt-2 text-sm text-destructive-text">
          {(isApiError(change.error) && change.error.issues[0]?.message) ||
            "Could not confirm the change. Refresh the page and try again."}
        </p>
      )}
    </details>
  );
}
