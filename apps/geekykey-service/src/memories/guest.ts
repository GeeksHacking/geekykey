import { parsePublishedRelease } from "./releases.ts";
import type { ReleaseManifest } from "@geekshacking/handoff";
import type { Account } from "./accounts.ts";
import { spaceEdit, type Compatible } from "./space.ts";

type Display = { asset: string; origin: string | null };

// Trusted viewer catalogue. Advance revision on any permission or compatibility
// change. A null decision means substitute. Throw if verification failed.
export interface GuestArtwork {
  revision: number;
  compatible: Compatible;
  approved(
    release: ReleaseManifest,
    item: string | null,
  ): (Display & { waterable?: boolean }) | null;
}

interface Row {
  revision: number;
  space: string;
  settings_revision: number;
  show_origins: number;
  position: number;
  event_id: string;
  release_id: string;
  manifest_json: string;
  owned: string | null;
}

function display(
  decision: ReturnType<GuestArtwork["approved"]>,
  origins: boolean,
  fallback: string,
): Display {
  if (decision === null) return { asset: fallback, origin: null };
  const { asset, origin } = decision;
  if (
    typeof asset !== "string" ||
    !/^[a-zA-Z0-9_-]+$/.test(asset) ||
    (origin !== null && typeof origin !== "string")
  )
    throw new Error("Invalid guest artwork");
  return { asset, origin: origins ? origin : null };
}

// One D1 snapshot, including ownership. Never fetch the rest of the inventory.
export async function projectRoom(
  db: D1Database,
  owner: Account,
  art: GuestArtwork,
  proposed?: boolean,
) {
  const { results } = await db
    .prepare(`
    SELECT s.revision,s.space,COALESCE(p.revision,0) settings_revision,
      COALESCE(p.show_origins,0) show_origins,slot.key position,
      c.event_id,c.release_id,r.manifest_json,i.item_id owned
    FROM memory_spaces s
    LEFT JOIN room_settings p USING(environment,issuer,subject)
    CROSS JOIN json_each(json_array(
      json_object('event_id',json_extract(s.space,'$.theme_event_id')),
      json_extract(s.space,'$.avatar'),json_extract(s.space,'$.layout.left'),
      json_extract(s.space,'$.layout.right'))) slot
    JOIN memory_collections c ON c.environment=s.environment AND c.issuer=s.issuer
      AND c.subject=s.subject AND c.event_id=json_extract(slot.value,'$.event_id')
    JOIN memory_releases r ON r.environment=c.environment AND r.event_id=c.event_id AND r.release_id=c.release_id
    LEFT JOIN memory_items i ON i.environment=c.environment AND i.issuer=c.issuer AND i.subject=c.subject
      AND i.event_id=c.event_id AND i.item_id=json_extract(slot.value,'$.item_id')
    WHERE s.environment=? AND s.issuer=? AND s.subject=?`)
    .bind(owner.environment, owner.issuer, owner.subject)
    .all<Row>();
  const positions = { theme: 0, avatar: 1, left: 2, right: 3 };
  const themeRow = results.find((row) => row.position === positions.theme);
  if (!themeRow) return null;
  const { revision, space, settings_revision, show_origins } = themeRow;
  const saved = spaceEdit.parse({ revision, space: JSON.parse(space) }).space;
  if (
    !Number.isSafeInteger(art.revision) ||
    art.revision < 0 ||
    !Number.isSafeInteger(settings_revision) ||
    settings_revision < 0 ||
    (show_origins !== 0 && show_origins !== 1)
  )
    throw new Error("Invalid room policy");
  const origins = proposed ?? show_origins === 1;
  const theme = parsePublishedRelease(
    themeRow.manifest_json,
    saved.theme_event_id,
    themeRow.release_id,
  );
  // Private decoration identities follow the item across slot changes.
  const waterable: Partial<Record<"left" | "right", string>> = {};
  function slot(position: number, item: typeof saved.avatar) {
    if (!item) return null;
    const row = results.find((row) => row.position === position);
    if (!row || row.owned !== item.item_id || row.release_id !== item.release_id)
      throw new Error("Unowned placement");
    const release = parsePublishedRelease(row.manifest_json, item.event_id, item.release_id);
    if (
      !release.items.some((i) => i.item_id === item.item_id) ||
      art.compatible(
        theme,
        release,
        item.item_id,
        position === positions.avatar ? "avatar" : "decoration",
      ) !== true
    )
      throw new Error("Invalid placement");
    const decision = art.approved(release, item.item_id);
    if (position !== positions.avatar && decision?.waterable === true)
      waterable[position === positions.left ? "left" : "right"] = JSON.stringify([
        item.event_id,
        item.release_id,
        item.item_id,
      ]);
    return display(decision, origins, position === positions.avatar ? "default" : "placeholder");
  }
  return {
    layout: revision,
    settings: settings_revision,
    artwork: art.revision,
    waterable,
    scene: {
      theme: display(art.approved(theme, null), origins, "default"),
      avatar: slot(positions.avatar, saved.avatar) ?? { asset: "default", origin: null },
      left: slot(positions.left, saved.layout.left),
      right: slot(positions.right, saved.layout.right),
    },
  };
}

// Internal only. The visit coordinator must authorize each replacement and
// forward only scene. Null means clear the view.
async function readCommitted(db: D1Database, owner: Account, art: GuestArtwork) {
  try {
    return await projectRoom(db, owner, art);
  } catch {
    return null;
  }
}

export async function liveRoom(db: D1Database, owner: Account, art: GuestArtwork) {
  return (await readCommitted(db, owner, art))?.scene ?? null;
}

type Room = NonNullable<Awaited<ReturnType<typeof projectRoom>>>;

// One feed per admitted visit. Refresh on save, settings, deletion or
// catalogue invalidation. The receiving coordinator rechecks access before
// sending a scene. Null is terminal and must close the visit.
export function roomFeed(
  db: D1Database,
  owner: Account,
  art: GuestArtwork,
  replace: (scene: Room["scene"] | null) => void,
) {
  let last: Pick<Room, "layout" | "settings" | "artwork"> | undefined;
  let generation = 0;
  let closed = false;
  return {
    async refresh() {
      if (closed) return;
      const attempt = ++generation;
      const room = await readCommitted(db, owner, art);
      if (attempt !== generation) return;
      if (!room) {
        closed = true;
        replace(null);
        return;
      }
      const { layout, settings, artwork, scene } = room;
      if (last) {
        const older = layout < last.layout || settings < last.settings || artwork < last.artwork;
        const newer = layout > last.layout || settings > last.settings || artwork > last.artwork;
        if (!newer) return;
        // A stale layout cannot safely carry a newer privacy or artwork decision.
        if (older) {
          closed = true;
          replace(null);
          return;
        }
      }
      last = { layout, settings, artwork };
      replace(scene);
    },
  };
}
