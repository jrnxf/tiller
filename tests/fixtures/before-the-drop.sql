-- The rows of a host at migration 0099, the last one before the drop of the
-- tables of the agents in code (platform/db/drop-agents-in-code.test.ts). Each
-- table that stays has a row. The queue holds the jobs of both products.

INSERT INTO runs (id, chain, agent_id, number, title, state, trigger_kind, trigger_detail, pool)
VALUES
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a1',
   'shop', 1, 'Run', 'succeeded', 'webhook', '{"deliveryId": "linked"}', 'plan'),
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000a2',
   'shop', 2, 'Run', 'succeeded', 'webhook', '{"deliveryId": "unlinked"}', 'plan');
INSERT INTO run_events (run_id, seq, type, event)
VALUES ('00000000-0000-4000-8000-0000000000a1', 1, 'rate_limit.sample', '{}');
INSERT INTO reminders (kind, fire_at, text, created_by_run_id)
VALUES ('push', now(), 'Look', '00000000-0000-4000-8000-0000000000a1');

-- The write of the run id failed for "unlinked", and "crashed" has no run.
INSERT INTO webhook_deliveries (agent_id, delivery_id, run_id, claimed_at)
VALUES
  ('shop', 'linked', '00000000-0000-4000-8000-0000000000a1', now() - interval '1 day'),
  ('shop', 'unlinked', NULL, now() - interval '1 day'),
  ('shop', 'crashed', NULL, now() - interval '1 day');

INSERT INTO machine_samples VALUES (now(), 1, 1, 1, 1, 0, 0);
INSERT INTO service_heartbeat VALUES (1, now() - interval '1 day');
INSERT INTO hub_identity DEFAULT VALUES;
INSERT INTO push_settings DEFAULT VALUES;
INSERT INTO automation_settings DEFAULT VALUES;
INSERT INTO access_credentials (id, kind, digest, name, client)
VALUES ('00000000-0000-4000-8000-0000000000d1', 'device', repeat('1', 64), 'Phone', 'browser');
INSERT INTO access_pairings (kind, digest, created_by, expires_at)
VALUES ('device', repeat('2', 64), '00000000-0000-4000-8000-0000000000d1', now());
INSERT INTO push_subscriptions (endpoint, p256dh, auth, device_id)
VALUES ('https://push.example.com/1', 'k', 'a', '00000000-0000-4000-8000-0000000000d1');
INSERT INTO repository_marks (repository, source) VALUES ('example/shop', 'repo');

INSERT INTO hub_runners (id, name, version) VALUES ('runner-1', 'Work Mac', 1);
INSERT INTO runner_github (runner, state, read_at) VALUES ('runner-1', 'ok', now());
INSERT INTO runner_github_repositories (runner, repository, state, read_at)
VALUES ('runner-1', 'example/shop', 'ok', now());
INSERT INTO thread_copies (thread_id, runner_id, log_id, seq, summary)
VALUES ('00000000-0000-4000-8000-0000000000c1', 'runner-1', 'log-1', 1,
  '{"id": "00000000-0000-4000-8000-0000000000c1", "runner": "runner-1", "state": "idle",
    "needsYou": false, "place": {}, "provider": "claude", "model": "sonnet",
    "firstAt": null, "lastAt": null, "seq": 1, "archived": false}');
INSERT INTO thread_entries (thread_id, seq, at, type, event)
VALUES ('00000000-0000-4000-8000-0000000000c1', 1, 1, 'user.message',
  '{"type": "user.message", "text": "Hello"}');
INSERT INTO thread_seen VALUES ('00000000-0000-4000-8000-0000000000c1', 1);
INSERT INTO thread_files VALUES ('00000000-0000-4000-8000-0000000000c1', repeat('3', 64));
INSERT INTO hub_files (sha256, bytes, media_type) VALUES (repeat('3', 64), 1, 'image/png');
INSERT INTO thread_push_claims VALUES ('00000000-0000-4000-8000-0000000000c1', 'end', now());
INSERT INTO mailbox_commands (id, thread_id, runner_id, command, state, at)
VALUES ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000c1',
  'runner-1', '{"id": "00000000-0000-4000-8000-0000000000e1", "type": "thread.archive",
    "thread": "00000000-0000-4000-8000-0000000000c1"}', 'waiting', 1);

-- An hourly automation whose due time passed a minute ago.
INSERT INTO automations (id, kind, name, prompt, trigger, next_at, runner, place, result,
  provider, model, permission_mode, quiet, daily_cap, made_by, created_at)
VALUES ('00000000-0000-4000-8000-0000000000f1', 'run', 'Check the deploy', 'Check it.',
  '{"kind": "time", "rule": {"type": "cron", "cron": "0 * * * *", "timeZone": "UTC"}}',
  date_trunc('hour', now()), 'runner-1', '{"folder": "/home/user/shop"}', 'new_thread',
  'claude', 'sonnet', 'default', false, 24, '{"kind": "page"}', now() - interval '1 day');
INSERT INTO automation_runs (id, automation_id, slot_key, due_at, outcome, started_at, ended_at)
VALUES ('00000000-0000-4000-8000-0000000000f2', '00000000-0000-4000-8000-0000000000f1',
  'old', now() - interval '1 day', 'ran', now() - interval '1 day', now() - interval '1 day');
INSERT INTO automation_events (automation_id, key, event, at, reported_at, source, run, state)
VALUES ('00000000-0000-4000-8000-0000000000f1', 'e1', '{}', now(), now(), 'runner',
  '00000000-0000-4000-8000-0000000000f2', 'sent');

SELECT graphile_worker.add_job(task, '{"agentId": "shop", "index": 0}'::json, job_key := 'old:' || task)
FROM unnest(ARRAY['schedule', 'finding', 'tickets:propose', 'tickets:dispatch',
  'outcomes:pull-states', 'reminder']) AS task;
-- A killed service holds one of them.
UPDATE graphile_worker._private_jobs SET locked_by = 'dead', locked_at = now()
WHERE key = 'old:schedule';
INSERT INTO graphile_worker._private_known_crontabs (identifier, known_since)
VALUES ('daily-s0', now());
SELECT graphile_worker.add_job('automation',
  '{"id": "00000000-0000-4000-8000-0000000000f1"}'::json, run_at := date_trunc('hour', now()),
  max_attempts := 10, job_key := 'automation:00000000-0000-4000-8000-0000000000f1');
SELECT graphile_worker.add_job(task, '{}'::json, run_at := now() + interval '1 day', job_key := task)
FROM unnest(ARRAY['automation-events', 'automation-expire', 'automation-ask']) AS task;
