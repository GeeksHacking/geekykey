import type { FloorPlan } from "@/features/map/floor-plan";

export interface EventProfile {
  plan: FloorPlan;
  logos: { primary: string; secondary: string; alt: string } | null;
  card: { title: string; heading: string; caption: string; prefix: string; description: string };
}

// The existing site uses the November event. Vite selects starter/profile for new events.
export { profile } from "@/showcase/profile";
