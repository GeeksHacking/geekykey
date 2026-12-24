/** Compare a schema-only install with the complete migration history in two disposable local databases. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createConnection, type RowDataPacket } from "mysql2/promise";
import { migrate, refuseChangedMigrations } from "../src/db/migrate.ts";
import { LOCAL_ROOT } from "./local-tidb.ts";

const kit = join(dirname(createRequire(import.meta.url).resolve("drizzle-kit")), "bin.cjs");
function exportSchema(config: string) {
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
const full = exportSchema("drizzle.config.ts");
const starter = exportSchema("drizzle.starter.config.ts");
const shared = /^CREATE TABLE `(tokens|token_kinds)` /;
assert.equal(full.filter((statement) => shared.test(statement)).length, 2);
assert.deepEqual(
  starter,
  full.filter(
    (statement) =>
      !shared.test(statement) && !statement.startsWith("CREATE INDEX `tokens_user_id_idx`"),
  ),
);
const suffix = randomUUID().replaceAll("-", "");
const baseline = "baseline_" + suffix;
const history = "history_" + suffix;
const db = await createConnection(LOCAL_ROOT);
const created: string[] = [];
async function structure(database: string) {
  const read = async (table: string, fields: string) => {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT ${fields} FROM information_schema.${table} WHERE table_schema = ? AND table_name <> '__drizzle_migrations'`,
      [database],
    );
    assert.ok(rows.length);
    return rows.map((row) => JSON.stringify(row)).sort();
  };
  return {
    columns: await read(
      "columns",
      "table_name,column_name,column_type,is_nullable,column_default,extra,collation_name",
    ),
    indexes: await read(
      "statistics",
      "table_name,index_name,non_unique,seq_in_index,column_name,sub_part,index_type",
    ),
  };
}
try {
  for (const name of [baseline, history]) {
    await db.query("CREATE DATABASE ??", [name]);
    created.push(name);
  }
  await db.query("USE ??", [baseline]);
  for (const statement of full) {
    await db.query(statement);
  }
  const options = { ...LOCAL_ROOT, database: history };
  await migrate(options);
  await refuseChangedMigrations(options);
  const schema = await structure(history);
  assert.deepEqual(await structure(baseline), schema);
  for (const database of created) {
    const [tables] = await db.query<RowDataPacket[]>("SHOW TABLES FROM ??", [database]);
    for (const table of tables) {
      const name = Object.values(table)[0];
      if (name === "__drizzle_migrations") continue;
      const [rows] = await db.query<RowDataPacket[]>("SELECT 1 FROM ??.?? LIMIT 1", [
        database,
        name,
      ]);
      assert.equal(rows.length, 0, `${database}.${name} has seed data`);
    }
  }
  console.log(
    `Empty databases match on ${schema.columns.length} columns and ${schema.indexes.length} index entries.`,
  );
} finally {
  for (const name of created) await db.query("DROP DATABASE ??", [name]);
  await db.end();
}
