-- Apply after visits. A missing object must never restart a running game.
CREATE TABLE live_visits (
  id TEXT PRIMARY KEY NOT NULL REFERENCES visits ON DELETE CASCADE
);

-- Deliver invalidations only. No names, block status or request contents.
CREATE TABLE account_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  account TEXT NOT NULL,
  resource TEXT
);
CREATE TRIGGER live_logout AFTER DELETE ON visit_sessions BEGIN
  INSERT INTO account_changes(account) VALUES(OLD.account);
END;
CREATE TRIGGER live_request AFTER INSERT ON social_pairs BEGIN
  INSERT INTO account_changes(account,resource) VALUES(NEW.sender,'requests'),(NEW.recipient,'requests');
END;
CREATE TRIGGER live_accept AFTER UPDATE OF friend_id ON social_pairs BEGIN
  INSERT INTO account_changes(account,resource) VALUES(NEW.sender,'requests'),(NEW.recipient,'requests'),
    (NEW.sender,'friends'),(NEW.recipient,'friends');
END;
CREATE TRIGGER live_remove AFTER DELETE ON social_pairs BEGIN
  INSERT INTO account_changes(account,resource)
    SELECT OLD.sender,iif(OLD.friend_id IS NULL,'requests','friends')
    UNION ALL SELECT OLD.recipient,iif(OLD.friend_id IS NULL,'requests','friends');
END;
