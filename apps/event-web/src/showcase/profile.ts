import type { EventProfile } from "@/event-profile";

export const BOOTH_NAMES = ["Booth 1", "Booth 2"] as const;
export const profile: EventProfile = {
  plan: {
    name: "GeekyKey booth",
    width: 600,
    height: 244,
    booths: [
      { name: BOOTH_NAMES[0], x: 140, y: 120 },
      { name: BOOTH_NAMES[1], x: 460, y: 120 },
    ],
  },
  logos: {
    primary: "/brand/gh-logo-primary.svg",
    secondary: "/brand/gh-logo-secondary.svg",
    alt: "GeeksHacking",
  },
  card: {
    title: "GeekyKey at the showcase",
    heading: "Your card from the showcase",
    caption: "17 November 2026 · GeekyKey",
    prefix: "showcase",
    description: "Save it as a picture to remember the evening.",
  },
};
