ALTER TABLE pending_events ADD COLUMN channel TEXT NOT NULL DEFAULT 'screen';
ALTER TABLE users ADD COLUMN safari_seen_at TEXT;
ALTER TABLE users ADD COLUMN safari_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN safari_enabled_at TEXT;
