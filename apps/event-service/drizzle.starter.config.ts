import type { Config } from "drizzle-kit";

// Export only. Keep starter snapshots away from the deployed migration journal.
export default {
  dialect: "mysql",
  schema: [
    "./src/event/schema.ts",
    "./src/games/connections/schema.ts",
    "./src/games/team-duels/schema.ts",
    "./src/games/relay/schema.ts",
    "./src/games/open-seat/schema.ts",
    "./src/games/hint-hunt/schema.ts",
  ],
  out: "./dist/starter-schema",
} satisfies Config;
