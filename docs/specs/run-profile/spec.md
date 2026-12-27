# Spec: the run profile

Removed with the agents in code (decision [0022](../../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)).

Status: built. The owner decided the 7 choices of section 6 on 2026-12-10. The five tasks of section 10 are on `main`: the loader (PR 402), the image build (405), the approval (406), the limits from the profile (407) and the check with the `pr.open` gate (408). PR 418 raised the default memory to 4096 MB and the command time to 600s. The design text in sections 3 to 5 follows the decisions. Section 6 keeps the other options as the record of what was weighed.
Date: 2026-12-10.

This is a delta spec on [SPEC.md](../../../SPEC.md) and [the coding agent spec](../m4-coding-agent.md). It changes only what it names. "M4 6.9" means section 6.9 of the coding agent spec.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Today the agent file holds the image, the memory and the other limits of a sandbox (M4 7, `platform/define/agent.ts`). One builder agent works on every repository of the owner (M4 6.15). So one agent file must fit the largest repository, and the agent cannot know what a repository needs. Run 17 of the builder agent died from a memory kill at the 2048 MB of its agent file while it ran the check command of this repository.

The run profile moves three things from the agent to the repository:

1. **The image.** An image file in the repository, on top of the pinned base image of the platform.
2. **The limits.** Memory, processors, processes, disk and the time of one command.
3. **The check command.** A list of commands that run one after the other, and that prove the work of a run.

The platform applies a profile only after the owner approves its exact content. A run can edit any file of its repository, and a file of the repository is text that the model may obey (M4 4.3, the first attacker). So a run must never raise its own limits or change its own image.

The success points:

1. A run on `jrnxf/tiller` gets 4 GiB, the Postgres 17 programs and a check command that runs the checks one after the other. No agent file names any of them.
2. A profile change that a run makes has no effect until the owner merges it and approves the new content.
3. A failed check command shows which step failed, and a memory kill in it shows as a memory kill.

## 2. Facts

Each fact has a plain name. Each fact held on 2026-12-10, before the tasks of section 10, unless its row names a later date. "No data" means that nothing was measured and no source was found.

| Name | Fact | Source |
|---|---|---|
| Run 17 | The builder run on ticket 216 died after 11m, at 4.19 USD, with exit code 137. The memory peak of its container was 2G, at a limit of 2048 MB. Its last command was `bun preflight` | The host journal, 2026-12-10 |
| Parallel checks | `bun preflight` starts five checks at once: lint, format, typecheck, tests and the registry build | `scripts/preflight.ts:8-14` |
| Custom image | The agent file can already name another image (`workspace.image`). Its labels come from the default image that it is built from. A run fails at its start when the labels do not match the service | `platform/define/agent.ts:103`, `platform/runs/workspace.ts:459-476` |
| Image hash | The build of the default image writes a hash of every file of `sandbox/` into the label `tiller.build` | `platform/sandbox/image-fit.ts:55-96` |
| Limit bounds | The platform default and maximum of each limit (before PR 418, 2026-12-18): memory 2048 MB (max 8192), processors 2 (max 9), processes 512 (max 512), disk 4 GB (max 9), command 120 s (max 600) | `platform/define/agent.ts:150-160` at `77cd0c9ea`. PR 407 moved the bounds to `platform/profile/limits.ts`. |
| Admission | Admission adds the memory limits of the live sandboxes and holds a run when the sum is over `SANDBOX_MEMORY_TOTAL_MB` (default 8192). It reads the limit from the agent | `platform/runs/admission.ts:153-198`, `platform/sandbox/defaults.ts:6` |
| A repository setting | The network level is already a setting of the repository, kept in `repository_networks` and set only by the owner in the web app | M4 6.15, migration 0051 |
| Postgres layer | A layer that installs `postgresql-17` on top of `tiller-sandbox:2` built in 15 s, and in 1 s from the cache. It added 313 MB (1.196 GB to 1.509 GB). The labels of the base stayed | Measured on the development machine, 2026-12-10, rootless Podman |
| Change rate | In the 30 days before 2026-12-10, the head of the default branch moved 203 times (first-parent history), about 7 times a day. 7 of these 203 head moves touched `sandbox/Containerfile` or `scripts/preflight.ts` (3.4%). Counted over the non-merge commits, not head moves, 9 of 1098 non-merge commits touched these files (0.8%) | `git log --first-parent`, `git log --no-merges` |
| Postgres in tests | The test helper needs `initdb` and `pg_ctl` on `PATH`, or their folder in `PG_BIN`. Debian puts them in `/usr/lib/postgresql/17/bin` | `platform/testing/postgres.ts:58`, `docs/agents.md:342` |
| Host measurement | The checks of `bun preflight` ran in a container with the flags of a run, a limit of 8 GiB and 2 processors. No memory kill. With `/tmp` in RAM, the peak was 2124 MiB (862 MiB of processes, 1077 MiB of file cache, 506 MiB of `/tmp`). With `/tmp` on disk, the peak was 1727 MiB (841 MiB of processes). The tests took 285 s. Not measured: the pack check, the browser tests, the `claude` process and a Postgres download | The service host, 2026-12-10 |
| JSONC | `Bun.JSONC.parse` reads comments and trailing commas, and reads plain JSON unchanged | Bun 1.4.4, 2026-12-10 |
| YAML types | `Bun.YAML.parse("ver: 1.10")` gives the number `1.1`, not the text `1.10` | Bun 1.4.4, 2026-12-10 |
| Result schema | The platform already turns a zod schema into a JSON Schema with `z.toJSONSchema`, for agent results | `platform/define/agent.ts:440-444` |

## 3. The profile

### 3.1 What a profile holds

A profile is two files in the folder `.tiller/` of the repository (choice 1):

- `.tiller/profile.jsonc`: the limits and the check command, in JSONC (JSON with comments and trailing commas).
- `.tiller/Containerfile`: the image file. It is optional. With none, the run uses the base image.

`.tiller/profile.jsonc`:

```jsonc
{
  "$schema": "https://raw.githubusercontent.com/jrnxf/tiller/main/schemas/run-profile.v1.schema.json",
  "version": 1,
  "limits": { "memoryMb": 4096, "cpus": 2, "pids": 512, "diskGb": 4, "commandSec": 600 },
  "check": [
    { "name": "lint", "run": ["bun", "run", "lint"] },
    { "name": "tests", "run": ["bun", "run", "test"] }
  ]
}
```

- `version` is 1. A file with another version fails to load, with the version that the service knows.
- `limits` holds the limits of M4 6.9 that belong to the repository. Each one is optional, and a missing one takes the platform default. The platform maximums stay (fact "Limit bounds"). Time of the run, model spend and the network cap stay in the agent file: they belong to the agent and the owner, not to the code (3.4).
- `check` is a list of steps. Each step has a `name` and a `run`: an argument list, not a shell line. The steps run one after the other (3.5).
- `checkFiles` is a list of paths and folders that the check steps depend on. The `pr.open` card names a change to any of them (3.5).
- An unknown key fails the load. A typo must not drop a limit to its default with no word.

The file format:

- The service reads the file with `Bun.JSONC.parse`, then checks it against the zod schema of the profile in the platform. The zod schema is the one source of truth. The editor help below never replaces this check.
- A plain `.tiller/profile.json` also works. Plain JSON is valid JSONC, and `Bun.JSONC.parse` reads it unchanged (fact "JSONC"). The service uses the one file that it finds.
- A repository with both `.tiller/profile.jsonc` and `.tiller/profile.json` gets an error: "Two profile files in .tiller/: keep one". One file holds the truth. The settings page shows the error and has no **Approve**, and a run treats the profile as one that waits for approval (3.7).
- `$schema` is an optional text key. The service accepts it and ignores its value. It names the JSON Schema of the profile, so an editor completes the keys and marks a wrong type.

The JSON Schema file:

- A script of the platform writes it from the zod schema with `z.toJSONSchema(schema, { target: "draft-7" })`, as the platform already does for agent results (fact "Result schema"). Draft 7 is the dialect of the result schemas too. No data on which dialect each editor reads best.
- It lives in the repository at `schemas/run-profile.v1.schema.json`, and the package publishes it (`files` in `package.json` gets `schemas/`). Its public address is `https://raw.githubusercontent.com/jrnxf/tiller/main/schemas/run-profile.v1.schema.json`. A profile names this address in `$schema`.
- The `v1` in the name is the `version` of the profile. A new version gets a new file, so the address of an old version never breaks.
- The check of this repository (`bun preflight`) writes the schema again and fails when it differs from the file in the repository. So the file cannot drift from the zod schema.

The image file:

- Its first two instructions are `ARG TILLER_BASE` and `FROM ${TILLER_BASE}`. An argument in `FROM` must be declared before it, or it expands to nothing. The service passes the base image by its image id as the build argument `TILLER_BASE`. So the profile cannot name another base, and a new base makes a new build.
- It has one stage, and no `COPY` and no `ADD`. The build gets an empty folder as its context. So the two files of the profile are all that the approval must cover. A profile that needs a file in its image downloads it in a `RUN` step with a checksum, as `sandbox/Containerfile` does for Bun and Node.
- It may not set `LABEL tiller.*`, `USER`, `ENTRYPOINT` or `CMD`. The service checks the text before the build. The labels of the base must reach the run untouched (fact "Custom image").

### 3.2 The approval

The service reads the profile with git from its mirror, never from a workspace. It reads the two files at the head of the default branch. It hashes them:

`profile hash = SHA-256(<profile file name> \0 <bytes> \0 "Containerfile" \0 <bytes>)`

The profile file name is the name that the service found: `profile.jsonc` or `profile.json`. So a rename of the file, with the same bytes, asks for a new approval. A missing image file hashes as empty bytes. The approval pins this hash (choice 2).

Two new tables hold the approvals:

- `profiles` holds one row for each approved content: the profile hash, the repository, the name of the profile file, the content of both files, who approved it, and when. A row is never changed and never removed while a workspace names its hash. The content is kept so that a run never reads the profile from git again, and so that the service can build a swept image again.
- `repository_profiles` holds one row for each repository with an approved profile: the repository, in lower case, and the hash of its current approved profile.

The workspace row of a run keeps the profile hash that the run uses.

The owner approves in the web app:

- The settings page of a repository shows "Profile: approved", "Profile: changed, awaits approval", "Profile: removed, awaits approval" or "No profile".
- For a changed profile, it shows the full text of both files and a diff against the approved content. **Approve** writes the row. The button sends the hash that the page showed. The service refuses the approval when the hash on the default branch differs from it, so the owner approves only what they read.
- The service checks the content before the button shows: one profile file only, the format of 3.1, the platform maximums, and the memory against the pool (3.4). A profile that fails a check shows the reason, and has no **Approve**.
- No route lets a run or a tool approve a profile, as with the network level (M4 6.15).

The service looks for a changed profile at two times. Today the mirror fetches the head of the default branch only when a run needs it (`platform/runs/skills.ts:221`), so a merge alone would show nothing until the next run.

- At each `push` event of the default branch of a repository where the App is installed. The service reads the two files from the commit of the event. The App gets the event through the one GitHub webhook of the platform. If the App does not subscribe to `push` yet, the build adds it.
- At the start of each run, when the mirror fetches the head.

A changed profile adds one item to the owner's inbox, with a link to the settings page.

### 3.3 When a run edits the profile

A run uses the approved profile that held at its start, by its hash. It never reads the profile files of its own workspace.

- A resume keeps the profile of its run. The run goes on in the same container setup.
- A retry and a follow-up take the current approved profile of the repository. A profile has no order from safe to unsafe, as the network level has: less memory only causes a kill. So a follow-up after the owner approves more memory gets the new memory. The workspace is a volume, so it fits a new image.

A run may edit `.tiller/` like any other file (choice 3). The `pr.open` card names each changed file under `.tiller/` on a line of its own: "This pull request changes the run profile. It applies only after you merge it and approve it." After the merge, the changed profile goes through 3.2.

### 3.4 The limits, the agent and the pool

The limits of a run come from its profile. A repository with no approved profile uses the platform defaults. Since 2026-12-18 the default memory is 4096 MB and the default time of one command is 600 s, the values of the builder before this spec: builder runs on two large repositories passed 2048 MB in 8 of 27 runs, and at most 2 builder runs were live at once. `workspace.limits` leaves the agent file (choice 5). An agent file that still has it fails to load, with the line "Move the limits to the profile of the repository (.tiller/profile.jsonc)".

The agent file keeps `limits.maxMinutes`, `limits.maxUsd` and `workspace.maxNetwork`. They cap the cost and the reach of the agent. A lower memory cap, in contrast, would only kill a run that the repository sized right.

Admission reads the memory of the run, not of the agent. The queued run keeps its repository in `runs.repository` (M4 6.15), so admission finds its profile before the sandbox starts. The settings of the `sandbox_memory` limit record change: `memoryMb` in `.tiller/profile.jsonc` (where: `repository`, change: `lower`) and `SANDBOX_MEMORY_TOTAL_MB` (host, raise). The failure model of [run failure](../run-failure.md) gets the new value `repository` for `where`.

The approval refuses a profile whose memory is over `SANDBOX_MEMORY_TOTAL_MB`, so a run cannot fail at its start for that reason while the pool stays at or above the approved memory. A later change of the pool to below an approved profile marks that profile "over the pool" on its page, and its runs fail at their start, as today.

### 3.5 The check command

The check command of the profile is the proof of the work of a run. Two places use it (choice 6):

1. The prompt. The platform lines of the prompt (M4 6.10) name the check steps and say: "Run the check of the repository with the tool `check.run`, not by hand."
2. The gate. `pr.open` runs the check before it imports the bundle. It runs through the detached exec that the service keeps for its own commands (M4 6.5), in the sandbox of the run, with the limits of the run. A failed step refuses `pr.open`, and the model gets the name of the step, its exit code and the last 30 000 characters of its output (M4 6.9). The model can fix the work and call `pr.open` again.

`check.run` is a new built-in host tool with no input. It runs the same steps and returns the same result, so the model sees the gate before it calls `pr.open`.

The steps run one after the other, never at once. Each step has the command time of the profile (`commandSec`). The run time of the agent holds over all of them.

The transcript shows one check block for each call: one line for each step with its name, its time (`12s`) and pass, fail or not run. A step that a memory kill ended shows "memory kill" and the peak of the memory record (task "the memory record" of the sandbox memory build), not "exit code 137". After a memory kill the steps after it do not run.

A memory kill in a check step can still end the whole run. The check runs in the cgroup of the sandbox, beside `claude`, and the kernel picks which process to kill. The kill order task of the sandbox memory build looks for a way to make the kill take the command and not `claude`. Until it lands, a kill can end the run with no check block. The memory record still names the kill and the peak on the run page.

The check proves less than it seems. Its steps call the scripts of the workspace (`bun run test` reads `package.json`), and the run can edit them. A run that turns `"test"` into `"true"` passes the gate. The gate stops a model that forgets or skips the check. It does not stop a model that cheats. The profile field `checkFiles` lists the files that the steps depend on (for this repository: `package.json` and `scripts/`). The `pr.open` card names a change to any of them on a line of its own: "This pull request changes a file of the check." CI on the pull request runs on GitHub, outside the run, and the owner reads its result before a merge.

A run that reaches its time limit or its spend cap in the check fails with that cause, as today. After 3 refused `pr.open` calls in one run, the run ends with no pull request and the reason "The check of the repository failed 3 times". A ticket run then goes to `needs_human` (ticket loop 5.3). No data supports 3: it bounds the cost of a loop on a check that the run cannot fix.

### 3.6 The image build and its cache

The service builds the image of a profile when the owner approves it, and again at the start of a run when the image is missing (choice 4).

- The tag is `tiller-profile:<first 16 characters of the build key>`. The repository name is not in the tag: an image name must be lower case, and a repository name may hold upper case or start with a dot. The build key is the SHA-256 of the profile hash and the image id of the base.
- The build runs rootless Podman on the host, like `tiller sandbox build`, with the empty context of 3.1.
- The build has the network of Podman by default. It needs it to download packages. The runs never get it: a run keeps the network level of its repository (M4 6.15). The `RUN` lines are approved content, so the build runs only text that the owner read.
- A build at the start of a run shows a "Building the image of the profile" step in the transcript. A failed build fails the run with kind `start`, with the last lines of the build output as the detail of the failure. The **Build again** button is not built: a retry of the run builds again.
- The profile image replaces only the base image. An agent with an image of its own keeps it, and the service logs that the image file does not apply.
- Before pre.35 (2026-12-18) the service built no profile image at an approval or a run start, and every run started from the base image.
- A deploy that changes the base image (a new SDK, a change of `sandbox/`) changes the build key of every profile. The next run of each repository builds its image. For this repository that costs 15 s (fact "Postgres layer"). `tiller sandbox ensure` gets a flag `--profiles` that builds every approved profile, for a deploy that wants no wait at the next start.
- The sweeper removes a profile image that no live or kept workspace uses and that is not the image of the current build key. One profile image on the host costs about 313 MB over the base for this repository. No data for other repositories.

### 3.7 A repository with no profile, or a profile that waits

| State | What a run gets |
|---|---|
| No profile files on the default branch | The base image, the platform defaults, no check. The transcript says "No run profile: platform defaults" |
| An approved profile, and the default branch holds the same content | The approved profile |
| An approved profile, and the default branch holds other content | The approved profile. The start form and the transcript say "The profile changed and waits for approval" (choice 7) |
| An approved profile, and the default branch has no profile files | The approved profile, as for a change (choice 7). The transcript says "The profile changed and waits for approval". The settings page says "Profile: removed, awaits approval", shows the approved files as removed, and the repository is in Needs you. **Approve removal** ends the approval, and the next runs get the base image, the platform defaults and no check |
| Profile files, and no approval yet | The base image and the platform defaults, no check. The start form and the transcript say "The profile waits for approval" |

## 4. The first profile: `jrnxf/tiller`

`.tiller/profile.jsonc`:

```jsonc
{
  "$schema": "https://raw.githubusercontent.com/jrnxf/tiller/main/schemas/run-profile.v1.schema.json",
  "version": 1,
  // 4096 MB: the checks of bun preflight peaked at 2124 MiB with /tmp in RAM
  // and at 1727 MiB with /tmp on disk, with no memory kill at a limit of
  // 8 GiB (host measurement, 2026-12-10). The rest is room for the claude
  // process and the pack check, which were not measured.
  "limits": { "memoryMb": 4096, "cpus": 2, "pids": 512, "diskGb": 4, "commandSec": 600 },
  "check": [
    { "name": "lint", "run": ["bun", "run", "lint"] },
    { "name": "format", "run": ["bun", "run", "format:check"] },
    { "name": "typecheck", "run": ["bun", "run", "typecheck"] },
    { "name": "tests", "run": ["bun", "run", "test"] },
    { "name": "registry", "run": ["bun", "run", "registry:build"] },
    { "name": "pack", "run": ["bun", "run", "pack:check"] }
  ],
  "checkFiles": ["package.json", "scripts/"]
}
```

`.tiller/Containerfile`:

```Dockerfile
ARG TILLER_BASE
FROM ${TILLER_BASE}
# The Postgres 17 programs for the throwaway test clusters
# (platform/testing/postgres.ts). The apt sources of the base point at a
# fixed Debian snapshot, so the version cannot move.
ARG POSTGRESQL_VERSION=17.12-0+deb13u1
RUN apt-get -o APT::Sandbox::User=root update \
 && DEBIAN_FRONTEND=noninteractive apt-get -o APT::Sandbox::User=root \
      install -y --no-install-recommends "postgresql-17=${POSTGRESQL_VERSION}" \
 && rm -rf /var/lib/apt/lists/*
ENV PG_BIN=/usr/lib/postgresql/17/bin
```

17.12-0+deb13u1 is the candidate of the Debian snapshot of the base image on 2026-12-10 (`apt-cache policy postgresql-17` in `tiller-sandbox:2`). A move of the snapshot needs a new version here.

The reasons for each value:

- **4096 MB.** The owner's target for the builder. Run 17 died at 2048 MB in `bun preflight` with five checks at once. The host measurement ran the same checks at once in a container with the flags of a run, and found a peak of 2124 MiB with `/tmp` in RAM and 1727 MiB with `/tmp` on disk, with no memory kill at 8 GiB (fact "Host measurement"). The serial check of this profile starts fewer processes at once, so its peak is likely lower. No data yet for the serial check itself. The `claude` process and the pack check were not measured, and the rest of 4096 MB is room for them. The default pool of 8192 MB holds 2 runs at 4096 MB. The host sizes task of the sandbox memory build sets the pool to 12288 MB, the owner's target, which holds 3.
- **2 processors, 512 processes, 4 GB disk.** The platform defaults (M4 6.9). The disk holds a clone of 1.24 GiB after install, typecheck, lint and build (M4 3.1). The scratch volume task of the sandbox memory build moves `/tmp` to disk, and may add to the disk of a run. No data yet for the sum.
- **600 s for one command.** `bun test` took 115 s on the development machine (M4 6.9). The pack check takes 3 to 4 minutes (`docs/release.md:7`). 600 s is the platform maximum.
- **The check, one step after the other.** The order of `bun preflight`, with no parallel group. A serial check trades time for a lower peak. No data yet for the time of the serial check in the container.
- **No browser tests.** `bun run test:e2e` needs Chromium. The image holds none, and the Playwright download host is not on the `limited` list (M4 6.15). The browser tests stay a gate of `bun preflight` on the owner's side and in CI, until a profile adds a browser.

## 5. Threat model

The attackers of M4 4.3 stay. The profile adds two assets to guard:

| Asset | What guards it |
|---|---|
| The memory, the processors and the disk of the host (M4 4.2) | A run cannot raise its own limits: the run reads the approved row, never its workspace (3.3). The approval refuses a profile over the platform maximums or the pool (3.2, 3.4) |
| The host during an image build | The build runs only approved text, rootless, with an empty context (3.1, 3.6). It never mounts a host path and never gets a secret |

What stays possible:

- A merged profile change that the owner approves without a careful read. The diff on the approval page and the line on the `pr.open` card lower this. They are not a guarantee.
- An approved `RUN` line that downloads from a host that later serves other bytes. A checksum in the line guards against it, as in `sandbox/Containerfile`. The service cannot enforce one.
- The check command is code of the repository. It runs in the sandbox with the limits of the run, so it gets no more than the run already has.
- A run can weaken the check through the scripts that its steps call, and pass the gate. The `checkFiles` line on the `pr.open` card shows it. It does not block it (3.5).

## 6. Choices

The owner decided each choice on 2026-12-10. **Decided** marks the pick, with its reason. The other options stay as the record of what was weighed. The text of sections 3 to 5 follows the decisions.

### 6.1 Where the profile lives, and its format

| Option | What it means for the owner | Cost |
|---|---|---|
| **Decided (owner, 2026-12-10).** A: `.tiller/profile.jsonc` with a `$schema` key, and `.tiller/Containerfile`. A plain `.tiller/profile.json` also works | Comments in the profile. The editor completes keys and marks wrong types from the JSON Schema. The service reads JSONC and runs no code of the repository to read it | A JSON Schema file to publish, made from the zod schema, and a check that it does not drift |
| B: `.tiller/profile.json`, plain JSON. The first recommendation | The service reads JSON and runs no code of the repository | A JSON file has no comments, so the reason for a limit lives elsewhere |
| C: `.tiller/profile.toml` | Comments in the profile. TOML has explicit value types | `Bun.TOML.parse` reads it with no new dependency. TOML has no schema of its own, so the editor gives no help |
| D: `.tiller/profile.yaml` | Comments in the profile | Implicit types change values: `ver: 1.10` reads as the number `1.1` (fact "YAML types") |
| E: `agents.profile.ts`, a TypeScript file | Types and comments, like an agent file | The service reads the profile on the host before the sandbox starts, and a run can edit the file. So a TypeScript profile means running repository code outside the sandbox. That breaks the rule of M4 4.4 that the service runs nothing from the sandbox side |
| F: a row in the platform, set in the web app | No file in the repository | The owner decided that the profile belongs to the repository. A run cannot propose a change in its pull request |

Reason for A: JSONC gives comments and, with `$schema`, the editor help of a typed file, and the service still runs no repository code (E). JSONC reads what the file says, with no implicit types (D). TOML has explicit types but no schema, so the editor cannot help (C). Plain JSON stays valid, so B is a subset of A, not a rival. The zod schema stays the one check of the service, and the JSON Schema comes from it.

### 6.2 How the approval pins the content

| Option | What it means for the owner | Cost |
|---|---|---|
| **Decided (owner, 2026-12-10).** A: a hash of the two profile files | One approval for each change of the profile, whatever else changes | A new table and a settings page |
| B: the commit of the default branch | One approval for each move of the head of the default branch | 203 head moves in 30 days (first-parent history): about 7 approvals a day. 196 of them touch no profile file |
| C: a hash of the profile file only, the image file trusted after a merge | The owner approves the limits, not the image | An image file runs `RUN` lines on the host at build. A run can propose one, and a quick merge would build it with no approval |
| D: no approval, the merge is the approval | No new step | The merge of a large pull request can carry a profile change that nobody looked at. The owner's rule asks for an approval of the exact content |

Reason for A: in 30 days, 7 of 203 head moves of the default branch touched the image file or the check script (3.4%). A content hash asks for about 7 approvals a month, against about 200 for B. Counted over the non-merge commits, not head moves, 9 of 1098 non-merge commits touched these files (0.8%). The empty build context (3.1) keeps the hash to two files.

### 6.3 What happens when a run edits the profile

| Option | What it means for the owner | Cost |
|---|---|---|
| **Decided (owner, 2026-12-10).** A: the edit goes into the pull request with a line on the card. It applies after the merge and an approval | A run can propose a better profile, for example a new package in the image | One line on the `pr.open` card |
| B: `pr.open` refuses a commit that changes `.tiller/` | A run never proposes a profile change. The owner writes each one by hand | A run that needs a new package in the image ends with "cannot do" |
| C: the edit applies to the same run at once | The run can fix its own limits | A run raises its own memory. This breaks the reason for the approval |

Reason for A: the approval of 6.2 already guards the effect, so a refusal adds no safety. No data on how often a run would propose a change.

### 6.4 How the image is built and cached

| Option | What it means for the owner | Cost |
|---|---|---|
| **Decided (owner, 2026-12-10).** A: the service builds at the approval, and again at a run start when the image is missing | The first run after an approval starts at once. A run after a base change waits for one build | A build step in the service, and a sweep of old images |
| B: the service builds only at a run start | No build until a run needs it | Each first run after a change waits for the build |
| C: the owner builds by hand with `agents profile build owner/name`. A run fails at its start with the command | The owner controls each build | One more manual step after each approval and each deploy that changes the base |
| D: CI builds the image and pushes it to a registry | Builds off the host | A registry credential on the host, a workflow in each repository, and the owner's rule of no GitHub Actions deploys |

Reason for A: the Postgres layer built in 15 s and in 1 s from the cache, and added 313 MB. A build at the approval hides those 15 s from the first run. The build at start covers a base change, which the service cannot see at the approval.

### 6.5 How the profile limits relate to the agent limits and the pool

| Option | What it means for the owner | Cost |
|---|---|---|
| **Decided (owner, 2026-12-10).** A: the profile sets the sandbox limits. `workspace.limits` leaves the agent file. The pool stays a host setting, and the approval refuses a profile over it | One place for each limit. A repository that needs 4 GiB gets 4 GiB from any agent | Each agent file with `workspace.limits` changes once |
| B: the agent caps the profile: a run gets the lower of the two, as with the network level | An agent can stay small | A cap below the need of the repository is a memory kill, as in run 17. Less network fails safe, less memory does not |
| C: the agent sets a floor: a run gets the higher of the two | An agent can ask for more than a small profile | Two places to read for one number. No data on an agent that needs more than its repository |
| D: the profile sets the limits, and the agent keeps an override | A test agent can force a value | Two sources again, and the override hides the profile |

Reason for A: run 17 died at the 2048 MB of its agent file, a number that the agent could not know for the repository. The owner decided that the limit belongs to the repository.

### 6.6 How the check runs, and how a failed check shows

| Option | What it means for the owner | Cost |
|---|---|---|
| **Decided (owner, 2026-12-10).** A: a gate in `pr.open` and a `check.run` tool. A fail refuses the pull request and returns the failed step to the model. After 3 refusals the run ends with no pull request | A pull request never opens on a failed check. The transcript shows each step and a memory kill by name | The gate adds the time of the check to each `pr.open` call. No data yet for that time in the container |
| B: the prompt names the check, and the model runs it by hand | No new code | The model can skip it or run it in parallel, as run 17 did with `bun preflight` |
| C: a gate that only reports: the pull request opens, and its body says which step failed | The owner sees every attempt | The owner reviews pull requests that fail their own check |
| D: the service runs the check after the last turn, outside the tool loop | The model cannot skip it | The model cannot fix a failure, so the run ends with no pull request |

Reason for A: run 17 ran the check by hand, five checks at once, and died from a memory kill. A gate runs the steps one after the other under the control of the service, so the result is a typed record, not a guess from exit code 137. No data supports the limit of 3 refusals.

### 6.7 What a run gets when the profile changed and waits for approval

| Option | What it means for the owner | Cost |
|---|---|---|
| **Decided (owner, 2026-12-10).** A: the last approved profile, with a line that a newer one waits | Runs go on with the limits that the owner approved | The image may lack a package that the newer profile adds |
| B: the platform defaults until the approval | A clear rule: only the newest content counts | A repository that asks for 8192 MB drops to the 4096 MB default, and loses its image and its check |
| C: the run waits in the queue until the approval | No run with an old profile | A merge of a profile change stops all runs of the repository until the owner acts |

Reason for A: the approved profile is content that the owner read, so it stays safe. B can bring back a memory kill like the one of run 17 for a repository that asks for more than 4096 MB. No data on how long an approval waits.

## 7. Success criteria

1. A run on a repository with an approved profile gets the memory, processors, disk and image of the profile, whatever its agent file says.
2. A run that edits `.tiller/profile.jsonc` gets the limits of its start. Its `pr.open` card names the change.
3. A profile change on the default branch is not used until the owner approves the hash that the page showed.
4. A profile over the pool or a platform maximum has no **Approve** button.
5. `pr.open` refuses a commit whose check fails, and the model gets the failed step.
6. A memory kill in a check step shows as a memory kill, with the peak.
7. A run on `jrnxf/tiller` runs `bun run test` with its throwaway Postgres clusters in the sandbox, with no download by the agent.

## 8. Risks and unverified points

- **4096 MB is not measured for the serial check.** The host measurement covers the checks of `bun preflight` at once: peak 2124 MiB with `/tmp` in RAM, 1727 MiB on disk. It does not cover the serial check, the pack check or the `claude` process.
- **The time of the serial check in the container is not measured.** With a command time of 600 s and a run time of 60 minutes, 3 checks of the pack step could fill much of a run.
- **The build has the default network.** An approved `RUN` line can reach any host at build time. A build through the egress proxy at the level of the repository would close it. Not in this spec.
- **One base image.** All profiles build on `tiller-sandbox:2`. A repository in another language still gets Bun, Node and the compiler tool chain. No data on a repository that needs a smaller base.

## 9. Out of scope

- The build of any part of this spec. This file is the spec only.
- A browser in the image of `jrnxf/tiller`.
- Profiles for more than one image per repository, or for a branch other than the default branch.
- A change to the network level. It stays a setting of the repository in `repository_networks`.

## 10. Tasks

1. The profile loader: the zod schema, the JSONC read, the two-file error, the JSON Schema file and its drift check, the image file checks, the hash, and the two tables with their migration.
2. The approval page and the inbox item.
3. The image build, the cache tag, the sweep and `tiller sandbox ensure --profiles`.
4. The limits from the profile: admission, the executor, the limit record, and the removal of `workspace.limits`.
5. The check: `check.run`, the gate in `pr.open`, the check block of the transcript, and the first profile of `jrnxf/tiller`.
