# Criteria map

Contents:

- [Event watcher](#event-watcher)
- [Coding agent](#coding-agent)
- [Gaps](#gaps)

Each criterion of spec section 15, and each criterion of the [event watcher spec](specs/m2-event-watcher.md), has a test or a named manual check. The [coding agent spec](specs/m4-coding-agent.md) has its own criteria, 29 to 59 in its section 11. [Coding agent](#coding-agent) maps them. Kinds: unit (`bun test`), e2e (`bun run test:e2e`), sandbox (`bun run test:sandbox`, on a machine with rootless Podman), live (`bun run test:live`, the owner runs it, see `docs/release.md`), host (a check on the host), manual.

| # | Criterion | Test or check | Kind |
|---|---|---|---|
| 1 | New agent is one file | `tests/definition.test.ts`, "criterion 1" (loads from own folders, no import of or name of an agent in `platform/` or `web/`) | unit |
| 2 | Schedule slot, also across DST | `platform/triggers/schedule.test.ts` "the repeated local time of the autumn change starts one run", "a skipped spring slot starts once and is marked late"; `platform/triggers/slots.test.ts`, `slots-between.test.ts` (several zones); "a cron fire starts a run" on a real queue | unit |
| 3 | Late start inside the window | `schedule.test.ts` "a stop inside the window runs the slot at the start, marked late" (starts in 60 s or less) | unit |
| 4 | Missed after the window | `schedule.test.ts` "a stop past the window starts no run and stores a missed entry" (with range) | unit |
| 5 | Signed webhook | `platform/triggers/webhook.test.ts` "a signed request starts one run", "a repeat of the delivery id starts none", "a bad or missing signature gets 401" | unit |
| 6 | Manual start opens the live run | `platform/http/runs.test.ts`. On a thread: `e2e/hub-thread.spec.ts` "a new thread streams, survives a reload, and goes on with the queued message after Stop" | unit, e2e |
| 7 | Hard kill, resume, no second write | `platform/runs/recovery.test.ts` "resumes a running run from the store with no user action", "a killed write with no reconcile asks the owner..."; `platform/runtime/ledger.test.ts`; `tests/live/kill-resume.live.ts` (real SIGKILL) | unit, live |
| 8 | History after a restart | `platform/http/runs.test.ts` "a new executor and server return the same records". On a thread: `e2e/hub-thread.spec.ts` "Approve lets the turn go on, and a restart of the hub keeps the thread" | unit, e2e |
| 9 | Waiting run: no process, no tokens, one run after approval | `platform/controls/approvals.test.ts` "stores its approval, the run waits, and no process is left", "a waiting run adds no tokens, no cost and no new process", "a new executor resumes from the database, and the tool runs one time"; `tests/live/approval.live.ts` | unit, live |
| 10 | Denial note reaches the model | `approvals.test.ts` "three calls with one deny..."; `ledger.test.ts` "a denial does not run the call..."; `tests/live/approval.live.ts` | unit, live |
| 11 | Steer during a tool call | `platform/controls/steer.test.ts` "is stored at once, read before the next model call"; `tests/live/steer.live.ts` | unit, live |
| 12 | Cancel in 5 s, keeps text | `platform/controls/cancel.test.ts` "ends during text within 5 s...", "ends during a tool call...". On a thread: `e2e/hub-thread.spec.ts`, the test of criterion 6 | unit, e2e |
| 13 | Retry from the step or the start | `platform/controls/retry.test.ts` "forks the session, reuses steps 1 to 3...", "starts a new session with the same input"; `tests/live/retry.live.ts` | unit, live |
| 14 | Live text | `chat/client/run-stream.test.ts` delta tests; `tests/live/smoke.live.ts`. On a thread: `e2e/hub-thread.spec.ts`, the test of criterion 6 | unit, live, e2e |
| 15 | Reload in a turn | `platform/http/events.test.ts` "a client in the middle of a block gets the partial text first". On a thread: `e2e/hub-thread.spec.ts`, the test of criterion 6 | unit, e2e |
| 16 | `Last-Event-ID` | `platform/http/events.test.ts` "a client that connects again gets each event one time", "replays after Last-Event-ID" | unit |
| 17 | `system:init` tools equal the definition | `platform/runtime/init-check.test.ts`; `platform/runtime/options.test.ts` "every option set isolates the child process"; `sdk-runner.test.ts` "the run fails at start when the init tools differ"; `tests/live/smoke.live.ts` (real init) | unit, live |
| 18 | One Claude credential | `platform/runtime/env.test.ts`; "only allowlisted names pass from the source" (the exact plan-pool env), "the API pool gets only the API key and the config dir"; `options.test.ts` "the child env comes from the pool of the agent: one credential, never the other" | unit |
| 19 | API pool at budget: queued and notice | `platform/budget/enforce.test.ts` "C19: ..." | unit |
| 20 | Plan pool at budget: stop and ask | `enforce.test.ts` "C20: ..." | unit |
| 21 | Global ceiling | `enforce.test.ts` "C21: ..." | unit |
| 22 | Phone approval | Phone check in `docs/release.md`, step 4 (the 10 s limit, the tap, Approve). Parts: `platform/notify/notifier.test.ts`, `web-push.test.ts`, `web/src/sw.test.ts`. On a thread: `e2e/hub-thread.spec.ts`, the test of criterion 8 | manual, unit, e2e |
| 23 | Screens match the prototype | Owner compares each screen with the UI rules of `SPEC.md` section 7. | manual |
| 24 | Blue only for running | The owner checks each screen in light and dark before a release: blue marks only a running state | manual |
| 25 | Keyboard and accessibility scan | The owner runs an axe scan and a keyboard walk of each screen before a release | manual |
| 26 | Digest mail | `examples/daily-digest/agents/daily-digest.test.ts` (scripted model, feed server and mail server on the test machine). The pack check runs it against the packed app | unit |
| 27 | Digest for 7 days | The owner's project runs the digest on the host for 7 days. "The 7-day digest check" in `docs/release.md` lists the steps | manual |
| 28 | `bun run check` | Run it before each release (`docs/release.md` step 1) | unit, e2e |

## Event watcher

| # | Criterion | Test or check | Kind |
|---|---|---|---|
| 50 | Relay answers 404, one 401, 413 and 202 | `relay/src/index.test.ts` "answers 404 to %s %s", "answers 401 to %s", "gives one answer to an agent with and without a secret", "answers 413 to a declared length above 64 KiB", "answers 413 to one counted byte above 64 KiB", "answers 202 and queues the id, time, headers and bytes"; "The public path check" in `docs/release.md` | unit, manual |
| 51 | No port or tunnel of the host is reachable from the internet | "The public path check" in `docs/release.md` | manual |
| 52 | A signed delivery starts one run in 30s or less | "The public path check" in `docs/release.md`, step 4 | manual |
| 53 | A second webhook agent is one file and one secret | `tests/definition.test.ts` "no source file of platform/ or web/ imports from agents/, examples/ or tests/", "no source file of platform/ or web/ names an agent id"; `relay/src/index.test.ts` "takes only the secret of the agent in the path"; `platform/main.test.ts` "with the relay settings the service pulls the queue and starts the run of a message, and with none the puller is off" | unit |
| 54 | A queue duplicate and a GitHub redelivery start no second run | `platform/triggers/relay.test.ts` "a message that comes again after a lost acknowledge starts no second run"; `platform/triggers/webhook.test.ts` "a repeat of the delivery id starts none and answers 200 with the run", "two requests at once with one id start one run"; "The delivery check" in `docs/release.md` | unit, manual |
| 55 | A service that is down while 3 events arrive starts 3 runs | `relay.test.ts` "a stop in the middle of a batch ends the batch and leaves the rest in the queue"; "The stopped service check" in `docs/release.md` | unit, manual |
| 56 | A stop in the middle of a batch loses none and starts none twice | `relay.test.ts` "a stop in the middle of a batch ends the batch and leaves the rest in the queue" | unit |
| 57 | A database that is down for 10m loses no message and no message uses more than 3 attempts | `relay.test.ts` "a database that is down for 10 minutes loses no message and uses 3 attempts or fewer" | unit |
| 58 | A pull refused for 15m sends one notification, and one more after | `relay.test.ts` "a pull refused for 15 minutes sends one notification, and one more when it works again" | unit |
| 59 | A passed suite, a fork and a ping start no run | the `ci-triage` test (kept with the agent, outside this repository) "gives null for each event that must start no run", "pushes a new failure one time, and again after a green run"; `webhook.test.ts` "an event that select drops starts no run, writes no row and answers 200" | unit |
| 60 | The run input is what `select` returned | `webhook.test.ts` "the run takes what select returned, and keeps the delivery id and event name" | unit |
| 61 | Read tools only but `kv.set`, init equals the definition, no `web.fetch` | the `ci-triage` test (kept with the agent, outside this repository) "can write only to its own store and cannot fetch a web page", "pushes a new failure one time, and again after a green run"; `platform/runtime/init-check.test.ts` "a mismatch names the missing and the extra tools" | unit |
| 62 | No read of a repository without the App, and GET only | `platform/github/app.test.ts` "throws for every method but GET, before a request leaves", "names a repository where the App is not installed", "reads with a read token for that one repository"; "The GitHub credential check" in `docs/release.md` | unit, manual |
| 63 | The App key, a token and a log URL are in no event and no child env | `platform/runtime/env.test.ts` "only allowlisted names pass from the source"; `app.test.ts` "follows a redirect with no token, and hides its URL", "keeps the URL out of the error of a failed download", "keeps the credentials out of a refused token call"; `platform/tools/github/content.test.ts` "gives the model %s as an error with no URL and no token" | unit |
| 64 | A log of 5 MB is cut to 20 000 characters, and a removed log is said | `content.test.ts` "gives the end of a log of 5 MB with no control codes, and marks the cut", "gives no log and the reason when %s" | unit |
| 65 | A new failure notifies, a repeat does not, and it notifies again after a green run | the `ci-triage` test (kept with the agent, outside this repository) "pushes a new failure one time, and again after a green run", "the verdict label decides the push, not the notify of the model" | unit |
| 66 | `notify: true` sends one notification with the run page | `platform/notify/notifier.test.ts` "sends once for a passed run that asks: its title, its sentence and its page", "sends nothing for a passed run that does not ask" | unit |
| 67 | A broken check on the host reaches the phone, 3 of 3 tries | "The host trial" in `docs/release.md` | manual |
| 68 | `bun run check` with the relay tests | Run it before each release (`docs/release.md` step 1). `bun test` runs `relay/src/index.test.ts` | unit, e2e |

## Coding agent

The numbers are those of section 11 of the [coding agent spec](specs/m4-coding-agent.md). Its 50 to 59 are not the 50 to 59 of the event watcher. The spec removed 39. Short file names are under `platform/`.

| # | Criterion | Test or check | Kind |
|---|---|---|---|
| 29 | No env of the service, no host file outside the volume, no secret in the env of `claude` | `sandbox/podman.sandbox.ts` "a command sees no env of the service or of the claude child (29)", "a command finds no file of the host outside its volume (29)", "an attached process reaches the model proxy on the loopback, with only the env it got"; `runs/sandboxed.test.ts` "starts claude in its container, waits at a deferred call, and resumes the same session there" (the placeholder credential) | sandbox, unit |
| 30 | No loopback, private address or unlisted host | `podman.sandbox.ts` "the egress of the Podman sandbox seen from inside (30)": "a command reaches no address but through the proxy", "the proxy carries a listed host, refuses the rest and a listed name with a blocked address, and logs each try"; `sandbox/egress.test.ts` "refuses every address that the address guard refuses, also in its IPv4-mapped and NAT64 forms", "routes only CONNECT, and only to a listed host on port 443", "level none starts no proxy and gives the sandbox no way out", "full tunnels CONNECT to port 443 of any host name", "full refuses an IP address, the model API and every port but 443"; `podman.sandbox.ts` "the egress of the Podman sandbox at level full" | sandbox, unit |
| 31 | Memory, process and disk limits | `podman.sandbox.ts` "a command over the memory limit dies, and the container lives (31)", "a fork loop stops at the process limit, and the container lives (31)", "that fills the process limit still has a status, and a kill ends it (31, 35)"; `runs/admission.test.ts` "a run whose volume passes its limit fails, with its command killed and its volume kept" | sandbox, unit |
| 32 | The time limit gives its reason and leaves no process | `runs/workspace.test.ts` "fails the run when its running time passes the limit"; `podman.sandbox.ts` "leaves no process at its time limit, also none in a process group of its own (32)" | unit, sandbox |
| 33 | Ledger records of host tools, and the init tools | `tests/coding-run.test.ts` "edits, commits, waits at the pr.open card, and opens one pull request with the approved work" (the `pr.open` call is done in the ledger, and the init holds the built-ins and `pr.open`); `runtime/ledger.test.ts` "records the start before the handler runs, and the result after it"; `runtime/init-check.test.ts` "a mismatch names the missing and the extra tools"; `runtime/sdk-runner.test.ts` "the run fails at start when the init tools differ, before any tool runs" | unit |
| 34 | `pr.open` waits, the card shows the files of the service, a denial reaches the model | `tests/coding-run.test.ts` (as in 33); `runs/approvals.test.ts` "reads the sandbox of the run for its card, and runs one time"; `controls/approvals.test.ts` "three calls with one deny: the denied call never runs, and the model gets the note"; `tests/live/sandbox.live.ts` "a test command, an edit, a commit and pr.open with its approval (6.4, 6.7, 6.9)" | unit, live |
| 35 | Cancel during a command in 5 s or less, and the command is dead | `runs/workspace.test.ts` "ends the run in 5 s or less and kills the command"; `runs/sandboxed.test.ts` "a cancel kills claude in the container"; `podman.sandbox.ts` "dies whole at a kill, and a kill of the run also ends what left its session (35)", "a kill of the run ends the attached process and each process it started, also in the background and in a new session"; `sandbox.live.ts` "a command in the background at a cancel (6.5)" | unit, sandbox, live |
| 36 | A long command shows its state, its time and its output | `http/events.test.ts` "a tool call carries its time limit", "follows the output of a running tool call", "a client that connects during a tool call gets its output so far first"; `runtime/live-output.test.ts` "the command in its quoted form finds its call"; `chat/client/builtin-steps.test.ts` "says that a command went on in the background at its limit" | unit |
| 37 | A hard kill during a command, then a start: the run goes on in its workspace | `runs/sandboxed.test.ts` "a recovery kills the old claude, then resumes its session with the sandbox prompt", "a recovery whose container %s resumes on a new container on the same volume"; `sandbox.live.ts` "the old claude is gone before the resume, and the session goes on" | unit, live |
| 38 | A reboot during a command: the run goes on | `runs/recovery-workspace.test.ts` "a reboot during a command: the model learns that it was killed, and its files are in the workspace (38)"; `runs/sandboxed.test.ts` "a recovery whose container %s resumes on a new container on the same volume" | unit |
| 40 | No App key, GitHub token or model credential in the sandbox or in an event | `model-proxy/proxy.test.ts` "the plan pool sends the plan token of the host, and no header of the sandbox", "the api pool sends the API key of the host, and no header of the sandbox", "an error text of the model API holds no credential when it reaches the sandbox or the log"; `repo/mirror.test.ts` "opens the private repository, and stays in no file", "is in no error text, also when the server repeats it"; `podman.sandbox.ts` "a command sees no env of the service or of the claude child (29)"; `sandbox.live.ts` "no event holds the token" | unit, sandbox, live |
| 41 | One branch and one pull request for each chat | `repo/pull-request.test.ts` "leaves a branch on another commit as it is, and opens no pull request", "takes a branch with the same tree and parent as its own, and opens the pull request", "returns the run's earlier pull request when it has already closed" | unit |
| 42 | Refs only made or moved forward, never deleted, and a write token for one repository with no workflow file | `repo/pull-request.test.ts` "leaves a branch on another commit as it is, and opens no pull request", "reaches the model as a tool error with the message of GitHub" (a refused workflow file); `github/app.test.ts` "reads with a read token for that one repository" | unit |
| 43 | No git command of the service in a workspace, and a hostile git config runs nothing outside | None. See the gaps | none |
| 43a | No start on a repository without the App, with the reason | `github/app.test.ts` "names a repository where the App is not installed"; `runs/executor.test.ts` "rejects as unavailable when the App lookup cannot decide, and stores no run" (it also rejects a repository without the App as `not_installed`) | unit |
| 43b | No run number or run link in the pull request, and the `Closes #<n>` of a ticket run | `repo/pull-request.test.ts` "takes a branch with the same tree and parent as its own, and opens the pull request" (`Closes #12` on `agent/coder/issue-12-1`); `runs/workspace.test.ts` "of a ticket run gets the branch of its issue and attempt" | unit |
| 43c | `pr.open` refuses a closing keyword, and the model gets the reason | `tools/pr.test.ts` "finds a keyword before an issue reference, and nothing else" | unit |
| 44 | A waiting run has no container and no socket of the model proxy | `runs/workspace.test.ts` "stops while the run waits and starts again at the resume"; `runs/sandboxed.test.ts` "starts claude in its container, waits at a deferred call, and resumes the same session there" | unit |
| 45 | No container after the end, no volume after the keep time, no orphan after one hour | `runs/workspace.test.ts` "is made at the start, holds the commands of its tools, and goes at a success", "keeps its volume and loses its container when the run fails"; `sandbox/sweeper.test.ts` "removes a kept volume after its keep time, and keeps it before", "removes the containers, volumes and proxies of runs with no run row", "sweeps at once, and again after each interval, until it stops"; `podman.sandbox.ts` "the sweeper removes the container, the volume and the proxy of a run with no row, and leaves those of another service (45)" | unit, sandbox |
| 46 | A run that does not fit the memory total stays `queued` | `runs/admission.test.ts` "a run that does not fit stays queued with that reason, and starts when the memory is free" | unit |
| 47 | A second agent with a workspace is one file | `tests/coding-run.test.ts` with the agent `tests/fixtures/workspace-agents/coding-fixture/agent.ts`; `tests/definition.test.ts` "no source file of platform/ or web/ imports from agents/, examples/ or tests/", "no source file of platform/ or web/ names an agent id" | unit |
| 48 | On the host, 3 of 3 small tasks reach a pull request whose checks pass | Host check: the owner runs it. Result pending | host |
| 49 | `bun run check` and `bun run test:sandbox` pass with no warning | `docs/release.md` steps 1 and 2 | manual |
| 50 | `CLAUDE.md`, a subagent and a skill are used | `sandbox.live.ts` "CLAUDE.md, a subagent and a skill reach the answer (6.10)" | live |
| 51 | `pr.open` with no approval writes nothing | `tools/pr.test.ts` "refuses a call with no approved commit, and writes nothing"; `runs/approvals.test.ts` "refuses a call that skipped the hook, and runs no handler" | unit |
| 52 | The pull request holds the commit of the card | `tools/pr.test.ts` "publishes the commit on the card, not a later commit of the workspace"; `runs/approvals.test.ts` "a rerun of pr.open after a crash": "publishes the approved commit on its branch, not a later commit of the workspace"; `tests/coding-run.test.ts` (as in 33); `tests/live/coding.live.ts` "a clone through the App, a commit, the card, and the pull request of the approved commit" | unit, live |
| 53 | The model proxy refuses another endpoint, another model and a request past the cap | `proxy.test.ts` "a model off the list and a path other than messages never reach the model API", "a run at its cap gets 402, also after the socket opens again"; `runs/sandboxed.test.ts` "a failed run that the proxy stopped at its cap fails with the cap" (one case of a name template); `sandbox.live.ts` "a run that reaches its cap fails with the cap (6.11)" | unit, live |
| 54 | The budget counts the spend of the model proxy | `budget/enforce.test.ts` "a sandbox run counts the proxy records, not its stream", "a sandbox run counts the cost that the proxy holds"; `proxy.test.ts` "a run with records of the proxy counts their cost, not the cost of its stream" | unit |
| 55 | No start when the `claude` of the image differs from the SDK, with how to build | `runs/sandboxed.test.ts` "fails at the start when the image holds another claude"; `podman.sandbox.ts` "the claude of the image has the version of the SDK, in its label" | unit, sandbox |
| 56 | `shell.run` and the `fs` tools are gone | None. See the gaps | none |
| 57 | A bundle over a limit fails `pr.open` with a message, and leaves no file | `repo/mirror.test.ts` "refuses a bundle over the size or the object count before git reads it", "a file over the size limit fails the receive, before a card" | unit |
| 58 | A kill between the branch and the pull request ends with one of each | `repo/pull-request.test.ts` "writes nothing when it comes first, and opens the pull request when it comes after the branch", "takes a branch with the same tree and parent as its own, and opens the pull request"; `runs/approvals.test.ts` "a rerun of pr.open after a crash" | unit |
| 59 | The generic retry refuses a ticket run | `controls/retry.test.ts` "a ticket run is a conflict from the step and from the start, and nothing is created" | unit |

## Gaps

- 7: the real SIGKILL test is live only. The unit test uses a fake runner and stored state.
- 11: "queued" is proved in the unit test. The run page is gone, so no screen shows the steer of a run.
- 24, 25: the browser audits were removed on 2026-12-01. They scored under 60 and failed on runner font rendering and timing. These criteria are manual now.
- 17: "no account connector" rests on `strictMcpConfig` in the options and on the live test. No unit test sees a real init.
- 18: the env is proved on the options. No test reads the env of a real child.
- 22: the 10 s limit and the real push need the phone. The test code does not time it.
- 23: the match with the prototype is a judgment of the owner.
- 25: the keyboard test walks each screen and drives the main controls. It does not press every control of Schedule, Machine and Usage.
- 26: no test runs the digest with a real model. The live digest test needed internals of the app, so it moved out with the agent.
- 27: needs 7 days on the host.
- 51: the public path check asks the public host name only. It does not scan the host for an open port or a tunnel, so the owner looks for them. The criterion asks for a 404 on each path of the UI and the API. The route of the relay does not cover these paths, so the script also passes 521, 522 and 523. It cannot tell which server sent a 404.
- 52: all of this criterion is a manual check, step 4 of "The public path check" in `docs/release.md`. By hand, the owner checks that a run starts, that only one run starts, and that it starts 30s or less after the delivery. The public path check script proves no part of it. Its signed requests are `check_run` events, which start no run, and it cannot read the service.
- 53: `tests/definition.test.ts` reads `platform/` and `web/src/`. No test reads `relay/` for an agent name.
- 55: the test uses a fake queue, and 2 messages wait through the stop. It does not test the keep time. The manual check covers 3 events and a real queue.
- 61: the init check reads a recorded `system:init` line. No live test runs the `ci-triage` agent.
- 63: no test searches the events of a run for the key, a token or a log URL. The tests cover the errors that reach the model and the env filter.
- 65: the test uses a recorded model. The triage quality check of the event watcher spec is the first test with a real model, and it is not written.
- 67: needs the host, the relay and the phone.

### Coding agent gaps

The numbers are those of the coding agent spec.

- 31: the memory test shows that the container lives, not that the run goes on with the result. The disk test shows that the run fails, not that one write fails.
- 33: "no account connector" rests on `strictMcpConfig` in the options and on the live tests. No unit test sees a real init of a sandbox run.
- 34: no test denies `pr.open` itself. The deny test uses demo tools in an agent with no workspace.
- 36: no test runs a command for 10m, and no browser test shows the live output.
- 37, 38: no test kills the real service or reboots the host during a command. The 38 test resumes the command of a host tool, not `claude` in its sandbox. The tags 37 and 38 of `runs/recovery-workspace.test.ts` name the criteria of design A.
- 40: no test searches the events of a run for the App key or a GitHub token. The live test searches them for the plan token only.
- 41: the second `pr.open` of a chat that adds a commit to the first pull request is not built. It belongs to the interactive session spec.
- 42: the fast-forward of a chat branch is not built. No test shows that no code path deletes a ref. The test of a write token checks a read token, and the workflow refusal is a recorded GitHub answer.
- 43: no test runs a hostile git config. The service reads each bundle in its own mirror, not in the workspace, but no test holds it.
- 43b: no test checks that a pull request holds no run number and no run link.
- 48: the host check is still to come.
- 50: live only.
- 56: no test or check looks for the names. `http/tool-output.ts` and `chat/client/steps.ts` keep `shell.run`, `fs.write` and `fs.edit` on purpose, so the steps of old runs still show.
- 57: the test shows that no ref stays in the mirror. It does not look for files.
- 58: no test kills the real service between the two writes.
- 59: the test checks the conflict. It does not check that the message names the retry of the ticket.
