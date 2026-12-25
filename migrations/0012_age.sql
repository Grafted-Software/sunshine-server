-- Ages 13 to 17 (Dec 24). NULL is an account from before the question, treated as an adult. 'teen' gets reports only while a
-- parent or guardian is a confirmed partner; 'teen_region' is a teen where Sunshine isn't open to teens yet.
ALTER TABLE users ADD COLUMN age_group TEXT;
-- When this partner confirmed as the user's parent or guardian.
ALTER TABLE partners ADD COLUMN guardian_at TEXT;
