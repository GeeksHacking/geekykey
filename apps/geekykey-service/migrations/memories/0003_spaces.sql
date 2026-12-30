CREATE TABLE memory_spaces (
  environment TEXT NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  revision INTEGER NOT NULL,
  space TEXT NOT NULL CHECK(json_valid(space)),
  PRIMARY KEY (environment, issuer, subject)
);

-- Keep the revision so a stale tab cannot restore a discarded layout.
CREATE TRIGGER memory_clear_space AFTER DELETE ON memory_collections
BEGIN
  UPDATE memory_spaces SET space = 'null', revision = revision + 1
  WHERE environment = OLD.environment AND issuer = OLD.issuer AND subject = OLD.subject
    AND OLD.event_id IN (
      json_extract(space, '$.theme_event_id'),
      json_extract(space, '$.avatar.event_id'),
      json_extract(space, '$.layout.left.event_id'),
      json_extract(space, '$.layout.right.event_id')
    );
END;
