-- Up Migration
-- When the ask came that a run waits on (automations spec 5.9). `detail`
-- holds the ask in words, and `waited_ms` the waits that are over.
ALTER TABLE automation_runs ADD COLUMN waits_since timestamptz;
UPDATE automation_runs SET waits_since = coalesce(started_at, due_at)
  WHERE outcome = 'waits';
ALTER TABLE automation_runs ADD CONSTRAINT automation_runs_waits_since_given
  CHECK ((waits_since IS NOT NULL) = coalesce(outcome = 'waits', false));

-- Down Migration
ALTER TABLE automation_runs DROP COLUMN waits_since;
