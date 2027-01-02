import { z } from "zod";
import type { Activity } from "./visits.ts";

export const roles = ["host", "guest"] as const;
export type Role = (typeof roles)[number];
const steps = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
const operation_id = z.uuid().toLowerCase();
const round = z.string().min(1);
const command = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("walk"),
    operation_id,
    direction: z.enum(["north", "south", "east", "west"]),
  }),
  z.strictObject({ type: z.literal("wave"), operation_id }),
  z.strictObject({ type: z.literal("turn"), operation_id, round, tile: z.string().min(1) }),
  z.strictObject({ type: z.literal("share"), operation_id, round }),
]);
export function parseFrame(frame: string | ArrayBuffer) {
  let raw;
  if (
    typeof frame === "string" &&
    frame.length <= 1024 &&
    new TextEncoder().encode(frame).length <= 1024
  ) {
    try {
      raw = JSON.parse(frame);
    } catch {
      /* no readable ID */
    }
  }
  return {
    action: command.safeParse(raw).data,
    id: operation_id.safeParse(raw?.operation_id).data ?? null,
  };
}

// BAC-239's six pipes. The clue describes the other player's target.
// Both players must share and align their own three tiles.
const pipes = [
  [-1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
  [1, 0],
  [1, -1],
];
const clues = ["sun", "rain", "leaf"] as const;
const targets = { sun: [0, 1, 2], rain: [2, 3, 1], leaf: [3, 0, 2] };
const pick = () => clues[Math.floor(Math.random() * clues.length)];
export function start(activity: Activity) {
  return {
    players: { host: { x: 0, z: -2 }, guest: { x: -1, z: -1 } },
    puzzle:
      activity === "room"
        ? null
        : {
            round: crypto.randomUUID(),
            clues: { host: pick(), guest: pick() },
            shared: { host: false, guest: false },
            tiles: pipes.map((_, i) => ({
              id: String(i),
              role: i < 3 ? ("guest" as const) : ("host" as const),
              turns: 0,
            })),
            solved: false,
          },
  };
}
type Game = ReturnType<typeof start>;
const peer = (role: Role) => (role === "host" ? "guest" : "host");
export function board({ puzzle }: Game, role: Role) {
  if (!puzzle) return null;
  const { round, tiles, clues, shared, solved } = puzzle;
  return {
    round,
    tiles,
    clue: clues[role],
    shared_clue: shared[peer(role)] ? clues[peer(role)] : null,
    solved,
  };
}
export function play({ players, puzzle }: Game, role: Role, action: z.infer<typeof command>) {
  if (action.type === "wave") return true;
  if (action.type === "walk") {
    const [dx, dz] = steps[action.direction];
    const x = players[role].x + dx,
      z = players[role].z + dz;
    const other = players[peer(role)];
    const obstacles = puzzle
      ? [...pipes, [-2, 0], [2, -1]]
      : [
          [-1, 0],
          [1, 0],
        ];
    if (
      Math.abs(x) > 2 ||
      Math.abs(z) > 2 ||
      (x === other.x && z === other.z) ||
      obstacles.some(([a, b]) => x === a && z === b)
    )
      return false;
    players[role] = { x, z };
    return true;
  }
  if (!puzzle || puzzle.round !== action.round || puzzle.solved) return false;
  if (action.type === "turn") {
    const tile = puzzle.tiles.find((t) => t.id === action.tile && t.role === role);
    if (!tile) return false;
    tile.turns = (tile.turns + 1) % 4;
  } else {
    if (puzzle.shared[role]) return false;
    puzzle.shared[role] = true;
  }
  puzzle.solved =
    roles.every((r) => puzzle.shared[r]) &&
    puzzle.tiles.every((tile, i) => tile.turns === targets[puzzle.clues[peer(tile.role)]][i % 3]);
  return true;
}
