-- The user can mark an alert as a false alarm before its report goes out (Nov 5); the report shows the mark to their
-- partners. Once the report has gone out the alert can't be marked or unmarked.
-- false_alarm_at: when the user marked it; NULL when not marked. alerts keeps the mark the report showed.
ALTER TABLE pending_events ADD COLUMN false_alarm_at TEXT;
ALTER TABLE alerts ADD COLUMN false_alarm_at TEXT;
