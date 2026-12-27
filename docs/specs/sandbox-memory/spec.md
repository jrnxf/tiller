# Spec: sandbox memory

Removed with the agents in code (decision [0022](../../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)).

Status: built in part. Each issue file names its pull request (PRs 225 to 251). Issue 05, the host sizes, changes the host setup outside this repository.
Date: 2026-12-10.

This is a delta spec on [the M4 spec](../m4-coding-agent.md) (the sandbox) and [the run failure spec](../run-failure.md). It changes only what it names. Where it is silent, those specs hold.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

A coding run on a large repository must not die from a memory kill. Each later sizing choice must rest on a recorded number.

The owner's target: 3 builder runs of 4 GiB at the same time, in a pool of 12 GiB.

## 2. Facts

Measured or read on 2026-12-10.

1. Run 17 of the builder agent, on ticket #216, died after 11m at a cost of 4.19 USD: "Claude Code process exited with code 137". The host journal shows a memory peak of 2G for its container, at a limit of 2048 MB.
2. Its last command was `bun preflight`. It starts five checks at the same time (`scripts/preflight.ts`, the `parallel` list).
3. `/tmp` in the sandbox is a tmpfs with no size (`platform/sandbox/podman.ts`, the `ISOLATION` flags). No `TMPDIR` is set (`platform/runtime/sandboxed.ts`, the env of `claude`). The memory limit has no swap: `--memory-swap` equals `--memory`. So each file in `/tmp` is memory of the run.
4. The agent downloaded Postgres into `/tmp/pgdl`, by its full path. The test helper puts each throwaway Postgres cluster in the temp folder, one cluster for each test file (`platform/testing/postgres.ts`). On a Mac, 3 clusters were alive at once, with 878 MiB of files. A Mac number is not a container number.
5. The agent wrote a fake `systemd-run`, because `platform/repo/mirror.test.ts` calls it.
6. Admission adds the hard limits of the live sandboxes. It holds a run when the sum is over the pool (`platform/runs/admission.ts`). The pool default is 8192 MB (`platform/sandbox/defaults.ts`). The live run limit default is 4 (`platform/config.ts`). The host sets neither.
7. The platform records no memory peak and no kill count. A memory kill has no failure reason of its own. The one hint for sandbox memory says "lower" (`platform/runs/failure-cause.ts`, `sandbox_memory`).
8. The host: the guest of the service has a cap of 12 GiB and peaked at 3.5 GiB in 9 days. The physical host has 32 GiB, with 12.4 GiB used and an alert at about 24.9 GiB.
9. `bun run lint` fails in a checkout that holds worktrees under `.claude/worktrees`: "Plugin name 'agents' is already registered".

## 3. The owner's decisions

Made on 2026-12-10. Do not reopen them.

1. Hard limits stay. No burst model.
2. Postgres stays. No SQLite, and no embedded Postgres for tests.
3. `/tmp` moves to disk, as a volume of its own. Not through `TMPDIR`.
4. The memory limit, the image and the check command will belong to the repository (the run profile), not to the agent. This build writes only the spec of the run profile.
5. Target sizes: builder limit 4 GiB, pool 12 GiB, guest 16 GiB. The host measurement can correct the builder limit.
6. Development cost and migration effort carry no weight. Choose by quality, simplicity, robustness and long-term upkeep.

## 4. The waves

### 4.1 Wave 1: the fixes and the specs

Each task is one pull request. They run at the same time.

| Task | File | Repository |
|---|---|---|
| The scratch volume | [01-scratch-volume](issues/01-scratch-volume.md) | this one |
| The memory record | [02-memory-record](issues/02-memory-record.md) | this one |
| The one test cluster | [03-one-test-cluster](issues/03-one-test-cluster.md) | this one |
| The small fixes | [04-small-fixes](issues/04-small-fixes.md) | this one |
| The host sizes | [05-host-sizes](issues/05-host-sizes.md) | the host setup repository |
| The run profile spec | [06-run-profile-spec](issues/06-run-profile-spec.md) | this one |

The scratch volume, the memory record and later the two wave 2 tasks all change `platform/sandbox/podman.ts`. Expect a merge conflict. The later pull request rebases.

### 4.2 Wave 2: the pool limit and the kill order

These start after the scratch volume and the memory record are on `main`. Each starts with a probe. If the probe fails, the task stops and reports. It does not build a workaround.

| Task | File |
|---|---|
| The pool parent limit | [07-pool-parent-limit](issues/07-pool-parent-limit.md) |
| The kill order | [08-kill-order](issues/08-kill-order.md) |

### 4.3 Wave 3: the release

| Task | File |
|---|---|
| The version bump | [09-version-bump](issues/09-version-bump.md) |

This release carries the wave 1 code only. The pool parent limit and the kill order ship in a later release.

The tag waits for the owner's word.

### 4.4 The owner's steps

1. Measure the memory of one builder run on the host. The result can correct the 4 GiB builder limit.
2. Review and merge each pull request.
3. Tag the release. Deploy the host sizes and build the sandbox image.
4. Retry ticket #216.
5. Pick the options of the run profile spec.

## 5. Tests

Each test guards a named bug (`docs/testing.md`). The issue file of each task names its bugs.

| Bug | Task |
|---|---|
| "A file in /tmp counts as memory of the run" | The scratch volume |
| "Scratch files stay on the host after a run ends" | The scratch volume |
| "A run fills the disk through /tmp past its disk limit" | The scratch volume |
| "A run dies from memory and the owner sees only exit code 137" | The memory record |
| "The hint tells the owner to lower a limit that was too low" | The memory record |

## 6. Done when

1. The six code tasks of this repository are on `main`: the scratch volume, the memory record, the one test cluster, the small fixes, the pool parent limit and the kill order. A wave 2 task that stops at its probe counts as done when its report is on the build record.
2. The owner deployed the host sizes: guest 16 GiB, pool 12 GiB.
3. Ticket #216 ran to a pull request with no memory kill.
4. The run page of that run shows its memory peak.

## 7. Out of scope

- Spec #215 and its tickets #216, #217 and #218 belong to the ticket loop. This build does not change them.
- The build of the run profile. This build writes only its spec.
- `sandbox/Containerfile`, `platform/tools/pr.ts` and `platform/attachments/`. The ticket loop changes them.
- A burst or soft memory model (an owner decision, section 3).
