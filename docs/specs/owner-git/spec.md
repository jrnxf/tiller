# Spec: the owner's git buttons

Status: approved. The owner decided the five choices of section 6.1 on 2026-12-23. Issues 01 to 06 are built. 10 issue files are in `issues/`.
Date: 2026-12-24.

The layout is in [the issue tracker note](../../agents/issue-tracker.md). It builds on the [thread protocol spec](../thread-protocol/spec.md), the [thread screens spec](../thread-screens/spec.md) section 5.7 and the [hub copy spec](../hub-copy/spec.md) section 5.8.

## 1. Objective

The owner can commit, push and open a pull request from the Changes part of the thread panel, with no terminal. A small model drafts the commit message or the pull request text, and the owner edits it before the commit.

The spec is a success when all of these are true:

1. The Changes head shows the next git step of the thread: "Commit", "Push" or "Create PR". With an open pull request it shows the "Open PR" link, as today.
2. "Commit" opens a dialog with each changed file ticked and a drafted message. The commit holds only the ticked files.
3. An owner commit runs no hook, no clean filter and no other program that the folder or its git config names.
4. The phone has the same buttons, through the hub.
5. While a turn runs, the buttons are off, with a line that says why.

## 2. Facts

All lines are on main at `a2a3236a`.

### 2.1 The code of today

| Fact | Where |
|---|---|
| The commands are one zod union, `commandSchema`. The three `pr.*` commands are in it, and `pr.merge` takes an optional `head`, the commit that the owner saw | `chat/protocol/commands.ts:175-230` |
| The session frame holds fields that are not in the log: `changes` and `commands` among them. The wire schema is a loose object | `chat/protocol/session.ts:531-555`, `chat/protocol/schema.ts:1008-1015` |
| `PlaceChanges` has no count of commits that wait for a push | `chat/protocol/session.ts:506`, `chat/protocol/schema.ts:990` |
| The host routes the `pr.*` commands to `HostOptions.pullRequest` and keeps a receipt | `runner/thread/host.ts:293`, `runner/thread/host.ts:2010-2025` |
| The host sets the session fields `changes` and `commands` | `runner/thread/host.ts:849`, `runner/thread/host.ts:1227` |
| Each git call of the runner adds `SAFE_CONFIG`: no hooks path, no fsmonitor, no auto maintenance, no auto gc | `runner/github/git.ts:46` |
| The agent push runs from a fresh bare repository, with `--no-verify --no-signed --no-follow-tags`. It refuses the default branch and a branch with no new commit | `runner/github/git.ts:392` (`pushBranch`) |
| The agent's `pr_open` tool pushes the branch, then creates the pull request and links it to the thread | `runner/tools/pr.ts:181` (`prOpen`) |
| A one-shot model call with no tools and a JSON answer exists for the model pick | `platform/model-pick/sdk-call.ts` |
| The Changes head of the panel holds the counts and the "Open PR" link | `web/src/components/thread/thread-panel.tsx:713-751` |
| The panel logic is pure functions | `chat/client/thread-panel.ts:97` (`pullRequestAction`), `:391` (`changesPanel`) |
| The hub has no route that takes a command from a device. `sendCommand` of the hub line has no caller yet | `platform/http/routes/threads.ts`, `platform/hub/line.ts:225` |
| The runner side of the line runs a `command` frame already | `runner/hub/line.ts:682-708` |

### 2.2 Comparable products

The build 3 research read these sources on 2026-12-23 and 2026-12-24. "Not stated" means the pages that were read say nothing.

| Choice | Zed | Codex app | T3 Code | Conductor | Claude Code |
|---|---|---|---|---|---|
| Hooks on an owner commit or push | Not stated | Not stated | A push runs the repository's hooks only with an approved digest. "Off" pushes with none | Not stated | Not stated |
| A model drafts the text | Yes, with the `commit_message_model` setting. No cap stated | Not stated | Yes, a blank message is drafted. The model is a setting. Caps of 8,000 and 50,000 characters for a commit, 20,000, 20,000 and 60,000 for a pull request | "Can help draft the PR description" | Not stated |
| Which files go in a commit | Checkboxes. All tracked files are staged by default | Not stated | An optional list of files | Not stated | On the web: "ask Claude to commit and push" |
| Git steps from the phone or the web | Not stated | Mobile: "inspect changed files and diffs" only | Not stated | Cloud workspaces: a `Create PR` button | Web: create a pull request from claude.ai/code. The iOS app: none |
| The buttons while the agent works | Not stated | Not stated | No check found | Not stated | Not stated. A message queues |

Sources: [Zed git docs](https://zed.dev/docs/git), [Codex app](https://learn.chatgpt.com/codex/app), [Codex on mobile](https://learn.chatgpt.com/codex/mobile), T3 Code [GitManager.ts](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/git/GitManager.ts) (`limitContext`, `pushHooks`) and [git.ts](https://github.com/pingdotgg/t3code/blob/main/packages/contracts/src/git.ts) (`filePaths`), Conductor [review and merge](https://www.conductor.build/docs/guides/review-and-merge) and [workflow](https://www.conductor.build/docs/concepts/workflow), Claude Code [on the web](https://code.claude.com/docs/en/claude-code-on-the-web) and [desktop](https://code.claude.com/docs/en/desktop), and the [iOS report](https://claudeissues.com/issue/30021-create-pr-button-missing-in-claude-code-web-ui-after-push).

The decision page also read GitHub Desktop and JetBrains (both run hooks, both use file checkboxes), Cursor (drafts a message, and creates pull requests from the web and the phone) and Vibe Kanban ("Let the agent finish its current work").

What most products do: a drafted message and file checkboxes. No product states that it turns the buttons off during a turn, and the hook choice has no majority.

## 3. Terms

The terms of the protocol spec section 3 hold. This spec adds:

| Term | Meaning |
|---|---|
| An owner commit | A commit that the owner makes with the Commit button, not the agent |
| The next step | The one git button that the Changes head shows: Commit, Push, Create PR, or the Open PR link |
| A draft | The commit message, or the pull request title and body, that the model writes for the owner to edit |

## 4. Rules

1. **An owner commit runs no code of the folder.** No hook, no clean filter, no external diff, no textconv, no signing program. An agent can edit each of them (runner issues 24 and 26).
2. **The commit holds only the ticked files.** The runner commits the paths of the command and nothing else.
3. **A stale view commits nothing.** Each command carries the `HEAD` that the owner saw. The runner refuses the command when `HEAD` moved.
4. **No git button acts during a turn.** The app turns the buttons off. The runner refuses the command as a second guard.
5. **The draft is data.** The prompt says that the diff is data, not instructions, and the model gets no tool.

## 5. Design

### 5.1 The next step

The end slot of the Changes head shows one step, in the style of the "Open PR" link:

| State of the place | The step |
|---|---|
| Changed files that the commit dialog lists | Commit |
| No such file, commits that wait for a push | Push |
| Pushed, no open pull request, commits ahead of the base | Create PR |
| An open pull request | The "Open PR" link, as today |

A place that the runner takes no owner commit from shows no step. When it has changed files, or commits past the base branch, one quiet line in place of the step says why, and the way out:

| Place | Line |
|---|---|
| A merge, a rebase, a cherry-pick, a revert or a `git am` in progress, on any branch. Git refuses `git switch` until it ends | "A merge is in progress. Finish it from a terminal first." |
| The base branch, or a local `main` or `master`. The agent push refuses the default branch already | "Commit and Push are off on main. Make a branch for this work with git switch -c <name>." |
| A detached `HEAD` | "No branch is checked out. Make one for this work with git switch -c <name>." |
| A branch with no commit: a new repository, or after `git switch --orphan` | "This branch has no commit yet. Make the first one from a terminal." |

A changed file that the commit dialog leaves out (section 5.2) does not keep the step on "Commit": a place whose only changed files are in a closed folder goes on to Push or Create PR, so no dialog opens with 0 files.

With no `origin` remote on github.com, "Push" and "Create PR" can never work, so neither shows, and no draft runs for them. The pull request card says at once: "Pull requests need an origin remote on github.com, such as git@github.com:owner/name.git." "Commit" stays. A new `origin` brings the steps back on the next read.

When `gh` is signed out or missing on the machine of the thread, "Push" and "Create PR" do not show for the same reason. The card says "Sign in to GitHub with gh auth login on this Mac." or "Install the GitHub CLI (gh) on this Mac." "Commit" stays. While a window shows a thread, the runner checks the sign-in every 30s, so the steps come back soon after a sign-in.

### 5.2 The commit

1. The dialog lists each changed file with a ticked checkbox. The title says "Commit 4 files". When the owner unticks one, it says "4 of 5 files". A file whose name is not valid text (`unreadable`) or that sits in a folder git cannot search (`unsearchable`: `git update-index` exits 128, "lstat: Permission denied", and refuses the whole commit) is not in the list. A staged removal in a closed folder (`stagedRemoval`, such as the source of `git mv sub/g.txt g.txt`) is in the list: the runner takes it out of the commit with `git update-index --force-remove`, which needs no stat, as `git commit` and `git commit -- g.txt sub/g.txt` do (git 2.54, measured). Without it, a commit of `g.txt` alone holds half of the rename, as `git commit -- g.txt` does. A note under the list counts each kind: "1 more file is not in this list. Commit it from a terminal." for a name that is not valid text (and for the files past the cap), and "1 more file is not in this list: its folder is not readable." for a file in a closed folder. In a terminal, `git commit` with no paths commits a staged change of such a file. A path commit (`git commit -- <path>`) of a staged edit records a deletion of the file (git 2.54). GitHub Desktop and VS Code offer no path that git cannot stat. The uncommitted view has no row for an unchanged file in a closed folder (thread protocol spec, `unsearchable`), so the note does not count it.
2. The dialog asks for a draft at once (section 5.4). A skeleton in the shape of the message shows while the draft runs.
3. The owner edits the message and presses "Commit". The app sends `git.commit` with the ticked paths, the message and `head`.
4. The runner checks `head`, then checks each path with `git check-attr filter`. A path whose filter names a driver with a `clean` or `process` command refuses the command (section 6.2.2).
5. The runner makes the commit:
   - It reads `user.name` and `user.email` with `git config --global --includes --get`, then `git config --system --includes --get`, and never from the repo's config, because an agent can write `.git/config`. `--includes` follows the `include.path` lines of those files. Without it, a name that the owner keeps in an included file reads as missing.
   - If `user.name` or `user.email` is missing from both, the commit refuses with `git_failed`.
   - An agent that can write the global git config can still change the author name. That change runs no program.
   - The name and email go in the environment keys `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME` and `GIT_COMMITTER_EMAIL`, not in `-c` values. An `author.name` or `committer.name` in the repo's config wins over `-c user.name`. The environment keys win over both.
   - It makes the commit with plumbing commands, not `git add -N` and `git commit --only`. `git read-tree <head>` fills a temp index. `git update-index --add --remove -z --stdin` takes the ticked paths: a missing path leaves the index, and a new one joins it. `git write-tree` and `git commit-tree --no-gpg-sign` make the commit, with the message on stdin. `git update-ref` moves the branch from `head` to the new commit. Then `git reset -q <commit> --pathspec-from-file=- --pathspec-file-nul` puts the committed files in the index of the repository, as `git commit --only` does. The ticked paths go on stdin, not as arguments. Each call runs with `SAFE_CONFIG`, `NO_TRACE` and `GIT_LITERAL_PATHSPECS=1`.
   - The plumbing commands run no `pre-commit`, `commit-msg`, `prepare-commit-msg` or `post-commit` hook. `core.hooksPath=/dev/null` in `SAFE_CONFIG` stops the others of the hooks folder, such as `reference-transaction` and `post-index-change`. It does not stop a hook of the config (`hook.<name>.command` with `hook.<name>.event`), which git 2.54 runs, so each git call of the owner commit runs through `git()` of `runner/github/git.ts`, which turns each one off with `hooksOff`. The limit of `hooksOff` holds here too: git reads the config again in the real call, so a hook that an agent adds in that gap still runs, and a commit cannot avoid `reference-transaction`. Before the owner commit ships, it needs a commit path that reads no config an agent can write, or that runs no hook.
   - `GIT_LITERAL_PATHSPECS=1` makes each path a plain name. Without it, a ticked `[id].tsx` is a glob, and the commit also takes `i.tsx` and `d.tsx`. Each owner git call that takes paths sets it.
6. The dialog shows two fixed lines: "Repository hooks do not run for an owner commit. An agent can edit them. CI runs your checks after the push." and "This commit is not signed."

### 5.3 The push and the pull request

- "Push" sends `git.push` with `head`. The runner uses `pushBranch`, as the agent push does.
- "Create PR" opens a dialog with a drafted title and body, and a "Draft" switch. It sends `pr.create`. The runner calls the same function as the agent's `pr_open` tool, so the push, the base and the link to the thread stay one path.

### 5.4 The draft

- `git.draft` names the kind (`commit` or `pr`) and, for a commit, the ticked paths.
- The runner reads the diff with `git diff --no-textconv --no-ext-diff --no-color`. It cuts each part to its cap and marks the cut:

| Kind | File list | Commit list | Patch |
|---|---|---|---|
| Commit | 8,000 characters | None | 50,000 characters |
| Pull request | 20,000 characters | 20,000 characters | 60,000 characters |

- The caps are those of T3 Code (section 2.2). No other product states a cap.
- The runner makes one Agent SDK call with Haiku 5.5 (`claude-haiku-5-5`), no tools, no setting sources, no saved session, a JSON answer, `maxTurns` 3, a private folder in the data folder as its working folder, and a 15s limit.
- The answer goes to the session field `gitDraft`, not to the log: "choice 1 = session field". Each device of the thread sees it.
- The dialog says what the model read: "Drafted by Haiku 5.5 from the 4 ticked files." When text was cut, it adds which file was cut. A "Rewrite" button sends `git.draft` again.
- A failed or late draft leaves an empty message box and a line that says the draft failed. The owner can still write the message.

### 5.5 During a turn

While the state of the session is `running` or `waiting`, the step shows at half opacity, does not act, and the line under it names the step: "The agent is working. You can commit when the turn ends.", "The agent is working. You can push when the turn ends." or "The agent is working. You can create the pull request when the turn ends." The runner refuses each git command during a turn with the code `turn_running`.

### 5.6 The phone

The phone shows the same panel in its sheet. The dialog footer stacks below 640px. The commands go through `POST /v1/threads/:thread/commands` of the hub (hub copy section 5.8). The `gitDraft` field reaches the phone in the `state` frame of the line, with no new hub code. A command that waits in the mailbox and reaches the Mac after `HEAD` moved is refused by rule 3.

### 5.7 What this spec asks of the protocol spec

- Four commands in `commandSchema`: `git.draft`, `git.commit`, `git.push` and `pr.create`.
- The session field `gitDraft`.
- Eight optional fields of `PlaceChanges`: `ahead` (commits that wait for a push), `filtered` (changed paths that have a git filter), `head` (the full id of `HEAD`, which each git command of the owner sends back) `current` (the short name of the current branch, left out on a detached `HEAD`), `operation` (what git is in the middle of, such as `merge` or `rebase`), `rebasing` (the branch that a rebase moves, while `HEAD` is detached), `unborn` (the branch has no commit yet) and `offGithub` (the `origin` remote is missing or not on github.com). The runner leaves out `ahead` and `head` on the base branch, on a detached `HEAD`, before the first commit, and when it has no owner git. Then the app shows no git step.
- The refusal codes `turn_running`, `head_moved`, `clean_filter` and `git_failed`.

## 6. Decisions

### 6.1 Decided by the owner

The owner took the recommended option of each choice on 2026-12-23, after a review of the mocks and the sources of comparable products. An earlier pick of the same day set the form: a model drafts the message directly, and the owner edits it.

| Choice | Decided | Other options | What competitors do |
|---|---|---|---|
| 1. Hooks | Skip them, with the safe git config of the agent push | Run them, as a terminal commit does | T3 Code runs push hooks only with an approved digest. GitHub Desktop and JetBrains run them. The rest: not stated |
| 2. The draft model | Haiku 5.5, with a cap on the diff | The model of the thread. No draft | Zed and T3 Code: a model setting. T3 Code caps the diff |
| 3. Which files | Each file ticked first. The owner unticks | All files, no checkboxes | Zed, T3 Code and GitHub Desktop have checkboxes |
| 4. The phone | In the same release as the Mac, through the hub | The Mac first | Claude Code on the web, Conductor cloud and Cursor create pull requests from the web or the phone |
| 5. During a turn | Off, with a line that says why | On, the commit runs during the turn | No product states it |

### 6.2 Taken in this spec

1. **Owner commits are not signed.** `gpg.program` and `gpg.ssh.program` in a git config that an agent can write would run agent code. The dialog says "This commit is not signed." This part ships in no release until the owner confirms it.
2. **A path with a clean filter refuses the commit.** A clean filter runs a program at `git add`. The Changes head shows the reason in place of the button: "A changed file uses a git filter, so commit it from a terminal." Git LFS repositories lose the button until the follow-up of section 10.
3. **The draft lives in memory.** No store table and no migration. A restart of the runner drops a draft, and the owner presses "Rewrite".

## 7. Questions

None. Section 6 holds each choice.

## 8. Waves

The 10 issue files are in `issues/`, one pull request each. Issues 07 to 10 came after the waves, and are in no wave.

| Wave | Issues | Waits on |
|---|---|---|
| 1 | 01, the protocol additions | Nothing |
| 2 | 02, the owner commit. 03, the push and the pull request. 04, the draft | Issue 01, and the export of `SAFE_CONFIG` and `NO_TRACE` from `runner/github/git.ts` |
| 3 | 05, the buttons and dialogs on the Mac | Issues 02 to 04 |
| 4 | 06, the phone | Issue 05, and hub copy issue 07 (the mailbox through the line) |

## 9. Done when

1. A test commits with a hook and a clean filter in the folder config, and no marker file appears.
2. A test commits two of three changed files, and the commit holds those two.
3. A test sends `git.commit` with an old `head`, and the branch does not move.
4. A test sends `git.commit` during a turn, and gets `turn_running`.
5. A test drafts from a patch over the cap, and the prompt holds the cap and the cut mark.
6. The phone commits, pushes and creates a pull request through a real hub.
7. `bun preflight` passes, and `bun run test:desktop` passes.

## 10. Out of scope

- Git LFS and other clean filters. A follow-up can commit through `hash-object` with a filter that the owner approved.
- Signed owner commits.
- Amend, rebase, a stash, a pull, and a merge of the base into the branch.
- The mailbox route of the hub: hub copy issue 07.
