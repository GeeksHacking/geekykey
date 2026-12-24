import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const path = join(process.cwd(), "apps/event-web/dist-starter");
const files = readdirSync(path, { recursive: true, encoding: "utf8" });
assert.ok(files.includes("index.html"));
const bundled = files
  .filter((file) => /\.(html|js|css)$/.test(file))
  .map((file) => readFileSync(join(path, file), "utf8"))
  .join("\n");
assert.ok(bundled.includes("/api/v1/me"), "Missing the live client");
for (const marker of [
  "what-stays",
  ".booth-print",
  "What stays and what changes each event",
  "gh-logo-",
  "17 November 2026",
  "at the showcase",
  "Booth 1",
  "Booth 2",
  "Alex Tan",
  "Priya Raman",
  "mockRound",
]) {
  assert.ok(
    !bundled.includes(marker) && !files.some((file) => file.includes(marker)),
    "Unexpected event content: " + marker,
  );
}
