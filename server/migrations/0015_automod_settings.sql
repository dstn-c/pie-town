-- Key-value site settings controlled by moderators in /admin/ (e.g. automod_enabled).
CREATE TABLE IF NOT EXISTS site_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
INSERT OR IGNORE INTO site_settings (key, value, updated_at, updated_by)
VALUES ('automod_enabled', '1', '2026-12-13T00:00:00Z', 'migration');
