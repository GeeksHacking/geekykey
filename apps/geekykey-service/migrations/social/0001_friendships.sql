-- Provision only from the trusted Portal account lifecycle. Keys encode
-- [environment, exact issuer, stable subject]. No collection is required.
CREATE TABLE social_accounts (account TEXT PRIMARY KEY NOT NULL);

CREATE TABLE social_codes (
  creator TEXT PRIMARY KEY REFERENCES social_accounts ON DELETE CASCADE,
  id TEXT UNIQUE NOT NULL,
  digest TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  expires INTEGER NOT NULL
);

-- Keep only the replay digest until proof freshness has elapsed, even
-- after consumption, removal, blocking or account deletion.
CREATE TABLE social_proofs (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL);

CREATE TABLE social_encounters (
  digest TEXT PRIMARY KEY,
  a TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  b TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  handle_a TEXT UNIQUE NOT NULL,
  handle_b TEXT UNIQUE NOT NULL,
  offerer TEXT,
  name TEXT,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  CHECK (a <> b AND (offerer IS NULL OR offerer IN (a,b)))
);

CREATE TABLE social_pairs (
  request_id TEXT PRIMARY KEY NOT NULL,
  friend_id TEXT UNIQUE,
  sender TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  recipient TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  sender_name TEXT NOT NULL,
  recipient_name TEXT NOT NULL,
  sender_handle TEXT UNIQUE NOT NULL,
  recipient_handle TEXT UNIQUE NOT NULL,
  created INTEGER NOT NULL,
  expires INTEGER,
  CHECK (sender <> recipient AND (friend_id IS NULL) = (expires IS NOT NULL))
);
CREATE UNIQUE INDEX social_pair ON social_pairs(min(sender,recipient),max(sender,recipient));

CREATE TABLE social_grace (
  handle TEXT PRIMARY KEY,
  author TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  peer TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  name TEXT NOT NULL,
  expires INTEGER NOT NULL
);

-- A proof can arrive after a removal or unblock. Reject meetings that
-- predate the change until even the newest such proof has expired.
CREATE TABLE social_cutoffs (
  a TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  b TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  expires INTEGER NOT NULL,
  PRIMARY KEY (a,b)
);

CREATE TABLE social_blocks (
  id TEXT PRIMARY KEY,
  author TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  peer TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  handle TEXT NOT NULL,
  name TEXT NOT NULL,
  created INTEGER NOT NULL,
  UNIQUE(author,peer),
  CHECK (author <> peer)
);

CREATE INDEX social_outgoing ON social_pairs(sender,created);
CREATE INDEX social_incoming ON social_pairs(recipient,created);
CREATE INDEX social_first ON social_encounters(a,created);
CREATE INDEX social_second ON social_encounters(b,created);
CREATE INDEX social_blocked ON social_blocks(peer,author);

CREATE VIEW social_contacts AS
SELECT sender AS account, recipient AS peer, sender_handle AS handle, recipient_name AS name,
       'outgoing' AS direction, request_id, friend_id, created, expires FROM social_pairs
UNION ALL
SELECT recipient, sender, recipient_handle, sender_name, 'incoming',
       request_id, friend_id, created, expires FROM social_pairs;

CREATE VIEW social_denied AS
SELECT author AS account, peer FROM social_blocks
UNION ALL SELECT peer, author FROM social_blocks;

-- A visit can reference the unique friend_id with ON DELETE CASCADE.
-- Preserve block capabilities only while both accounts still exist.
CREATE TRIGGER social_remove AFTER DELETE ON social_pairs
WHEN OLD.friend_id IS NOT NULL
BEGIN
  INSERT INTO social_grace
    SELECT OLD.sender_handle, OLD.sender, OLD.recipient, OLD.recipient_name,
           CAST(unixepoch('subsec')*1000 AS INTEGER)+600000
    WHERE (SELECT count(*) FROM social_accounts WHERE account IN (OLD.sender, OLD.recipient))=2;
  INSERT INTO social_grace
    SELECT OLD.recipient_handle, OLD.recipient, OLD.sender, OLD.sender_name,
           CAST(unixepoch('subsec')*1000 AS INTEGER)+600000
    WHERE (SELECT count(*) FROM social_accounts WHERE account IN (OLD.sender, OLD.recipient))=2;
  INSERT INTO social_cutoffs
    SELECT min(OLD.sender,OLD.recipient), max(OLD.sender,OLD.recipient), CAST(unixepoch('subsec')*1000 AS INTEGER)+300000
    WHERE (SELECT count(*) FROM social_accounts WHERE account IN (OLD.sender,OLD.recipient))=2
    ON CONFLICT(a,b) DO UPDATE SET expires=excluded.expires;
  DELETE FROM social_codes WHERE creator IN (OLD.sender,OLD.recipient);
  DELETE FROM social_encounters WHERE a IN (OLD.sender,OLD.recipient) AND b IN (OLD.sender,OLD.recipient);
END;

CREATE TRIGGER social_block AFTER INSERT ON social_blocks
BEGIN
  DELETE FROM social_pairs WHERE sender IN (NEW.author,NEW.peer) AND recipient IN (NEW.author,NEW.peer);
  DELETE FROM social_codes WHERE creator IN (NEW.author,NEW.peer);
  DELETE FROM social_encounters WHERE a IN (NEW.author,NEW.peer) AND b IN (NEW.author,NEW.peer);
END;

CREATE TRIGGER social_remember AFTER INSERT ON social_encounters
BEGIN
  INSERT INTO social_proofs VALUES (NEW.digest,NEW.expires);
END;

CREATE TRIGGER social_unblock AFTER DELETE ON social_blocks
BEGIN
  INSERT INTO social_cutoffs
    SELECT min(OLD.author,OLD.peer), max(OLD.author,OLD.peer), CAST(unixepoch('subsec')*1000 AS INTEGER)+300000
    WHERE (SELECT count(*) FROM social_accounts WHERE account IN (OLD.author,OLD.peer))=2
    ON CONFLICT(a,b) DO UPDATE SET expires=excluded.expires;
  DELETE FROM social_codes WHERE creator IN (OLD.author,OLD.peer);
END;
