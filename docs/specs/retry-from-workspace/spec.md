# Spec: retry a ticket from its workspace

Removed with the agents in code (decision [0022](../../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)).

Status: built in part. The owner accepted the recommendations of section 6 on 2026-12-13. Each issue file names its pull request (PRs 305, 306, 339 and 425). Issue 02 lists what is left.
Date: 2026-12-12. Updated 2026-12-13.

This is a delta spec on [the ticket loop spec](../ticket-loop.md) (5.3, the retry), [the interactive session spec](../interactive-session.md) (5.2, the copy of a workspace) and [the model pick spec](../model-pick.md) (7, the step-up). It changes only what it names. Where it is silent, those specs hold.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Today each retry of a ticket starts a new attempt with a fresh clone and a new session. So the next attempt does the work of the failed attempt again, and pays for it again.

A retry of a ticket is a success when all of these are true:

1. The owner can retry a failed ticket attempt on a copy of its workspace, in a fork of its session. The new attempt starts after the last step of the failed attempt.
2. A fresh attempt stays available, with one click more.
3. The ticket loop keeps its rules: one claim per ticket, one run per attempt, one branch per attempt, and the checks of the retry (ticket loop 5.3 steps 1 and 2).
4. The owner can raise the spend cap of the new attempt in the retry, with no edit of the agent file.
5. A continued attempt that starts after a memory kill knows that the workspace can be in a bad state, and checks it before it goes on.

## 2. Facts

Read from `main` at b73d94bf, and from the live service on 2026-12-12.

### 2.1 The three failed attempts

The builder agent has 31 runs. They cost 56.18 USD. The three failed ticket attempts cost 20.08 USD (35.7%). Their fresh retries cost 23.48 USD more.

| Ticket | Failed run | Why it failed | Cost, time | Failed step | Fresh retry |
|---|---|---|---|---|---|
| jrnxf/tiller#216 | 17 | "Claude Code process exited with code 137": a memory kill at 2048 MB, in `bun preflight` | 4.19 USD, 11.3m | 107 | Run 18: 6.58 USD, 39.4m |
| jrnxf/tiller#217 | 19 | "The run reached its model spend limit of 10 USD." | 10.07 USD, 10.9m | 238 | Run 25: 11.40 USD, 60.1m |
| jrnxf/tiller#218 | 26 | A platform failure: the approval index row size, fixed in migration 0062 | 5.82 USD, 31.5m | none | Run 27: 5.50 USD, 15.6m |

- The workspace of each failed run is still `kept`, with `copy: ok`. The keep time ends on 2026-12-17 and 2026-12-18 (`SANDBOX_KEEP_DAYS`). So a copy was possible in all three cases.
- After runs 17 and 19, the owner raised the builder caps in the agent file. Today the builder has `memoryMb: 4096` and `maxUsd: 25` (`GET /api/agents`).
- Run 25 had a memory peak of 4294967296 bytes, equal to its limit, with 0 kills. Run 27 peaked at 4183261184 bytes. A peak at the limit is not a kill: the peak counts the file cache.
- Run 26 has no failed step. A platform failure ends the run through `fail(run, message, null)` (`platform/runs/executor.ts`), so the failure has no step, though the run made many.

### 2.2 The code

| Fact | Where |
|---|---|
| A retry "from the failed step" exists for a run that is not a ticket run. It copies the volume of the failed run (`workspaces.open` with `copyFrom`), and resumes a fork of its session (`forkSession: true`). It copies the steps before the failed step into the new run | `platform/controls/retry.ts` |
| That retry refuses a ticket run: "Retry it from its ticket" | `platform/controls/retry.ts:399` |
| That retry refuses a run with no failed step, no session id or no saved mapper state: "Retry it from the start" | `platform/controls/retry.ts:416-427` |
| A follow-up refuses a ticket run with `ticket_run`, because the ticket loop owns its branches | interactive session 5.2 |
| The ticket retry always makes a fresh attempt: the next attempt number, a new run, a new clone, a new session. It takes a model and an effort | `platform/tickets/retry.ts` |
| A ticket run gets the branch `agent/<agent>/issue-<n>-<attempt>`. A copy of a workspace takes the branch of its source row | `platform/runs/workspace.ts` (`workspaceBranch`, `branchOfCopy`) |
| A claim moves to `done` only when its pull request is from the branch of its own attempt | `platform/tickets/claim-moves.ts` (`claimMoveOnPullRequest`) |
| A ticket run always takes the create mode of `pr.open`, never the update mode | interactive session 5.8 |
| The first message of a fork is the retry prompt: "The run stopped because of a failure. This is a retry: do the step that failed again, then finish the task." | `platform/runs/executor.ts:373` |
| The spend cap is per agent (`limits.maxUsd`). The model proxy keeps one ledger per run id, so each new run starts at 0 USD | `platform/model-proxy/proxy.ts` (`modelProxyRun`, the ledger) |
| The memory limit is per agent (`workspace.limits.memoryMb`). Admission adds the limits of the live sandboxes | `platform/define/agent.ts:152`, `platform/runs/admission.ts` |
| The run profile spec moves the memory limit to an approved profile of the repository. It rejects a second source of memory ("two sources again, and the override hides the profile"). A retry takes the current approved profile | [run profile](../run-profile/spec.md) 3.3 and 6, decided, not built |
| The Tickets card has a split button for a retry: the main button retries on the step-up, and its menu lists each allowed model | `web/src/components/tickets-card.tsx:1100` |
| The last migration on `main` is `0065_reminder_repository.sql` | `platform/db/migrations/` |

### 2.3 No data

- No data gives the cost of a continued attempt. The fork reads the whole session again on its first model call. The prompt cache of the failed session has likely expired (hours later). An estimate: at most 200,000 tokens of context at the Opus cache write price (5 USD per million), so about 1 USD for the first call. This is an estimate, not a measurement.
- No data says how much of the fresh retries' cost a continue would save. The upper bound is the cost of the failed attempts, 20.08 USD.
- No data shows how `claude` resumes a session whose process was killed with signal 9. The last line of its session file can be cut.

## 3. Answers to the open questions

### 3.1 The branch is per attempt

Keep it per attempt. A continued attempt is a new attempt: number N+1, its own run and its own branch `agent/<agent>/issue-<n>-<N+1>`.

- The copy of the workspace takes the branch of the new attempt, not the branch of its source. This changes `branchOfCopy` for a ticket run only. A chat keeps its one branch, as today.
- The copy does not take the GitHub record (`pull_request`, `branch_head`, `pushed_commit`) of its source. A ticket run never takes the update mode, so it does not need it.
- Why: `claimMoveOnPullRequest` and the open pull request check of the retry (step 2) look for the branch of each attempt. A failed attempt that created its branch, and then failed, does not block the next one (ticket loop 5.3). The service creates the branch only at `pr.open`, so a new name costs nothing.
- The copy keeps the base commit of its source, as every copy does, and pins it in the mirror under the new run.

### 3.2 The claim moves per attempt

Keep it per attempt. A continue is one more attempt of the same claim, in the transaction of the retry of today (`retryTicketClaim`): the attempt goes up by 1, the state goes to `running`, and the claim names the new run.

- The new run keeps the trigger `ticket` with its issue and its attempt. Every rule that reads `trigger.kind === "ticket"` stays true: the create mode of `pr.open`, the move of the claim at the end, the cleared `pr.open` card.
- The new run sets `retry_of` to the failed run, and takes its `chain`. So the run page shows "Continues run 17", and the lock and the tip check of a chain (interactive session 5.2) hold.
- The attempts line of the card shows "attempt 2, continues attempt 1".

### 3.3 The workspace after a memory kill

A memory kill can leave the workspace in a bad state: a half-written file, a stale `.git/index.lock`, a half-done package install. The session file can have a cut last line. The continue takes three guards:

1. Before the first model call, the service runs a fixed check in the sandbox: it removes a `.git/index.lock` that no process holds, and records `git status --porcelain` and the size of the session file. The result goes into the transcript as one service line. The check runs for each continue, not only after a memory kill.
2. The first message names the failure in the service's own words, from a fixed table (section 4.3), never from the raw failure text. After a memory kill, it tells the model that the last command was killed, that files can be half-written, and to check `git status` and to run the heavy checks one at a time.
3. When the fork fails before its first step (the session does not resume), the new attempt fails with "The session of attempt N could not resume. Retry it fresh." The owner then retries fresh. The claim stays correct, as for any failed attempt.

The owner keeps the choice. A fresh attempt is one click away (section 5).

### 3.4 The spend cap and the memory in the retry

- The spend cap: yes. The retry body takes `maxUsd`. It is the cap of the new run only. It is at least the cap of the agent and at most 4 times that cap. No data supports 4. It only stops a typing error (250 for 25). Note that a continued run gets a full cap of its own anyway, because the ledger is per run.
- The memory: no field in the retry (the owner decides, section 6). Memory is per agent today, and the run profile spec moves it to the repository and rejects a second source. A per-retry memory would be a third source, and admission would have to read it. After a memory kill, the retry shows the peak and the limit of the memory record, and names where to raise it: the agent file today, the run profile of the repository later. A retry takes the limit that holds at its start, so a raise before the retry applies to it.

## 4. Design

### 4.1 The route

`POST /api/ticket-claims/retry` gains two optional fields:

- `from`: `"continue"` or `"fresh"`. The default is `"fresh"`, so an old client works as today.
- `maxUsd`: a number, checked as in 3.4. A value out of bounds is a 400.

The answer of a refused continue names the reason, as the other refusals do: `workspace_gone` (the workspace is not `kept`), `no_session` (the run has no session id or no saved mapper state), `not_failed` (the run of the claim was cancelled, or succeeded with no pull request, or its pull request closed). The owner then retries fresh.

### 4.2 The continue

`retryTicket` in `platform/tickets/retry.ts` runs steps 1 and 2 of ticket loop 5.3 as today. Then, for `from: "continue"`:

1. It reads the failed run of the claim and checks it: state `failed`, a session id, a saved mapper state, a workspace row in state `kept`. The repository of the row must be the repository of the claim.
2. It finds the step to go on from: the failed step, or, when the run has none (run 26), the last stored step + 1, with all stored steps reused.
3. It submits the new run with the fork of the failed session, the reused steps and events, and the hold of the source workspace, in the same transaction as the claim move. The code of the retry "from the failed step" in `platform/controls/retry.ts` already does each part. The task moves that part into one shared function that both retries call. The generic retry keeps its refusal of a ticket run.
4. The model and the effort: the ones of the body, else the ones of the failed attempt. The continue does not preselect the step-up of model pick 7. Why: none of the three failures came from the model, and a fork on another model gets no prompt cache.

### 4.3 The first message

The first message of a continued ticket attempt replaces the retry prompt. It is one fixed sentence per failure class (`failureCause.class` and the limit), then the stopped subagents line of today:

| Failure | Sentence |
|---|---|
| Memory kill (`sandbox`, exit 137, or the memory record shows a kill) | "The last attempt stopped: the sandbox ran out of memory, and the kernel killed a process. Files can be half-written. Check `git status` first. Run heavy checks one at a time." |
| Run spend limit | "The last attempt stopped at its spend limit. Go on from where it stopped. Do not repeat finished work." |
| Platform failure | "The last attempt stopped because of a failure of the platform, not of your work. Go on from where it stopped." |
| Any other | The retry prompt of today |

### 4.4 Storage

One migration, numbered after the last one on `main` when it lands (0066 today): `runs.max_usd`, numeric, nullable. Null means the cap of the agent. The model proxy, the spend limit message and the failure cause read the cap of the run first. The failure cause of `run_spend` gets the setting "the spend cap of the retry" beside `limits.maxUsd`.

No other column. `retry_of`, `chain`, the attempt of the claim and the workspace row already hold the rest.

## 5. The web

The "Needs you" dialog of a ticket on the home screen shows the failed attempt and its actions. The owner picked this design on a rally mock on 2026-12-14. From the top:

1. The header: the attention dot and the issue number at the left, and "Run #N" at the right, as a link to the run page.
2. The title, then the branch of the last attempt under a rule.
3. Three tiles in one row:
   - Model: "Opus 5.5" with the effort in small muted text.
   - Spent: "$4.19". After a spend cap, "$10.07 of $10.00" with a thin meter that turns red when full.
   - Workspace: "2d left until Dec 16", or "Gone".
4. A red box with the cause, in real numbers:
   - Memory kill: "The sandbox ran out of memory at 4096 MB. Raise `memoryMb` in the agent file, then continue."
   - Spend cap: "The run hit its $10 spend cap. Raise the cap, then continue."
   - Platform failure: "A platform failure stopped the run, not the work."
   - Another cause shows the reason of the claim.
5. The buttons:
   - "Drop" at the left. It ends the ticket for good, after a confirm. The service still calls this a release.
   - "Cap $25", after a spend cap only. It opens a field for the cap of the next attempt, from the cap of the agent to 4 times it (3.4). A value out of that range holds the retry buttons.
   - "Retry fresh", a split button. Its main part keeps the model of the failed attempt. Its menu, "Retry fresh on", lists the models of model pick 7 with the step-up mark, and a pick starts the retry.
   - "Continue attempt N", the main button. It goes on in the same workspace and session.
   - When a continue cannot run, "Continue attempt N" is disabled with the reason in its tooltip ("The workspace is gone"), and "Retry fresh" becomes the main button.

The service sends these facts with the claim of a ticket at `needs_human`, as `failed`: the cost, the cap and its retry range, the cause, the memory limit after a memory kill, the keep time, and why a continue cannot run.

The branch line shows no commit or file count. A failed attempt's commits live only in its workspace volume, and the workspace row keeps no diff stat. A count needs a git call in the volume or a new column, which is more than this task.

## 6. The owner's decisions

| Question | Decision (owner, 2026-12-13) |
|---|---|
| A memory field in the retry | No. Show the peak and where to raise it (3.4). The run profile spec already decided one source of memory |
| The default of the main button | Continue, when it can run. All three failed attempts had a kept workspace. "Retry fresh" stays as a second button |
| The upper bound of `maxUsd` in a retry | 4 times the cap of the agent. No data. It only stops a typing error |
| A continue after a cancel, or after a pull request closed with no merge | Not in this spec. Fresh only. A closed pull request is the case of a follow-up, which the ticket loop still refuses |

## 7. Tests

Each test guards a named risk (`docs/testing.md`).

| Kind | What | Bug name |
|---|---|---|
| Integration | A continue of a failed ticket attempt copies the workspace, forks the session, and the new run has the branch of the new attempt | "a continued attempt pushes to the branch of the failed attempt, and its merge never closes the claim" |
| Integration | A continue of a run with no failed step (a platform failure) goes on after the last stored step | "a ticket that failed by a platform bug can only retry fresh" |
| Integration | A continue whose source workspace is removed between the check and the copy fails with the fresh hint, and the claim goes back to `needs_human` | "a continue strands the claim in running" |
| Unit | The cap of the run wins over the cap of the agent in the proxy | "the raised cap of a retry does not apply" |

## 8. Waves

1. Wave 1, in parallel: [the continue](issues/01-continue-retry.md) and [the spend cap of a run](issues/03-run-spend-cap.md).
2. Wave 2: [the state check](issues/02-state-check.md), after the continue.
3. Wave 3: [the Tickets card](issues/04-tickets-card.md), after the owner picks a mock.

Agent time for each task counts the writing, the review and CI: the continue 1h30m, the spend cap 45m, the state check 45m, the card 1h30m after the mock.

## 9. Done when

1. A failed ticket attempt with a kept workspace continues from the console, on a new branch of its attempt, and its pull request moves the claim to `done` at merge.
2. A failed attempt with no failed step (as run 26) continues.
3. A retry with a raised spend cap runs with that cap, and only that run has it.
4. A continue after a memory kill starts with the state check line and the memory sentence.
5. Fresh still works as today, and an old client that sends no `from` gets fresh.
6. `bun preflight` passes.
7. After the next three continues, the owner has the cost of each continue next to the cost of its failed attempt, to judge the saving with data.

## 10. Out of scope

- A per-run memory limit (3.4, section 6).
- A follow-up of a ticket run.
- A continue from the `tiller runs retry` command. It still refuses a ticket run.
- An automatic continue. A retry stays the owner's click (ticket loop 5.3).
