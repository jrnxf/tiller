# A runner that cannot start restarts every 10s with no end

Status: built in the pull request of the branch `fix/runner-refused-start-loop`. Found in the follow-up of issue 21 (PR 670).

The launch agent of issue 07 sets `KeepAlive` with `SuccessfulExit` false (`runner/launchd/plist.ts`, the `KeepAlive` line). So `launchd` starts the runner again each time it exits with a status other than 0. A start that the runner refuses exits 1 (the end of `runner/main.ts`). Examples: a data folder that belongs to another user, a data folder that the deny rule cannot pin (issue 21), a store that does not open, or a socket in use. Such a start fails in the same way each time. `launchd` has no limit on restarts: it only waits `ThrottleInterval` between two spawns, 10s by default (`THROTTLE_S`, `launchd.plist(5)`). So the runner starts and fails every 10s, for as long as the owner is logged in. Spec: [the runner](../spec.md), section 6, decision 2. Code: `runner/launchd/starts.ts`, `runner/main.ts`, `runner/launchd/plist.ts`, `runner/launchd/agent.ts`.

Severity: low. Nothing runs past the refusal, but each try writes to the log, runs the start path (the login shell `PATH` read too), and the loop hides the refusal among hundreds of the same lines.

## Who does this

Each comparable manager stops a service that fails fast, or slows it down. `launchd` does neither, so the runner must count its own failed starts.

| Manager | What it does with a service that fails at each start | Source |
| --- | --- | --- |
| systemd | Stops it. More than `StartLimitBurst=` starts in `StartLimitIntervalSec=` are refused. The defaults are 5 starts in 10s. The unit then stays `failed` until `systemctl reset-failed`, a manual start after the interval, or a timer or socket | `systemd.unit(5)`, `StartLimitIntervalSec=`; `systemd-system.conf(5)`, `DefaultStartLimitBurst=` |
| Docker | Slows it down, and stops it only when told. Before each restart it waits 100ms, then twice the last wait, up to 1 minute. A run of 10s or more resets the wait. `on-failure:N` stops after N restarts. `on-failure` with no N restarts with no end | moby `daemon/internal/restartmanager/restartmanager.go` (`defaultTimeout`, `backoffMultiplier`, `maxRestartTimeout`, `MaximumRetryCount`) |
| pm2 | Stops it. A run shorter than `min_uptime` (1s by default) is unstable. After `max_restarts` (16 by default) unstable restarts in a row, the app is `errored` and pm2 does not restart it. `exp_backoff_restart_delay` waits 1.5 times longer each time, up to 15s, and resets after 30s of uptime | pm2 docs, "Application declaration" (`min_uptime`, `max_restarts`) and "Restart strategies" |
| launchd | Restarts it every `ThrottleInterval` (10s), with no limit | `launchd.plist(5)`, `KeepAlive`, `ThrottleInterval` |

systemd and pm2 count fast failures and then stop. That is the majority, and it fits `launchd`: the runner can stop the restarts itself by exiting with status 0, which `SuccessfulExit` false does not restart. A backoff as Docker does is not possible: `launchd` sets the wait, not the runner.

## What

1. **Count each start, not each refusal.** At each start, before any check that can refuse it, the runner reads a small record in the log folder (`<log folder>/starts.json`). The record holds the times of the recent starts that did not reach a stable run. The runner drops each time older than the window. If the record still holds the limit or more, the runner writes one log line and exits 0. Otherwise it adds the time of this start and goes on (`admitStart` in `runner/launchd/starts.ts`, the first line of `main()` in `runner/main.ts`). The count runs before the log opens, so a refusal in the open of the log counts too. A count at the start, not at the exit, also counts a start that ends in a crash or a `SIGKILL`, which runs no exit code. A record that cannot be read or written never stops a start: a fault of the log folder alone must not keep the runner down. An agent can write the log folder (issue 26), so the read does not follow a link, does not wait (a FIFO), and takes only a regular file of 4 KiB or less. Each other case reads as an empty record.
2. **A stable run clears the record.** When the runner serves its socket and has run for the stable time since its start, it removes the record. A start that fails late, after the stable time but before it serves, still counts. So a crash after a long run gets the full limit again.
3. **The numbers.** The limit is 5 starts in a 5-minute window, and the stable time is 10s.
   - 5 is the burst of systemd. With the throttle of 10s, 5 starts take about 50s, so the owner sees the cause in the log quickly.
   - The window is wider than the 10s of systemd, because `launchd` waits 10s between two starts: a 10s window never holds 2 starts. 5 minutes holds the 5 starts of one loop, and it is short enough that the start at the next login is not counted against a loop of the day before.
   - The stable time of 10s is the time after which Docker resets its wait. No data exists for the best value.
4. **The log folder, not the data folder.** The runner opens the log folder first, and several refusals are about the data folder (it belongs to another user, or it cannot be pinned). A record there could not be written in those cases.
5. **How the owner learns that it stopped.** The app already shows "The runner is not running." with a "Start the runner" button, once its watch gives up after the throttle time plus 10s (`waitUp` in `runner/launchd/agent.ts`). The log gets one line: "The runner does not start: it failed to start 5 times in 5m. The log lines of those starts say why. Start it again from the app." The runner adds it to the end of the log with no rotation, so the log keeps the lines of the last failed start, with its cause.
6. **How it starts again.**
   - "Start the runner" in the app (`start()` in `runner/launchd/agent.ts`) removes the record before its `kickstart`. A record that it cannot remove (a folder at the path) does not fail the start: the runner reads it as empty. So the owner's start always gets a full try, also inside the window.
   - The next login starts it too (`RunAtLoad`). By then the window has passed, so the record no longer stops it.
   - A start by the watch of the app at its own start (`ensure()`) does not remove the record. Only the owner's act does, so the app cannot start the loop again by itself.

7. **The installer uses the real path of the data folder.** `makeLaunchAgent` builds the binary folder, the `ProgramArguments` of the plist and the socket link from the data folder as given (`runner/launchd/agent.ts`, the start of `makeLaunchAgent`). A link in the middle of a chain to the data folder then lets the agent point the plist at a binary of its own, which `launchd` runs at the next start, outside the sandbox (issue 26). The shell resolves the real path once, when it makes the launch agent: the real path of the data folder, or of the nearest folder above it that exists. It builds each of the three from that path, as the runner does since PR 670. The install then refuses a data folder whose real path is no longer that path, so a link put on the way after that read cannot take the binary elsewhere. A shell that starts after the link changed reads the new path, so the install and the update first read the binary that the plist on disk names. If it is not this binary, they refuse, and only the owner moves the runner: a remove in the app deletes the plist, and the next start installs it at the new path. In the upgrade window, an older plist names the binary through a link that an agent may have moved already, so the first install or update pins the agent's real path, which `launchd` already runs. A later shell refuses only a further move of the link, and the pinned path stays until the owner removes the runner. This closes only the case of a link on the way to the data folder. The gap of issue 26 stays open: an agent that writes `~/Library/LaunchAgents` itself changes the plist with no link at all. It changes the same file as item 6, so it joins this issue.

## Out of scope

- The app shows no cause yet. A later change can read the last refusal line and show it under "The runner is not running.".
- A crash loop after a stable run (a crash each few minutes) still restarts each time, as systemd and pm2 do with their defaults.
- An agent that plants a valid record keeps the runner down until the owner starts it from the app. The fix is a deny rule on the log folder: issue 26 for a Claude thread, issue 24 for the Codex and ACP drivers.

## Why

A refused start fails in the same way each time. A loop with no end helps no one, fills the log, and does work for nothing at each try. Two of the three comparable managers stop such a service, and the third slows it down.

## Acceptance check

- A runner that refuses each start (for example, `TILLER_RUNNER_DATA` set to a folder of another user) exits 1 five times, then exits 0 at the sixth start. `launchctl print` then shows the job not running, with last exit status 0, and `launchd` starts it no more.
- "Start the runner" in the app gives one more try, also inside the window.
- A runner that serves, 10s after its start, removes the record.
- A FIFO, a link or a folder at the record neither hangs nor stops a start.
- A start more than 5 minutes after the last failed one is not stopped by the record.
- With a data folder behind a chain of two links, the plist names the binary under the real path, and a change of the middle link after the install does not change what `launchd` runs. A shell that starts after that change refuses to install or update the plist.

## Tests

1. "a runner that fails at each start stops after the limit, and a stable run clears the count" (the pure count over a record, with a clock).
2. "the owner's start of the runner gives a full try after the limit" (`start()` in `runner/launchd/agent.test.ts` removes the record).
3. "the plist names the binary under the real path of a linked data folder" (`makeLaunchAgent` with a chain of two links, then a new shell that reads the moved link).
4. "a FIFO at the record does not hang the start".

## Dependencies

Issue 07 (the launch agent). None open.
