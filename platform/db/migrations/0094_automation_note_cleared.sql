-- Up Migration
-- When the owner last cleared the note of an automation (automations spec
-- 5.8). A Mac that was away can send a note that a run wrote before that
-- time. Without this column, that note comes back in the next run.
ALTER TABLE automations ADD COLUMN note_cleared_at timestamptz;

-- Down Migration
ALTER TABLE automations DROP COLUMN note_cleared_at;
