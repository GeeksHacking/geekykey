CREATE TABLE memory_collections (
  environment TEXT NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  event_id TEXT NOT NULL,
  title TEXT NOT NULL,
  release_id TEXT NOT NULL,
  avatar TEXT NOT NULL DEFAULT 'null',
  layout TEXT NOT NULL DEFAULT 'null',
  revision INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (environment, issuer, subject, event_id)
);

CREATE TABLE memory_items (
  environment TEXT NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  event_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  PRIMARY KEY (environment, issuer, subject, event_id, item_id),
  FOREIGN KEY (environment, issuer, subject, event_id)
    REFERENCES memory_collections (environment, issuer, subject, event_id)
);

CREATE TABLE memory_receipts (
  environment TEXT NOT NULL,
  event_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  evidence_ref TEXT NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  receipt_id TEXT NOT NULL,
  request TEXT NOT NULL,
  activation_title TEXT,
  PRIMARY KEY (environment, event_id, operation_id),
  UNIQUE (environment, evidence_ref)
);

-- Only a new receipt can change the collection. A failed item insert also
-- rolls back the activation and releases the operation and evidence keys.
CREATE TRIGGER memory_apply_grant AFTER INSERT ON memory_receipts
BEGIN
  INSERT INTO memory_collections (environment, issuer, subject, event_id, title, release_id)
    SELECT NEW.environment, NEW.issuer, NEW.subject, NEW.event_id,
           NEW.activation_title, json_extract(NEW.request, '$.release_id')
    WHERE NEW.activation_title IS NOT NULL
    ON CONFLICT (environment, issuer, subject, event_id) DO NOTHING;

  INSERT INTO memory_items (environment, issuer, subject, event_id, item_id)
    SELECT NEW.environment, NEW.issuer, NEW.subject, NEW.event_id, value
    FROM json_each(NEW.request, '$.grant.item_ids') WHERE true
    ON CONFLICT (environment, issuer, subject, event_id, item_id) DO NOTHING;
END;
