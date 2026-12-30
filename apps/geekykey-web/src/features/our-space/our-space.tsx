import { useQueries, useQuery } from "@tanstack/react-query";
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
  const list = useQuery({ queryKey: queryKeys.memories(user), queryFn: () => api.list() });
  const personal = useQuery({
    queryKey: queryKeys.space(user),
    queryFn: () => api.space(),
    staleTime: 0,
  });
  const themes = list.data?.memories ?? [];
  const reads = useQueries({
    queries: themes.map((theme) => ({
      queryKey: queryKeys.memory(user, theme.event_id, theme.release_id),
      staleTime: 0,
      queryFn: async () => {
        const [memory, release] = await Promise.all([api.open(theme.event_id), api.release(theme)]);
        if (memory.event_id !== theme.event_id || memory.release_id !== theme.release_id)
          throw new Error("Unexpected memory release");
        return { memory, release };
      },
    })),
  });
  const collections = reads.flatMap((read) => (read.isSuccess ? [read.data] : []));
  const failed = themes.filter((_, index) => reads[index]?.isError);
  const selectedRead = reads[themes.findIndex((theme) => theme.event_id === selected)];
  const event = selectedRead?.isSuccess ? selectedRead.data : undefined;
  const first = collections.find((c) => c.release.viewer_version === 1) ?? collections[0];
  const initial = event
    ? {
        revision: event.memory.revision,
        space: {
          theme_event_id: event.memory.event_id,
          avatar: event.memory.avatar,
          layout: event.memory.layout,
        },
      }
    : !selected && personal.isSuccess && first
      ? {
          revision: personal.data.revision,
          space: personal.data.space ?? {
            theme_event_id: first.memory.event_id,
            avatar: null,
            layout: { left: null, right: null },
          },
        }
      : null;

  return (
    <section className="mt-10 grid gap-4 border-t pt-6" aria-labelledby="space-heading">
      <SectionTitle id="space-heading">Our Space</SectionTitle>
      {list.isPending ? (
        <p role="status">Loading themes...</p>
      ) : list.isError ? (
        <div role="alert">
          We couldn't load your themes.{" "}
          <Button variant="outline" onClick={() => void list.refetch()}>
            Try again
          </Button>
        </div>
      ) : !themes.length ? (
        <p>Earn a theme at a participating event to start decorating.</p>
      ) : (
        <>
          <label className="grid gap-1 text-sm font-medium">
            Saved layout
            <NativeSelect value={selected} onChange={(e) => select(e.target.value)}>
              <option value="">My space</option>
              {themes.map((theme) => (
                <option key={theme.event_id} value={theme.event_id}>
                  {theme.title} memory
                </option>
              ))}
            </NativeSelect>
          </label>
          {failed.length > 0 && (
            <div role="alert">
              We couldn't open {failed.map((t) => t.title).join(", ")}.{" "}
              <Button
                variant="outline"
                onClick={() =>
                  reads.forEach((read) => {
                    if (read.isError) void read.refetch();
                  })
                }
              >
                Try again
              </Button>
            </div>
          )}
          {!selected && personal.isError && (
            <div role="alert">
              We couldn't load your personal layout.{" "}
              <Button variant="outline" onClick={() => void personal.refetch()}>
                Try again
              </Button>
            </div>
          )}
          {initial ? (
            <ThemeViewer
              key={selected}
              api={api}
              sources={event ? [event] : collections}
              initial={initial}
              eventId={event?.memory.event_id}
              refresh={async () => {
                if (selectedRead) await selectedRead.refetch();
                else await personal.refetch();
              }}
            />
          ) : (
            (selected
              ? selectedRead?.isPending
              : personal.isPending || reads.some((r) => r.isPending)) && (
              <p role="status">Loading layout...</p>
            )
          )}
        </>
      )}
    </section>
  );
}
