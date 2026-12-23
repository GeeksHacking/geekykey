import type { MeResponse } from "@/api/types";

/** A missing list is the existing deployment. An empty list is a starter event. */
export function enabled(
  me: Pick<MeResponse, "modules">,
  name: "token_kinds" | "groups" | "networking" | "map" | "avatars" | "phrase" | "team_duels",
) {
  return me.modules?.includes(name) ?? true;
}
