-- Apply after memories and social. Session IDs are internal handles, never cookies.
CREATE TABLE visit_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  account TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE TABLE visit_devices (
  id TEXT PRIMARY KEY NOT NULL,
  session TEXT NOT NULL REFERENCES visit_sessions ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('account','visit')),
  until_ms INTEGER NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX visit_device_session ON visit_devices(session);
CREATE TABLE visit_absence (
  account TEXT PRIMARY KEY REFERENCES social_accounts ON DELETE CASCADE,
  after_ms INTEGER NOT NULL,
  until_ms INTEGER NOT NULL
);
CREATE TABLE visits (
  id TEXT PRIMARY KEY NOT NULL,
  friend_id TEXT UNIQUE NOT NULL REFERENCES social_pairs(friend_id) ON DELETE CASCADE,
  host TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  guest TEXT NOT NULL REFERENCES social_accounts ON DELETE CASCADE,
  host_session TEXT REFERENCES visit_sessions ON DELETE CASCADE,
  guest_session TEXT REFERENCES visit_sessions ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK(mode IN ('invite','doorbell','offline')),
  activity TEXT NOT NULL CHECK(activity IN ('room','greenhouse')),
  state TEXT NOT NULL CHECK(state IN ('pending','active')),
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  CHECK(host<>guest AND (mode!='offline' OR (activity='room' AND state='active')))
);
CREATE INDEX visit_host ON visits(host,created);
CREATE INDEX visit_guest ON visits(guest,created);
CREATE VIEW visit_online AS
 SELECT d.*,s.account,min(s.expires,d.until_ms) deadline FROM visit_devices d
 JOIN visit_sessions s ON s.id=d.session
 WHERE d.ready=1 AND min(s.expires,d.until_ms)>CAST(unixepoch('subsec')*1000 AS INTEGER);

CREATE VIEW visit_rooms AS
 SELECT json_array(m.environment,m.issuer,m.subject) owner,m.revision layout,
 coalesce(r.revision,0) settings,coalesce(r.offline_visits,0) offline,
 coalesce(r.show_origins,0) origins FROM memory_spaces m
 LEFT JOIN room_settings r USING(environment,issuer,subject) WHERE m.space!='null';

CREATE VIEW current_visits AS
 SELECT v.*,r.layout,r.settings,min(v.expires,coalesce(h.expires,v.expires),
 coalesce(g.expires,v.expires)) deadline FROM visits v
 JOIN social_contacts c ON c.account=v.host AND c.peer=v.guest AND c.friend_id=v.friend_id
 JOIN visit_rooms r ON r.owner=v.host
 LEFT JOIN visit_sessions h ON h.id=v.host_session AND h.account=v.host
 LEFT JOIN visit_sessions g ON g.id=v.guest_session AND g.account=v.guest
 WHERE (v.host_session IS NULL OR h.id IS NOT NULL)
 AND (v.guest_session IS NULL OR g.id IS NOT NULL)
 AND min(v.expires,coalesce(h.expires,v.expires),coalesce(g.expires,v.expires))>CAST(unixepoch('subsec')*1000 AS INTEGER)
 AND NOT EXISTS(SELECT 1 FROM social_denied WHERE account=v.host AND peer=v.guest)
 AND (v.mode!='offline' OR (r.offline=1
 AND EXISTS(SELECT 1 FROM visit_online WHERE session=v.guest_session AND kind='account')
 AND NOT EXISTS(SELECT 1 FROM visit_online WHERE account=v.host)));

-- A committed change wakes both account coordinators and the visit coordinator.
CREATE TABLE visit_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL, host TEXT NOT NULL, guest TEXT NOT NULL, reason TEXT
);
CREATE TRIGGER visit_created AFTER INSERT ON visits BEGIN
 INSERT INTO visit_changes(id,host,guest,reason) VALUES(NEW.id,NEW.host,NEW.guest,NULL);
END;
CREATE TRIGGER visit_accepted AFTER UPDATE OF state ON visits BEGIN
 INSERT INTO visit_changes(id,host,guest,reason) VALUES(NEW.id,NEW.host,NEW.guest,NULL);
END;
-- Preserve the deadline before the session cascade removes its evidence.
CREATE TRIGGER visit_session_expiry BEFORE DELETE ON visit_sessions
WHEN OLD.expires<=CAST(unixepoch('subsec')*1000 AS INTEGER) BEGIN
 UPDATE visits SET expires=min(expires,OLD.expires)
 WHERE host_session=OLD.id OR guest_session=OLD.id;
END;
CREATE TRIGGER visit_ended AFTER DELETE ON visits BEGIN
 INSERT INTO visit_changes(id,host,guest,reason) VALUES(OLD.id,OLD.host,OLD.guest,
  CASE WHEN OLD.expires<=CAST(unixepoch('subsec')*1000 AS INTEGER) THEN 'expired' ELSE 'unavailable' END);
END;
CREATE TRIGGER visit_return AFTER INSERT ON visit_devices BEGIN
 INSERT INTO visit_absence SELECT account,NEW.until_ms+30000,0 FROM visit_sessions WHERE id=NEW.session
 ON CONFLICT(account) DO UPDATE SET after_ms=max(after_ms,excluded.after_ms),until_ms=0;
 DELETE FROM visits WHERE mode='offline' AND host=(SELECT account FROM visit_sessions WHERE id=NEW.session);
END;
CREATE TRIGGER visit_disconnect AFTER DELETE ON visit_devices BEGIN
 DELETE FROM visits WHERE mode='offline' AND guest_session=OLD.session
 AND NOT EXISTS(SELECT 1 FROM visit_online WHERE session=OLD.session AND kind='account');
END;
CREATE TRIGGER visit_policy AFTER UPDATE ON room_settings BEGIN
 DELETE FROM visits WHERE host=json_array(NEW.environment,NEW.issuer,NEW.subject)
 AND mode='offline' AND NEW.offline_visits=0;
 INSERT INTO visit_changes(id,host,guest,reason)
 SELECT id,host,guest,NULL FROM visits WHERE host=json_array(NEW.environment,NEW.issuer,NEW.subject);
END;
CREATE TRIGGER visit_layout AFTER UPDATE ON memory_spaces BEGIN
 DELETE FROM visits WHERE host=json_array(NEW.environment,NEW.issuer,NEW.subject) AND NEW.space='null';
 INSERT INTO visit_changes(id,host,guest,reason)
 SELECT id,host,guest,NULL FROM visits WHERE host=json_array(NEW.environment,NEW.issuer,NEW.subject);
END;
CREATE TRIGGER visit_clear AFTER DELETE ON memory_spaces BEGIN
 DELETE FROM visits WHERE host=json_array(OLD.environment,OLD.issuer,OLD.subject);
END;
CREATE TRIGGER visit_renew AFTER UPDATE ON visit_devices BEGIN
 UPDATE visit_absence SET after_ms=max(after_ms,NEW.until_ms+30000),until_ms=0
 WHERE account=(SELECT account FROM visit_sessions WHERE id=NEW.session);
END;
CREATE TRIGGER visit_policy_initial AFTER INSERT ON room_settings BEGIN
 INSERT INTO visit_changes(id,host,guest,reason)
 SELECT id,host,guest,NULL FROM visits WHERE host=json_array(NEW.environment,NEW.issuer,NEW.subject);
END;

CREATE TRIGGER visit_policy_deleted AFTER DELETE ON room_settings BEGIN
 DELETE FROM visits WHERE host=json_array(OLD.environment,OLD.issuer,OLD.subject) AND mode='offline';
 INSERT INTO visit_changes(id,host,guest,reason)
 SELECT id,host,guest,NULL FROM visits WHERE host=json_array(OLD.environment,OLD.issuer,OLD.subject);
END;
