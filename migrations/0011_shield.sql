-- Sunshine Shield (Dec 17): an alert seen while Shield covered every screen and muted audio. Reported at digest level
-- with a note to check in. 1 when shielded; NULL otherwise and from older apps.
ALTER TABLE pending_events ADD COLUMN shielded INTEGER;
ALTER TABLE alerts ADD COLUMN shielded INTEGER;
