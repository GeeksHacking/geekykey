-- Entries outlive visits and friendships. Only the two account lifetimes matter.
CREATE TABLE guestbook_entries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  host TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  author TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('wave','heart','water')),
  asset TEXT,
  created INTEGER NOT NULL,
  CHECK((kind='water')=(asset IS NOT NULL))
);
CREATE INDEX guestbook_order ON guestbook_entries(host,seq);
CREATE INDEX guestbook_author ON guestbook_entries(author);
CREATE TRIGGER guestbook_trim AFTER INSERT ON guestbook_entries BEGIN
 DELETE FROM guestbook_entries WHERE seq IN (
   SELECT seq FROM guestbook_entries WHERE host=NEW.host ORDER BY seq DESC LIMIT -1 OFFSET 12
 );
END;

-- Only the guest seat writes. A clear or eviction leaves no replayable content.
CREATE TABLE guestbook_operations (
  visit TEXT NOT NULL REFERENCES visits ON DELETE CASCADE,
  operation TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  target TEXT NOT NULL,
  entry TEXT NOT NULL UNIQUE,
  PRIMARY KEY(visit,operation),
  UNIQUE(visit,target)
);
