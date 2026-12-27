# Blocked attempts

Removed with the agents in code (decision [0022](../../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)).

## Goal

Record each time the sandbox or the policy blocks an agent run. Show, across all runs, what blocks agents most. Then fix the top causes, for example a tool that the sandbox image lacks.

## Facts

- A read-only regex search of `run_events` found "command not found" in 22 of 192 runs, for `python3`. It also found some hits for `pgrep`, `curl` and `ps`.
- A regex over the event JSON is fragile. The service knows each block where it detects it, so it records the block there.
- A built-in `Bash` call runs in the sandbox. Its `tool.result` starts with `Exit code N` when the command fails (`chat/client/builtin-steps.ts`).
- The executor sees each `tool.result` in `consume()` (`platform/runs/executor.ts`). It already reads the memory counts of the sandbox at each tool result (`rebaseline`).
- The egress proxy writes one access log line for each request (`platform/sandbox/egress.ts`). A refusal has the details `route_not_found` (a host that is not on the list, an IP address or a wrong port), `address_denied` (a private address) or a 403 (the model API). The log lives until `egress.remove` at the end of the workspace (`platform/runs/workspace.ts`).
- The `PreToolUse` hook denies a call in `policyHooks` (`platform/runtime/options.ts`).
- The `approvals` table already holds each answer of the owner, with `state = 'denied'`, the tool name and the run.
- `web.fetch` and `rss.fetch` refuse a private address in the address guard (`platform/tools/address-guard.ts`).

## The kinds of block

| Kind | Where the service detects it | Subject | Detail |
| --- | --- | --- | --- |
| `missing_command` | A `Bash` result with exit code 127 | The command name from the shell line (`python3: command not found`, `sh: 1: bunx: not found`). Else the first word of the command. | The shell line |
| `network_refused` | A refused line of the egress log, read at the end of the workspace | The `host:port` of the request | The Envoy details (`route_not_found`, `address_denied`, `403`) |
| `network_refused` | The address guard of `web.fetch` or `rss.fetch` | The host | The refused address range |
| `policy_denied` | A `deny` of the `PreToolUse` hook | The tool name | The reason of the hook |
| `memory_kill` | A `Bash` result with exit code 137, and a rise of the `oom_kill` count of the sandbox | The first word of the command | The memory limit in MB |
| `owner_denied` | The `approvals` table, read by the report (no copy) | The tool name | The note of the owner |

Not a block: the hook deny "The run stopped before this call." It comes from a stop, not from the policy.

Not covered, with the reason:

- A command that fails at the pids limit ("Cannot fork"). The only sign is text in the output.
- A network failure at level `none`. That run has no proxy, so no log line exists.
- The disk limit and the spend cap. Each already ends the run with its own failure cause.

## Decisions

The owner picks each one on the review page. The recommended choice is first.

1. **Storage.** A new table `blocked_attempts` (recommended). The other choices are a new run event type, or a view over `run_events`. A run event cannot hold the egress refusals: they are read after the stream ends. A view over `run_events` is the fragile regex.
2. **Owner denials.** The report reads them from `approvals` (recommended), so the same fact is not in two places. The other choice copies each one into the new table.
3. **Memory kill.** Exit code 137 counts only with a rise of the `oom_kill` count (recommended). Any SIGKILL gives 137. The executor already reads the count at each tool result. The other choice counts each 137.
4. **Egress read.** Read the log once, at the end of the workspace, before `egress.remove` (recommended). The log stays across a pause, so one read at the end sees each line one time. The other choice tails the log while the run runs.
5. **The report.** `tiller blocked [--days N]` reads the database, as `tiller model-picks` does (recommended). The other choice is an HTTP route, so the command works from any machine as `tiller runs` does. A console view can use that route later.

## The table

```text
blocked_attempts
  id           uuid primary key
  run_id       uuid not null references runs (id) on delete cascade
  agent_id     text not null
  kind         text not null   -- missing_command | network_refused | policy_denied | memory_kill
  subject      text not null
  detail       text            -- at most 300 characters
  tool_use_id  text            -- null for an egress line
  created_at   timestamptz not null default now()
  index (created_at)
```

- Migration `0073_blocked_attempts.sql`. Main's latest is `0072`.
- The history reset of `tiller reset` empties the table, with the runs.
- A write that fails logs one line and never fails the run.

## Who hears about a block

- `tiller blocked` reports every kind (below).
- A `network_refused` row for a host that no earlier run was refused also makes a "New host" item in the Needs you sidebar, on the thread of that run. A later refusal of the same host makes no item. The item is a query over this table, with no copy and no flag. The rule is in [the Needs you spec](../needs-you-sidebar/spec.md), section 4.2.
- The other kinds tell nobody. Read them with `tiller blocked`.

## The report

An example of the output. The numbers are invented.

```text
$ tiller blocked --days 30
Blocked attempts of the last 30d: 107 hits

kind              subject                  runs  hits  last
missing_command   python3                    22    37  2h
network_refused   pypi.org:443                9    61  1d
policy_denied     WebFetch                    6     6  3d
owner_denied      github.pr.merge             2     2  5d
memory_kill       bun                         1     1  9d
```

Rows sort by runs, then by hits. `--kind <kind>` shows one kind.

## Done when

1. Each kind above writes a row where the service detects it.
2. `tiller blocked --days 30` prints the table above from real rows.

## Decided

The owner took the recommended choice of each of the five decisions on 2026-12-14.
3. `bun preflight` passes.

## Tests

Each test names its bug:

1. "a command that is not in the image is missing from the blocked report": a unit test of the parser of a `Bash` result, for bash, dash and a pipeline.
2. "a refused host is missing from the blocked report": a unit test of the filter of egress lines, with the three refusal details and an allowed line.

No browser test. No test of the report text.
