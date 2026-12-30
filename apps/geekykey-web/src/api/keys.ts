/*
  Every TanStack Query key in the app, in one place, so invalidation after a
  mutation is a lookup rather than a guess. Keys are hierarchical: invalidating
  ["token"] hits every token query regardless of which UID is in the key.
*/
export const queryKeys = {
  me: ["me"] as const,
  memories: (user: string) => ["memories", user] as const,
  memory: (user: string, event: string, release: string) =>
    ["memories", user, event, release] as const,
  space: (user: string) => ["space", user] as const,
  token: (uid: string) => ["token", uid] as const,
  kindTokens: ["token-kinds", "tokens"] as const,
  tokenKinds: ["token-kinds"] as const,
} as const;
