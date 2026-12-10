-- Auto-publish (PLAN §5b phase 4): routes remember when they last changed, so a scheduled job
-- can publish the ones that have been quiet for a while (src/autopublish.ts).
ALTER TABLE routes ADD COLUMN changed_at TEXT;          -- when changed_since last went to 1
ALTER TABLE routes ADD COLUMN auto_publish INTEGER NOT NULL DEFAULT 1;  -- 0 = only by hand
UPDATE routes SET changed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE changed_since = 1;

CREATE TRIGGER routes_changed_at AFTER UPDATE OF changed_since ON routes
WHEN NEW.changed_since = 1
BEGIN
  UPDATE routes SET changed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = NEW.id;
END;

CREATE TRIGGER routes_changed_at_insert AFTER INSERT ON routes
WHEN NEW.changed_since = 1
BEGIN
  UPDATE routes SET changed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = NEW.id;
END;
