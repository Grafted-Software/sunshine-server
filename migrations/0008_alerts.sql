-- Alerts kept after their report is sent, for the app's Reports list (Nov 3): the user sees every alert their
-- partners were sent, worded as the emails word it. Copied from pending_events when a digest goes out; pruned after
-- the server's alert retention (30 days). Labels only, as pending_events.
CREATE TABLE alerts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  at TEXT NOT NULL,
  source TEXT NOT NULL,
  category TEXT NOT NULL,
  score REAL NOT NULL,
  tier TEXT NOT NULL,
  channel TEXT NOT NULL,
  platform TEXT,
  cause TEXT,
  detail TEXT,
  found TEXT,
  looks INTEGER,
  agreement TEXT,
  emailed_at TEXT,
  reported_at TEXT NOT NULL
);
CREATE INDEX alerts_user ON alerts (user_id, at);
