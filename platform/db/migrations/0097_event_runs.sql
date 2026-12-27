-- Up Migration
-- A run of an event trigger gets each event that waits (event triggers spec
-- 5.8 and 5.12). A missed or a skipped row counts its events the same way.
ALTER TABLE automation_runs
  ADD COLUMN events integer CHECK (events > 0),
  -- The events in words. `detail` holds what the run answered.
  ADD COLUMN event_words text CHECK (char_length(event_words) <= 200),
  -- The run got the events of an absence of its runner.
  ADD COLUMN catch_up boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT automation_runs_events_in_words
    CHECK ((events IS NULL) = (event_words IS NULL));

-- When the owner last resumed the automation, or gave it another trigger. An
-- event from before that time starts nothing (spec 5.6).
ALTER TABLE automations ADD COLUMN events_since timestamptz;

-- A reminder with an event trigger and no thread still needs a runner: the
-- one that reads GitHub (spec 5.8).
ALTER TABLE automations DROP CONSTRAINT automations_kind_columns;
ALTER TABLE automations ADD CONSTRAINT automations_kind_columns CHECK (
  (kind = 'run'
    AND num_nulls(runner, result, provider, model, permission_mode, quiet,
      daily_cap) = 0)
  OR (kind = 'reminder'
    AND num_nonnulls(place, result, provider, model, effort,
      permission_mode, quiet, daily_cap, note) = 0
    AND (thread IS NULL OR runner IS NOT NULL))
);

-- Down Migration
UPDATE automations SET runner = NULL
  WHERE kind = 'reminder' AND thread IS NULL;
ALTER TABLE automations DROP CONSTRAINT automations_kind_columns;
ALTER TABLE automations ADD CONSTRAINT automations_kind_columns CHECK (
  (kind = 'run'
    AND num_nulls(runner, result, provider, model, permission_mode, quiet,
      daily_cap) = 0)
  OR (kind = 'reminder'
    AND num_nonnulls(place, result, provider, model, effort,
      permission_mode, quiet, daily_cap, note) = 0
    AND (runner IS NULL) = (thread IS NULL))
);
ALTER TABLE automations DROP COLUMN events_since;
ALTER TABLE automation_runs
  DROP CONSTRAINT automation_runs_events_in_words,
  DROP COLUMN catch_up,
  DROP COLUMN event_words,
  DROP COLUMN events;
