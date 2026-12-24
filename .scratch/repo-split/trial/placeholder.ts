// Replace these simple shapes with the event's own art before offering avatars.
export const ART_SIZE = 64;
export const ART_CHARS = "0123";
export const ART_PALETTE = [
  ["#dba682", "skin"],
  ["#422f32", "hair"],
  ["#335e88", "suit"],
  ["#e5ac36", "item"],
] as const;

function block(x: number, y: number, width: number, height: number, colour: number) {
  return Array.from({ length: ART_SIZE }, (_, row) =>
    (row >= y && row < y + height ? ".".repeat(x) + String(colour).repeat(width) : "").padEnd(
      ART_SIZE,
      ".",
    ),
  );
}

const body = [
  ...block(21, 10, 22, 6, 1).slice(0, 16),
  ...block(21, 16, 22, 16, 0).slice(16, 32),
  ...block(16, 32, 32, 24, 2).slice(32),
];

function pieces(keys: readonly ("hat" | "monocle" | "feather" | "pearls" | "cane" | "glass")[]) {
  return keys.map((key, index) => ({ key, rows: block(18 + index * 8, 38, 4, 4, 3) }));
}

export const ART_CHARACTERS = [
  { key: "suit", body, pieces: pieces(["hat", "monocle", "cane", "glass"]) },
  { key: "dress", body, pieces: pieces(["feather", "pearls", "cane", "glass"]) },
] as const;

export const VOXEL_PALETTE = ART_PALETTE;
export const VOXEL_FIGURES = ART_CHARACTERS.map(({ key, pieces }) => ({
  key,
  parts: [{ key: "body", rows: body }, ...pieces].map(({ key, rows }) => ({
    key,
    erase: [],
    cubes: rows.flatMap((line, row) =>
      [...line].flatMap((pixel, col) => (pixel === "." ? [] : [row, col, 0, 1, Number(pixel)])),
    ),
  })),
}));
