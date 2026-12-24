import { migrate, refuseChangedMigrations } from "../src/db/migrate.ts";

const url = process.env.TIDB_MIGRATION_URL;
if (!url) throw new Error("Set TIDB_MIGRATION_URL for this event");
await refuseChangedMigrations(url);
await migrate(url);
