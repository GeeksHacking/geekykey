import { expect } from "vitest";
import { accounts } from "../src/memories/accounts.ts";
import { saveSpace } from "../src/memories/space.ts";
import type { GuestArtwork } from "../src/memories/guest.ts";
export const left = { event_id: "away", release_id: "v1", item_id: "leaf" };
export const space = {
  theme_event_id: "home",
  avatar: { ...left, event_id: "home" },
  layout: { left, right: null },
};
export async function guestRoom(db: D1Database) {
  const environment = crypto.randomUUID();
  const owner = { environment, issuer: "https://portal.test", subject: "private-owner" };
  for (const event_id of ["home", "away"]) {
    const release = {
      version: 1,
      viewer_version: 1,
      event_id,
      release_id: "v1",
      assets: [{ asset_id: "private-model", sha256: "a".repeat(64), bytes: 10 }],
      items: ["leaf", "secret"].map((item_id) => ({ item_id, asset_id: "private-model" })),
    };
    await db
      .prepare("INSERT INTO memory_releases VALUES (?,?,?,?)")
      .bind(environment, event_id, "v1", JSON.stringify(release))
      .run();
    await accounts(db).commit(
      owner,
      {
        version: 1,
        event_id,
        release_id: "v1",
        operation_id: crypto.randomUUID(),
        evidence_ref: crypto.randomUUID(),
        grant: { type: "activate", item_ids: ["leaf", "secret"] },
      },
      "Private title",
    );
  }
  const art = guestArt();
  expect(await saveSpace(db, owner, { revision: 0, space }, art.compatible)).toEqual({
    revision: 1,
  });
  return { owner, art };
}

export function guestArt(): GuestArtwork {
  return {
    revision: 1,
    compatible: (_, source, item, kind) =>
      item === "leaf" && (source.event_id === "home" ? kind === "avatar" : kind === "decoration"),
    approved: (source, item) =>
      item === null
        ? { asset: "garden", origin: "Spring" }
        : source.event_id === "away"
          ? { asset: "plant", origin: "Autumn", url: "private/r2" }
          : null,
  };
}
