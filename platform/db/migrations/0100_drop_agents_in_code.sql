-- Up Migration
-- The tables of the agents in code, and of the old reminders
-- (docs/specs/remove-agents-in-code/issues/17-drop-the-tables.md). This
-- deletes data, and nothing here brings it back: the way back is the backup.
--
-- No statement says CASCADE. An object that this file does not name, and that
-- needs one of these tables, stops the migration, and nothing changes.

-- The receive path of webhooks is parked, and its table stays. A delivery
-- whose run id was not stored has its run only in the detail of the run, so
-- the id moves to the delivery first. Without it, an old delivery that comes
-- again would count as new.
UPDATE webhook_deliveries AS delivery
SET run_id = started.id
FROM (
  SELECT DISTINCT ON (agent_id, trigger_detail->>'deliveryId')
    id, agent_id, trigger_detail->>'deliveryId' AS delivery_id
  FROM runs
  WHERE trigger_kind = 'webhook' AND trigger_detail->>'deliveryId' IS NOT NULL
  ORDER BY agent_id, trigger_detail->>'deliveryId', created_at
) AS started
WHERE delivery.run_id IS NULL
  AND delivery.agent_id = started.agent_id
  AND delivery.delivery_id = started.delivery_id;

-- From here on the id is a mark with no table behind it: the start of the
-- delivery ended.
ALTER TABLE webhook_deliveries DROP CONSTRAINT webhook_deliveries_run_id_fkey;

DROP VIEW usage_samples;

DROP TABLE
  agent_run_counters,
  agent_store,
  approval_changes,
  approvals,
  attachments,
  blocked_attempts,
  budget_overrides,
  credential_pauses,
  finding_sightings,
  finding_trigger_runs,
  findings,
  github_writes,
  missed_slots,
  model_picks,
  model_requests,
  profile_heads,
  profiles,
  pull_request_states,
  reminders,
  repository_networks,
  repository_profiles,
  run_events,
  run_steps,
  runs,
  schedule_controls,
  schedule_skips,
  schedule_slots,
  session_entries,
  thread_views,
  threads,
  ticket_cards,
  ticket_claims,
  ticket_list_items,
  ticket_lists,
  ticket_spec_watches,
  title_calls,
  tool_calls,
  workspaces;

-- The counts of the runs of the agents in code. Each sample held 0 since the
-- engine went.
ALTER TABLE machine_samples
  DROP COLUMN live_runs,
  DROP COLUMN queued_runs;

-- The queue makes its own tables at the start of the service, after the
-- migrations, so a new install has none here. The jobs go also when a killed
-- service holds them. Automations have no cron line, so each line in the
-- table is one of the agents in code.
DO $$
BEGIN
  IF to_regclass('graphile_worker._private_jobs') IS NOT NULL THEN
    DELETE FROM graphile_worker._private_jobs
    WHERE task_id IN (
      SELECT id FROM graphile_worker._private_tasks
      WHERE identifier IN (
        'schedule',
        'finding',
        'tickets:propose',
        'tickets:dispatch',
        'outcomes:pull-states',
        'reminder'
      )
    );
    DELETE FROM graphile_worker._private_known_crontabs;
  END IF;
END
$$;
