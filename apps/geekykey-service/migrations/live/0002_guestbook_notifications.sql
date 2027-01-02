-- Apply after visits/0002_guestbook.sql. Record only the host and resource.
-- Deletions include author removal, retention trimming and owner clears.
CREATE TRIGGER live_guestbook_insert AFTER INSERT ON guestbook_entries BEGIN
  INSERT INTO account_changes(account,resource) VALUES(NEW.host,'guestbook');
END;
CREATE TRIGGER live_guestbook_delete AFTER DELETE ON guestbook_entries
WHEN EXISTS (SELECT 1 FROM social_accounts WHERE account=OLD.host) BEGIN
  INSERT INTO account_changes(account,resource) VALUES(OLD.host,'guestbook');
END;
