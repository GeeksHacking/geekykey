import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { NativeSelect } from "@/components/ui/native-select";
import { StaleRevision, type SpaceEdit, type Memories, type Collection } from "@/api/memories";
import { Button } from "@/components/ui/button";
import { Room } from "@/features/our-space/room";

interface Props {
  api: Memories;
  sources: Collection[];
  eventId?: string;
  initial: SpaceEdit;
  refresh: () => Promise<unknown>;
}

export function ThemeViewer({ api, sources, eventId, initial, refresh }: Props) {
  const [draft, change] = useState<SpaceEdit | null>(null);
  const { revision, space } = draft ?? initial;
  const { theme_event_id, avatar, layout } = space;
  const theme = sources.find((c) => c.memory.event_id === theme_event_id);
  const save = useMutation({
    mutationFn: ({ revision, space }: SpaceEdit) =>
      eventId
        ? api.save(eventId, { revision, avatar: space.avatar, layout: space.layout })
        : api.saveSpace({ revision, space }),
    onSettled: async (_, error) => {
      if (!error || error instanceof StaleRevision) {
        change(null);
        await refresh();
      }
    },
  });
  return (
    <>
      {!eventId && (
        <label className="grid gap-1 text-sm font-medium">
          Event theme
          <NativeSelect
            disabled={save.isPending}
            value={theme_event_id}
            onChange={(e) => {
              save.reset();
              change({ revision, space: { ...space, theme_event_id: e.target.value } });
            }}
          >
            {sources.map(({ memory }) => (
              <option key={memory.event_id} value={memory.event_id}>
                {memory.title}
              </option>
            ))}
          </NativeSelect>
        </label>
      )}
      {theme?.release.viewer_version !== 1 ? (
        <p role="alert">This theme needs a different viewer. Choose another theme.</p>
      ) : (
        <>
          <Room
            sources={sources}
            theme={theme}
            edit={{ revision, avatar, layout }}
            disabled={save.isPending}
            onChange={({ avatar, layout }) => {
              save.reset();
              change({ revision, space: { theme_event_id, avatar, layout } });
            }}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={!draft || save.isPending} onClick={() => draft && save.mutate(draft)}>
              {save.isPending ? "Saving..." : "Save changes"}
            </Button>
            {draft && (
              <Button
                variant="outline"
                disabled={save.isPending}
                onClick={() => {
                  change(null);
                  save.reset();
                }}
              >
                Discard changes
              </Button>
            )}
            {save.isSuccess && <span role="status">Changes saved.</span>}
            {save.isError && (
              <span role="alert">
                {save.error instanceof StaleRevision
                  ? "Someone saved a newer layout. We've loaded it so you can edit again."
                  : "We couldn't save your changes. Try again."}
              </span>
            )}
          </div>
          {draft && (
            <p className="text-sm">Save your changes before switching layouts to keep them.</p>
          )}
        </>
      )}
    </>
  );
}
