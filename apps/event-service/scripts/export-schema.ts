import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const kit = join(dirname(createRequire(import.meta.url).resolve("drizzle-kit")), "bin.cjs");
export function exportSchema(config: string) {
  const output = execFileSync(process.execPath, [kit, "export", "--sql", "--config", config], {
    cwd: join(import.meta.dirname, ".."),
    encoding: "utf8",
  });
  // Drizzle prints the paths it read before the DDL.
  const start = output.search(/^CREATE TABLE /m);
  assert.ok(start >= 0, "Drizzle did not export a schema");
  return output
    .slice(start)
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
}
