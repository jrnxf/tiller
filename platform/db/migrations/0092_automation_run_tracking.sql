-- Up Migration
-- What the runner named in its last `hello` (`RUNNER_FEATURES`), as a list of
-- names. A run of an automation in an existing thread needs one of them
-- (automations spec 5.4). A runner that sent no list has none.
ALTER TABLE hub_runners ADD COLUMN features json NOT NULL DEFAULT '[]';

-- The run tracker reads the open runs of one thread after each write of its
-- copy (automations spec 5.4).
CREATE INDEX automation_runs_open_thread_idx ON automation_runs (thread)
  WHERE ended_at IS NULL AND (outcome IS NULL OR outcome = 'waits');

-- Down Migration
DROP INDEX automation_runs_open_thread_idx;
ALTER TABLE hub_runners DROP COLUMN features;
