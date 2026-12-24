/** In an extracted event, run without --compare-history against its own drizzle/ only. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { createConnection, type RowDataPacket } from "mysql2/promise";
import { migrate, refuseChangedMigrations } from "../src/db/migrate.ts";
import { exportSchema } from "./export-schema.ts";
import { LOCAL_ROOT } from "./local-tidb.ts";

const { values } = parseArgs({
  options: { "compare-history": { type: "boolean" }, port: { type: "string" } },
});
const compareHistory = values["compare-history"];
const root = { ...LOCAL_ROOT, port: Number(values.port ?? LOCAL_ROOT.port) };
assert.ok(Number.isInteger(root.port) && root.port > 0 && root.port <= 65535);
const folder = join(import.meta.dirname, "..", compareHistory ? "drizzle-starter" : "drizzle");
const schema = exportSchema(compareHistory ? "drizzle.starter.config.ts" : "drizzle.config.ts");
const migrations = readMigrationFiles({ migrationsFolder: folder });
assert.ok(migrations.length);
const db = await createConnection(root);
const created: string[] = [];

async function createDatabase(prefix: string) {
  const name = prefix + "_" + randomUUID().replaceAll("-", "");
  await db.query("CREATE DATABASE ??", [name]);
  created.push(name);
  return name;
}

async function structure(database: string) {
  const [tables] = await db.query<RowDataPacket[]>("SHOW TABLES FROM ??", [database]);
  const definitions = new Map<string, string[]>();
  for (const table of tables) {
    const name = Object.values(table)[0];
    if (name === "__drizzle_migrations") continue;
    const [rows] = await db.query<RowDataPacket[]>("SELECT 1 FROM ??.?? LIMIT 1", [database, name]);
    assert.equal(rows.length, 0, `${database}.${name} has seed data`);
    const [ddl] = await db.query<RowDataPacket[]>("SHOW CREATE TABLE ??.??", [database, name]);
    // ALTERs in the original history left columns and indexes in a different order.
    // Keep order within composite keys, foreign key actions and TiDB table options.
    definitions.set(name, ddl[0]["Create Table"].split(/,?\n/).sort());
  }
  return definitions;
}

try {
  const database = await createDatabase("starter");
  const options = { ...root, database };
  for (let pass = 0; pass < 2; pass++) {
    await migrate(options, folder);
    await refuseChangedMigrations(options, folder);
    const [rows] = await db.query<RowDataPacket[]>(
      "SELECT hash FROM ??.__drizzle_migrations ORDER BY created_at",
      [database],
    );
    assert.deepEqual(
      rows.map((row) => row.hash),
      migrations.map((file) => file.hash),
    );
  }
  const actual = await structure(database);
  for (const name of ["tokens", "token_kinds"]) assert.ok(!actual.has(name), name);
  assert.ok(actual.get("taps")?.some((line) => line.includes("AUTO_ID_CACHE=1 ")));

  const expected = await createDatabase("event_schema");
  await db.query("USE ??", [expected]);
  for (const statement of schema) {
    // Drizzle cannot declare the TiDB option needed for monotonically increasing tap IDs.
    await db.query(
      statement.startsWith("CREATE TABLE `taps` ")
        ? statement + " /*T! AUTO_ID_CACHE=1 */"
        : statement,
    );
  }
  assert.deepEqual(actual, await structure(expected));

  if (compareHistory) {
    const history = await createDatabase("history");
    await migrate({ ...root, database: history });
    const original = await structure(history);
    for (const name of ["tokens", "token_kinds"]) assert.ok(original.delete(name), name);
    assert.deepEqual(actual, original);
  }
  console.log(
    `${actual.size} empty event tables match the schema${compareHistory ? " and migration history" : ""}. No shared tables.`,
  );
} finally {
  try {
    for (const name of created) await db.query("DROP DATABASE ??", [name]);
  } finally {
    await db.end();
  }
}
