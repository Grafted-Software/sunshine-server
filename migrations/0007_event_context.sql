-- What decided each alert, so reports can say it plainly (Nov 3). Labels only, never content; NULL from older apps.
-- cause (the contract's `trigger`; TRIGGER is an SQL keyword): explicit | suggestive | nudity_check | keyword | test
-- detail: the kind of suggestive content (swimwear, underwear, revealing) or the word from Soulair's own lists
-- found: image | video | page_text | address | screen | screen_text | window_title
-- looks: 1 seen once, 2 confirmed on a second look or capture
-- agreement: two_models | one_model (images)
ALTER TABLE pending_events ADD COLUMN cause TEXT;
ALTER TABLE pending_events ADD COLUMN detail TEXT;
ALTER TABLE pending_events ADD COLUMN found TEXT;
ALTER TABLE pending_events ADD COLUMN looks INTEGER;
ALTER TABLE pending_events ADD COLUMN agreement TEXT;
