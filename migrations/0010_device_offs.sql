-- Deliberate monitoring offs per device (Dec 15): a sign-out on any device, or monitoring turned off on a computer or
-- Android. Every one is an issue in the next report with how long it lasted; partners are emailed only if the device is
-- still off after a 2-minute grace (`notified_at` marks that the check ran, `emailed_at` that a partner got it).
-- kind: 'signed_out' (ends at the next sign-in from the same install) or 'screen' (ends when monitoring is back on).
CREATE TABLE device_offs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  notified_at TEXT,
  emailed_at TEXT
);
CREATE INDEX device_offs_user ON device_offs (user_id);
CREATE INDEX device_offs_device ON device_offs (device_id, ended_at);
