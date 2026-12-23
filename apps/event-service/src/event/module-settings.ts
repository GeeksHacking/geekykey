import { eq } from "drizzle-orm";
import type { Db } from "../db/pool.ts";
import { requires, type EventDefinition, type EventModule } from "../event-modules.ts";
import { CONNECT_ACROSS_DEFAULT, SETTINGS_ROW, type ConnectAcross } from "./event-settings.ts";
import { eventSettings, stations } from "./schema.ts";
import type { Tx } from "./games.ts";

export interface ModuleSettings extends EventDefinition {
  defaults: readonly EventModule[];
}

export function availableModules(settings: ModuleSettings, rule?: ConnectAcross) {
  const offered = new Set(settings.available.filter((name) => Object.hasOwn(requires, name)));
  if (rule === "groups" && !offered.has("groups")) offered.delete("networking");
  if (!settings.tokenKinds?.size) offered.delete("token_kinds");
  if (!settings.questions?.length) offered.delete("answers");
  for (const name of offered) {
    if (requires[name].some((dep) => !offered.has(dep))) offered.delete(name);
  }
  return [...offered];
}

function selection(
  settings: ModuleSettings,
  row?: { enabledModules: EventModule[] | null; connectAcross: ConnectAcross },
) {
  const selected = row?.enabledModules ?? settings.defaults;
  const enabled = new Set(availableModules(settings).filter((name) => selected.includes(name)));
  // A deployment may have narrowed the catalogue since the last save.
  if (row?.connectAcross === "groups" && !enabled.has("groups")) enabled.delete("networking");
  return [...enabled].filter((name) => requires[name].every((dep) => enabled.has(dep)));
}

export async function readModules(db: Db, settings: ModuleSettings) {
  const [row] = await db
    .select({
      enabledModules: eventSettings.enabledModules,
      connectAcross: eventSettings.connectAcross,
    })
    .from(eventSettings)
    .where(eq(eventSettings.id, SETTINGS_ROW));
  return {
    enabled: selection(settings, row),
    available: availableModules(settings, row?.connectAcross),
  };
}

// Serialize module changes, game assignments and rule changes even on an empty database.
export async function lockModules(tx: Tx, settings: ModuleSettings) {
  await tx
    .insert(eventSettings)
    .values({ id: SETTINGS_ROW, connectAcross: CONNECT_ACROSS_DEFAULT })
    .onDuplicateKeyUpdate({ set: { id: SETTINGS_ROW } });
  const [row] = await tx
    .select()
    .from(eventSettings)
    .where(eq(eventSettings.id, SETTINGS_ROW))
    .for("update");
  return { enabled: selection(settings, row), rule: row!.connectAcross };
}

export async function changeModule(db: Db, settings: ModuleSettings, id: string, enable: boolean) {
  const name = availableModules(settings).find((candidate) => candidate === id);
  if (!name) return "This module is unavailable for this event.";
  return db.transaction(async (tx) => {
    const { enabled, rule } = await lockModules(tx, settings);
    if (enabled.includes(name) === enable) return null;
    if (enable) {
      const missing = requires[name].filter((dep) => !enabled.includes(dep));
      if (missing.length) return `Turn on ${missing.join(" and ")} first.`;
      if (name === "networking" && rule === "groups" && !enabled.includes("groups"))
        return "Turn on groups first. The connection rule uses groups.";
    } else {
      const dependent = enabled.find((other) => requires[other].some((dep) => dep === name));
      if (dependent) return `Turn off ${dependent.replaceAll("_", " ")} first.`;
      if (name === "groups" && rule === "groups" && enabled.includes("networking"))
        return "Change the connection rule in Groups first.";
      const [station] = await tx
        .select({ label: stations.label })
        .from(stations)
        .where(eq(stations.game, name))
        .limit(1)
        .for("update");
      if (station) return `Change the game at ${station.label} or select no game first.`;
    }
    const enabledModules = enable ? [...enabled, name] : enabled.filter((other) => other !== name);
    await tx
      .update(eventSettings)
      .set({ enabledModules })
      .where(eq(eventSettings.id, SETTINGS_ROW));
    return null;
  });
}
