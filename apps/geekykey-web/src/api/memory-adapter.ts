import type { Edit, Memory, Theme } from "@/api/memories";

// The Worker returns event-local inventory IDs and starts both edits at null.
// The two named decoration slots are the neutral viewer's event format.
export interface WorkerMemory extends Theme {
  revision: number;
  items: string[];
  avatar: string | null;
  layout: { left: string | null; right: string | null } | null;
}

export function toMemory(record: WorkerMemory): Memory {
  const { event_id, release_id, items, avatar, layout } = record;
  const item = (item_id: string) => ({ event_id, release_id, item_id });
  function slot(id: string | null) {
    if (id === null) return null;
    if (!items.includes(id)) throw new Error("Invalid event item");
    return item(id);
  }
  return {
    ...record,
    items: items.map(item),
    avatar: slot(avatar),
    layout:
      layout === null
        ? { left: null, right: null }
        : { left: slot(layout.left), right: slot(layout.right) },
  };
}

// Called only after the mock has checked ownership and release scope.
export function eventEdit({ revision, avatar, layout }: Edit) {
  return {
    revision,
    avatar: avatar?.item_id ?? null,
    layout: { left: layout.left?.item_id ?? null, right: layout.right?.item_id ?? null },
  };
}
