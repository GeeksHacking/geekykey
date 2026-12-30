// Only the outer records are specified in §11.15. Slots and artwork are local
// viewer fixtures until the shared schemas and private asset reads are agreed.
export interface Theme {
  event_id: string;
  title: string;
  release_id: string;
}

export type Item = Pick<Theme, "event_id" | "release_id"> & { item_id: string };

export interface Edit {
  revision: number;
  avatar: Item | null;
  layout: { left: Item | null; right: Item | null };
}

export type Memory = Theme & Edit & { items: Item[] };

export interface Artwork {
  name: string;
  kind: "avatar" | "decoration";
  icon: "sun" | "moon" | "leaf" | "tree" | "star" | "cloud" | "flower" | null;
}

export interface Release {
  viewer_version: number;
  backdrop: "trees" | "stars";
  catalogue: Record<string, Artwork>;
}

export type Space = Omit<Edit, "revision"> & { theme_event_id: string };
export type SpaceEdit = { revision: number; space: Space };
export type Collection = { memory: Memory; release: Release };

export function itemKey(item: Item | null) {
  return item ? [item.event_id, item.release_id, item.item_id].join(":") : "";
}

export interface Memories {
  space(): Promise<{ revision: number; space: Space | null }>;
  saveSpace(edit: SpaceEdit): Promise<{ revision: number }>;
  list(): Promise<{ memories: Theme[] }>;
  open(eventId: string): Promise<Memory>;
  release(theme: Theme): Promise<Release>;
  save(eventId: string, edit: Edit): Promise<{ revision: number }>;
}

export class StaleRevision extends Error {}

export function compatible(theme: Theme, item: Item) {
  return theme.event_id === item.event_id && theme.release_id === item.release_id;
}
