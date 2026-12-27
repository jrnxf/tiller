-- Up Migration
-- Each event that an automation took (event triggers spec 5.7). The primary
-- key is the claim: one event starts one run of an automation, whoever
-- reports it and however often.
CREATE TABLE automation_events (
  automation_id uuid NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  -- The key of spec 5.4. It holds only facts of GitHub.
  key text NOT NULL,
  event json NOT NULL,
  -- When it happened.
  at timestamptz NOT NULL,
  reported_at timestamptz NOT NULL,
  -- Who reported it: `runner`, or a later source.
  source text NOT NULL,
  -- The row of the history that holds it. Null while it waits.
  run uuid REFERENCES automation_runs (id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'waits'
    CHECK (state IN ('waits', 'sent', 'missed', 'skipped')),
  PRIMARY KEY (automation_id, key)
);
CREATE INDEX automation_events_waits_idx
  ON automation_events (automation_id, at) WHERE state = 'waits';
CREATE INDEX automation_events_run_idx
  ON automation_events (run) WHERE run IS NOT NULL;

-- What the last report of a runner said of its GitHub sign-in (spec 5.11). No
-- reference: a paired runner that never opened a line has no row in
-- hub_runners.
CREATE TABLE runner_github (
  runner text PRIMARY KEY,
  state text NOT NULL
    CHECK (state IN ('ok', 'signed_out', 'missing', 'limited')),
  read_at timestamptz NOT NULL
);

-- The same for each repository, from the last report that named it.
CREATE TABLE runner_github_repositories (
  runner text NOT NULL REFERENCES runner_github (runner) ON DELETE CASCADE,
  -- `owner/name` in lowercase.
  repository text NOT NULL,
  state text NOT NULL CHECK (state IN ('ok', 'no_access', 'partial')),
  read_at timestamptz NOT NULL,
  PRIMARY KEY (runner, repository)
);

-- Down Migration
DROP TABLE runner_github_repositories;
DROP TABLE runner_github;
DROP TABLE automation_events;
