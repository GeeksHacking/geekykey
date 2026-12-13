import type { Role } from "@/api/types";

export function homePathFor(role: Role): "/" | "/admin/stations" | "/admin/fallback" {
  if (role === "volunteer") return "/admin/fallback";
  return role === "organizer" ? "/admin/stations" : "/";
}
