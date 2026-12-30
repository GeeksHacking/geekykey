CREATE TABLE memory_releases (
  environment TEXT NOT NULL,
  event_id TEXT NOT NULL,
  release_id TEXT NOT NULL,
  manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json)),
  PRIMARY KEY (environment, event_id, release_id)
) WITHOUT ROWID;
