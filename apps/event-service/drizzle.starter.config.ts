import type { Config } from "drizzle-kit";

// Fresh events have their own journal. Existing deployments keep drizzle/.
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
  out: "./drizzle-starter",
} satisfies Config;
