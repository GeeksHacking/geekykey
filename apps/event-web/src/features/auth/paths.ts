import type { Role } from "@/api/types";

export function homePathFor(role: Role): "/" | "/admin/stations" {
  return role === "organizer" ? "/admin/stations" : "/";
}
