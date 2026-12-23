import { profile } from "@/event-profile";

export interface Booth {
  /** What an organizer sets as the station's booth (9.12). */
  name: string;
  x: number;
  y: number;
}

export interface FloorPlan {
  name: string;
  /** The table's outline, in plan units. */
  width: number;
  height: number;
  booths: Booth[];
}

export const BOOTH_PLAN = profile.plan;
