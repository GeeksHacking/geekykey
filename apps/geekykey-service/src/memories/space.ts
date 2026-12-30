import { memoryGrantRequest, type ReleaseManifest } from "@geekshacking/handoff";
import { z } from "zod";
import type { Account } from "./accounts.ts";
import { releaseReader } from "./releases.ts";

const id = memoryGrantRequest.shape.event_id;
const slot = z.strictObject({ event_id: id, release_id: id, item_id: id }).nullable();
export const spaceEdit = z.strictObject({
  revision: z.int().nonnegative(),
  space: z.strictObject({
    theme_event_id: id,
    avatar: slot,
    layout: z
      .strictObject({ left: slot, right: slot })
      .refine(
        ({ left, right }) =>
          !left ||
          !right ||
          left.event_id !== right.event_id ||
          left.release_id !== right.release_id ||
          left.item_id !== right.item_id,
        "Each decoration can occupy only one slot",
      ),
  }),
});

export type Compatible = (
  theme: ReleaseManifest,
  source: ReleaseManifest,
  item: string,
  kind: "avatar" | "decoration",
) => boolean;

export async function readSpace(db: D1Database, account: Account) {
  const row = await db
    .prepare(
      "SELECT revision, space FROM memory_spaces WHERE environment=? AND issuer=? AND subject=?",
    )
    .bind(account.environment, account.issuer, account.subject)
    .first<{ revision: number; space: string }>();
  return row
    ? { revision: row.revision, space: JSON.parse(row.space) }
    : { revision: 0, space: null };
}

export async function saveSpace(
  db: D1Database,
  account: Account,
  { revision, space }: z.infer<typeof spaceEdit>,
  compatible?: Compatible,
) {
  const { environment, issuer, subject } = account;
  const reader = releaseReader(db, environment);
  const themeId = await db
    .prepare(
      "SELECT release_id FROM memory_collections WHERE environment=? AND issuer=? AND subject=? AND event_id=?",
    )
    .bind(environment, issuer, subject, space.theme_event_id)
    .first<string>("release_id");
  if (!themeId) return "not_found";
  const theme = await reader.getPublishedRelease(space.theme_event_id, themeId);
  if (!theme) return "release_unavailable";
  const slots = [space.avatar, space.layout.left, space.layout.right];
  for (const [index, item] of slots.entries()) {
    if (!item) continue;
    const source = await reader.getPublishedRelease(item.event_id, item.release_id);
    if (!source) return "release_unavailable";
    if (
      !source.items.some((i) => i.item_id === item.item_id) ||
      compatible?.(theme, source, item.item_id, index === 0 ? "avatar" : "decoration") !== true
    )
      return "forbidden";
  }
  // Check every ownership reference and the revision in the same D1 write.
  const saved = await db
    .prepare(`INSERT INTO memory_spaces(environment,issuer,subject,revision,space)
 SELECT environment,issuer,subject,?1+1,?2 FROM memory_collections AS theme
 WHERE environment=?3 AND issuer=?4 AND subject=?5 AND event_id=?6 AND release_id=?7
 AND COALESCE((SELECT revision FROM memory_spaces WHERE environment=?3 AND issuer=?4 AND subject=?5),0)=?1
 AND NOT EXISTS (
   SELECT 1 FROM json_each(?8) AS slot WHERE slot.type='object' AND NOT EXISTS (
     SELECT 1 FROM memory_items JOIN memory_collections USING(environment,issuer,subject,event_id)
     WHERE environment=?3 AND issuer=?4 AND subject=?5
       AND event_id=json_extract(slot.value,'$.event_id')
       AND release_id=json_extract(slot.value,'$.release_id')
       AND item_id=json_extract(slot.value,'$.item_id')
   )
 )
 ON CONFLICT(environment,issuer,subject) DO UPDATE SET revision=excluded.revision, space=excluded.space
 RETURNING revision`)
    .bind(
      revision,
      JSON.stringify(space),
      environment,
      issuer,
      subject,
      space.theme_event_id,
      themeId,
      JSON.stringify(slots),
    )
    .first<{ revision: number }>();
  if (saved) return saved;
  return (await readSpace(db, account)).revision !== revision ? "stale_revision" : "forbidden";
}
