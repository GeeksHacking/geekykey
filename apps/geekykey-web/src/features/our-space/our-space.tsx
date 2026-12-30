import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { queryKeys } from "@/api/keys";
import type { Memories } from "@/api/memories";
import { SectionTitle } from "@/components/layout/section-title";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { ThemeViewer } from "@/features/our-space/theme-viewer";

interface Props {
  user: string;
  api: Memories;
}

export function OurSpace({ user, api }: Props) {
  const [selected, select] = useState("");
  const view = useQuery({
    queryKey: queryKeys.memories(user),
    queryFn: async () => {
      const [{ memories }, personal] = await Promise.all([api.list(), api.space()]);
      const collections = await Promise.all(
        memories.map(async (theme) => {
          const [memory, release] = await Promise.all([
            api.open(theme.event_id),
            api.release(theme),
          ]);
          return { memory, release };
        }),
      );
      return { collections, personal };
    },
    staleTime: 0,
  });
  const first = view.data?.collections[0];
  const event = view.data?.collections.find((c) => c.memory.event_id === selected);
  return (
    <section className="mt-10 grid gap-4 border-t pt-6" aria-labelledby="space-heading">
      <SectionTitle id="space-heading">Our Space</SectionTitle>
      {view.isPending ? (
        <p role="status">Loading themes...</p>
      ) : view.isError ? (
        <div role="alert">
          We couldn't load your themes.{" "}
          <Button variant="outline" onClick={() => void view.refetch()}>
            Try again
          </Button>
        </div>
      ) : !first ? (
        <p>Earn a theme at a participating event to start decorating.</p>
      ) : (
        <>
          <label className="grid gap-1 text-sm font-medium">
            Saved layout
            <NativeSelect value={selected} onChange={(e) => select(e.target.value)}>
              <option value="">My space</option>
              {view.data.collections.map(({ memory }) => (
                <option key={memory.event_id} value={memory.event_id}>
                  {memory.title} memory
                </option>
              ))}
            </NativeSelect>
          </label>
          <ThemeViewer
            key={selected}
            api={api}
            sources={event ? [event] : view.data.collections}
            initial={
              event
                ? {
                    revision: event.memory.revision,
                    space: {
                      theme_event_id: event.memory.event_id,
                      avatar: event.memory.avatar,
                      layout: event.memory.layout,
                    },
                  }
                : {
                    revision: view.data.personal.revision,
                    space: view.data.personal.space ?? {
                      theme_event_id: first.memory.event_id,
                      avatar: null,
                      layout: { left: null, right: null },
                    },
                  }
            }
            eventId={event?.memory.event_id}
            refresh={view.refetch}
          />
        </>
      )}
    </section>
  );
}
