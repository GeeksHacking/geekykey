import { defineConfig } from "drizzle-kit";
import starter from "./drizzle.starter.config.ts";

// The deployed journal covers both schemas. Never generate drops for the shared tables.
export default defineConfig({
  dialect: "mysql",
  schema: [...starter.schema, "./src/claims-stand-in/schema.ts"],
  out: "./drizzle",
});
