/** Polling intervals from API-AGREEMENT.md. No websockets in the MVP. */
export const POLL_STATIONS_MS = 12_000;
export const POLL_TAPS_MS = 5_000;
/** The map on the big screen (agreement 9.10): 30 of the user's 60 requests a minute. */
export const POLL_MAP_MS = 2_000;
/** The relay has its own 90 requests/minute budget (agreement 9.13). */
export const POLL_MAP_RELAY_MS = 1_000;
export const POLL_MAP_HINT_HUNT_MS = 1_000;
/** The participant's own stamps and points. Not in the agreement's table; chosen so a tap shows up within one poll. */
export const POLL_ME_MS = 10_000;
/** Mounted live round or open seat: 20 /me + at most 12 /me/group = 32 of 60 requests/minute. */
export const POLL_ME_FAST_MS = 3_000;
/** The participant's group card: often while they wait, less once they know where to go (spec: participant groups). */
export const POLL_MY_GROUP_WAITING_MS = 5_000;
export const POLL_MY_GROUP_PLACED_MS = 15_000;
/** The organizers' Groups screen (spec: participant groups). */
export const POLL_GROUP_BOARD_MS = 5_000;

/** A station counts as online when it was seen within this window. Backend computes it; the mock mirrors it. */
export const STATION_ONLINE_WINDOW_MS = 120_000;

/** Seeded by `mise run seed`. Only used by the dev-login form. */
export const SEEDED_USERS = [
  { id: "dev-user-1", label: "Alex Tan", role: "participant" },
  { id: "dev-organizer-1", label: "Priya Raman", role: "organiser" },
] as const;

/** Simulated request latency for the mock client, in milliseconds. */
export const MOCK_LATENCY_MS: readonly [number, number] = [180, 520];

/**
 * Where the GeekyKey screens live, per API agreement 2 ("Base URLs"). The Event
 * screens link across sites, so this is an absolute URL, not a router path.
 */
export const GEEKYKEY_SCREENS_URL =
  import.meta.env.VITE_GEEKYKEY_PUBLIC_URL ??
  (import.meta.env.PROD ? "https://key.geekshacking.com/" : "http://localhost:5174/");
