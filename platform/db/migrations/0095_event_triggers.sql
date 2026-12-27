-- Up Migration
-- An automation with an event trigger is active with no due time (event
-- triggers spec 5.1). Each time trigger keeps the rule of 0089: only one that
-- can fire has a due time.
ALTER TABLE automations DROP CONSTRAINT automations_due_when_active;
ALTER TABLE automations ADD CONSTRAINT automations_due_when_active CHECK (
  (next_at IS NOT NULL) = (
    state = 'active' AND deleted_at IS NULL AND trigger->>'kind' <> 'event'
  )
);

-- Down Migration
-- The old rule has no place for an active event trigger.
DELETE FROM automations WHERE trigger->>'kind' = 'event';
ALTER TABLE automations DROP CONSTRAINT automations_due_when_active;
ALTER TABLE automations ADD CONSTRAINT automations_due_when_active CHECK (
  (next_at IS NOT NULL) = (state = 'active' AND deleted_at IS NULL)
);
