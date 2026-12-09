CREATE TABLE users (
  id TEXT PRIMARY KEY,
  external_id TEXT UNIQUE,
  email TEXT,
  name TEXT NOT NULL,
  tz TEXT NOT NULL DEFAULT 'UTC',
  digest_freq TEXT NOT NULL DEFAULT 'daily',
  digest_hour INTEGER NOT NULL DEFAULT 21,
  threshold_digest REAL NOT NULL DEFAULT 0.6,
  threshold_urgent REAL NOT NULL DEFAULT 0.9,
  test_until TEXT,
  settings_changes TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE credentials (
  user_id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  pw_hash TEXT NOT NULL
);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  sharing INTEGER NOT NULL DEFAULT 0,
  last_sync_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX devices_user ON devices (user_id);

CREATE TABLE partners (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  token TEXT NOT NULL UNIQUE,
  UNIQUE (user_id, email)
);

CREATE TABLE pending_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  at TEXT NOT NULL,
  source TEXT NOT NULL,
  category TEXT NOT NULL,
  score REAL NOT NULL,
  tier TEXT NOT NULL,
  emailed_at TEXT,
  email_attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX pending_user ON pending_events (user_id, at);

CREATE TABLE gaps (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX gaps_device ON gaps (device_id, ended_at);
CREATE UNIQUE INDEX gaps_open ON gaps (device_id) WHERE ended_at IS NULL;

CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  flags_digest INTEGER NOT NULL,
  flags_urgent INTEGER NOT NULL,
  flags_test INTEGER NOT NULL,
  minutes_off INTEGER NOT NULL,
  emails_ok INTEGER NOT NULL,
  emails_failed INTEGER NOT NULL
);
CREATE INDEX reports_user ON reports (user_id, period_end);

CREATE TABLE login_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  challenge TEXT NOT NULL,
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
