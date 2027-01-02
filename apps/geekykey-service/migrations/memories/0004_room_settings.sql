CREATE TABLE room_settings (
  environment TEXT NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  revision INTEGER NOT NULL,
  offline_visits INTEGER NOT NULL,
  show_origins INTEGER NOT NULL,
  PRIMARY KEY (environment, issuer, subject)
) WITHOUT ROWID;

-- A preview carries no scene. A settings commit advances the revision,
-- invalidating all outstanding previews for the old revision at once.
CREATE TABLE room_previews (
  id TEXT PRIMARY KEY,
  environment TEXT NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  settings_revision INTEGER NOT NULL,
  layout_revision INTEGER NOT NULL,
  artwork_revision INTEGER NOT NULL,
  show_origins INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (environment, issuer, subject)
    REFERENCES memory_spaces(environment, issuer, subject) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX room_preview_expiry ON room_previews(expires_at);
