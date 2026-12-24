import { connectionOptions } from "../src/db/pool.ts";
import { migrate, refuseChangedMigrations } from "../src/db/migrate.ts";

const url = process.env.TIDB_MIGRATION_URL;
if (!url) throw new Error("Set TIDB_MIGRATION_URL for this event");
const db = connectionOptions(url);
await refuseChangedMigrations(db);
await migrate(db);
