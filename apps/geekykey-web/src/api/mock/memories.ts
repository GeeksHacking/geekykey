import { ApiError } from "@/api/errors";
import {
  compatible,
  itemKey,
  type Space,
  type SpaceEdit,
  StaleRevision,
  type Item,
  type Memories,
  type Memory,
  type Release,
} from "@/api/memories";
import { SEEDED_PARTICIPANT_ID } from "@/api/mock/fixtures";

function seed(event_id: string, title: string, decoration: string, alternate: string): Memory {
  const scope = { event_id, release_id: "first" };
  const item = (item_id: string) => ({ ...scope, item_id });
  return {
    ...scope,
    title,
    revision: 1,
    items: [item("badge"), item(decoration), item(alternate)],
    avatar: item("badge"),
    layout: { left: item(decoration), right: null },
  };
}

export function createMemoryFixtures() {
  const garden = seed("garden", "Garden", "oak", "sun");
  const sky = seed("sky", "Night sky", "cloud", "star");
  sky.layout = { left: null, right: sky.layout.left };
  const releases = new Map<string, Release>([
    [
      "garden",
      {
        viewer_version: 1,
        backdrop: "trees",
        catalogue: {
          badge: { name: "Leaf", kind: "avatar", icon: "leaf" },
          oak: { name: "Oak", kind: "decoration", icon: "tree" },
          bloom: { name: "Daisy", kind: "decoration", icon: "flower" },
          sun: { name: "Sun", kind: "avatar", icon: "sun" },
        },
      },
    ],
    [
      "sky",
      {
        viewer_version: 1,
        backdrop: "stars",
        catalogue: {
          badge: { name: "Moon", kind: "avatar", icon: "moon" },
          cloud: { name: "Cloud", kind: "decoration", icon: "cloud" },
          star: { name: "Star", kind: "avatar", icon: "star" },
        },
      },
    ],
  ]);
  return {
    spaces: new Map<string, SpaceEdit>(),
    accounts: new Map([[SEEDED_PARTICIPANT_ID, [garden, sky]]]),
    releases,
  };
}

export function createMemories(
  data: ReturnType<typeof createMemoryFixtures>,
  user: () => string,
): Memories {
  // Each mock instance represents one environment and Portal issuer.
  const owned = () => data.accounts.get(user()) ?? [];
  function open(id: string) {
    const memory = owned().find((m) => m.event_id === id);
    if (!memory) throw new ApiError(404, "not_found");
    return memory;
  }
  function release(id: string, releaseId: string) {
    const memory = open(id);
    const result = data.releases.get(id);
    if (!result || memory.release_id !== releaseId) throw new ApiError(404, "not_found");
    return result;
  }

  function validate({ theme_event_id, avatar, layout }: Space, personal: boolean) {
    const theme = open(theme_event_id);
    function valid(item: Item | null, kind: "avatar" | "decoration") {
      if (!item) return true;
      const source = personal ? open(item.event_id) : theme;
      if (!compatible(source, item)) return false;
      const { catalogue, viewer_version } = release(source.event_id, source.release_id);
      return (
        viewer_version === 1 &&
        catalogue[item.item_id]?.kind === kind &&
        source.items.some((owned) => itemKey(owned) === itemKey(item))
      );
    }
    if (
      release(theme.event_id, theme.release_id).viewer_version !== 1 ||
      !valid(avatar, "avatar") ||
      !valid(layout.left, "decoration") ||
      !valid(layout.right, "decoration") ||
      (layout.left && itemKey(layout.left) === itemKey(layout.right))
    )
      throw new ApiError(403, "forbidden");
  }
  return {
    async space() {
      return structuredClone(data.spaces.get(user()) ?? { revision: 0, space: null });
    },
    async saveSpace({ revision, space }) {
      const owner = user();
      if ((data.spaces.get(owner)?.revision ?? 0) !== revision)
        throw new StaleRevision("stale_revision");
      validate(space, true);
      data.spaces.set(owner, { revision: revision + 1, space: structuredClone(space) });
      return { revision: revision + 1 };
    },
    async list() {
      return {
        memories: owned().map(({ event_id, title, release_id }) => ({
          event_id,
          title,
          release_id,
        })),
      };
    },
    async open(id) {
      return structuredClone(open(id));
    },
    async release(theme) {
      return structuredClone(release(theme.event_id, theme.release_id));
    },
    async save(id, { revision, avatar, layout }) {
      const memory = open(id);
      if (memory.revision !== revision) throw new StaleRevision("stale_revision");
      validate({ theme_event_id: id, avatar, layout }, false);
      Object.assign(memory, structuredClone({ avatar, layout }), { revision: revision + 1 });
      return { revision: memory.revision };
    },
  };
}
