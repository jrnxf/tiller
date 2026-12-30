# SDK recordings

Each `.jsonl` file is a message stream of the Claude Agent SDK, one message per line. The fake query of the Claude driver (`runner/drivers/claude/fake-query.ts`) plays them, so tests need no model. A recording of several streams has the parts `.start`, `.resume` and `.resume-2`.

| Recording           | What it calls                                                       |
| ------------------- | ------------------------------------------------------------------- |
| `text`              | No tool. A text turn with deltas.                                   |
| `thinking`          | No tool. A thinking block.                                          |
| `tool-call`         | `demo.read_note`                                                    |
| `defer-allow`       | `demo.save_note`, deferred, then allowed                            |
| `defer-deny`        | `demo.save_note`, deferred, then denied                             |
| `ask-two`           | `demo.save_note`, `demo.send_mail`, each deferred                   |
| `ask-three`         | `demo.save_note`, `demo.send_mail`, `demo.add_event`, each deferred |
| `error-max-turns`   | `demo.read_note`, then the turn limit                               |
| `mirror-error`      | No tool. A session store that drops each append.                    |
| `structured-output` | The result of a run as structured output                            |
| `thread-list`       | `thread.list` of the runner tool server, over HTTP with a token     |
| `child-threads`     | `thread.start` 2 times, then `thread.wait` for both children        |
| `thread-reference`  | `thread.read` of the thread that a reference block names            |
| `pr-merge`          | `pr.open`, then `pr.merge` with green and one owner approval in bypass mode |
| `pr-tools`          | `pr.open` of a draft, `pr.read`, then `pr.update` with ready        |
| `echo-read`         | `demo.read_note` one time. The script has no scenario.              |
| `notes-plan`        | `demo.read_note` 7 times. The script has no scenario.               |
| `live-run`          | Bash 2 times, the first fails at once. Spend lines of the proxy.    |
| `steer-late`        | No tool. A steer sent at the answer, then the turn of the steer.    |
| `steer-tool`        | `demo.read_note`, with a steer sent at the tool call.               |
| `notice-prompt`     | Bash in the background, then a prompt sent at its notice turn.      |
| `attachments`       | Read of a PDF copy. One message with a PNG block and a PDF path line. |
| `live-query`        | A server in the background, fetched in a second turn, then stopped. |
| `task-turn`         | Bash in the background, then the turn that Claude Code starts at its end. |

`live-run` comes from no scenario. It joins the message shapes of `notes-plan`, `thinking` and `sandbox-builtins`, and adds `model.spend` lines, which the service of the agents in code wrote.

`steer-late`, `steer-tool`, `notice-prompt`, `attachments`, `live-query` and `task-turn` are streams of one query in streaming input mode, as the runner's Claude driver runs a turn. Claude Code reads back each user message (`--replay-user-messages`), so they hold the read-backs, with the uuid that the script gave each message.

`attachments` has no stream events: a delta of the Read input holds a part of the path, which the scrubber cannot find. Its data folder is under `Application Support`, so the path of the copy holds a space.

## Record again

`pr-merge` was recorded on a separate runner in a private scratch repository with no pull request checks, under the earlier GitHub auto-merge path: GitHub merged on approval. The runner now refuses merge when green on a pull request with no checks, so no test plays the result of that call. The recording holds the tool calls and results. The runner tests cover the approval, the wait for checks, the restart and a push after the approval.

The other names are scenarios of `scripts/record-sdk.ts`. The script runs real queries under the stored Claude login of the machine. With no name it records every scenario.

```sh
bun run scripts/record-sdk.ts tool-call defer-allow
```

The script scrubs each stream and refuses to write a file with a leak. `thread-list` starts the tool server of `runner/mcp/` on a free port with a stand-in runner. `child-threads` starts it with a real runner core in a temp folder: the query stands in for the turn of a parent thread, and each child runs on the fake driver. `thread-reference` starts the same core with two threads on the fake driver: its prompt is the text that the queue gave the driver of the parent, with the reference block. The scrubber writes its port as 9 and its thread token as `fixture-thread-token`. Read the new files before you commit them. A new recording also holds a new 7-day reset time, which some tests compare with their own clock.

`pr-tools` writes to GitHub, so it runs only by its name. It needs a private scratch repository whose default branch is `main`, named as `owner/name`. The script clones it with `gh`, makes a branch with one commit, and starts the runner core with the real GitHub client: `gh` and git run with the sign-in and the git credentials of the machine. At the end it closes the pull request and deletes the branch. The recording names the repository `acme/widgets`. The run of 2026-12-21 cost about 0.0013 USD:

```sh
RECORD_PR_REPOSITORY=<owner/name> bun run scripts/record-sdk.ts pr-tools
```

## The sandbox recording

`sandbox-builtins` is the stream of a run whose `claude` ran in a Podman sandbox with its built-in tools. It calls Glob, Grep, Read, Edit, Write, Skill, Agent (a subagent with Glob and Bash), a slow Bash command and `bun test`. The script that recorded it left with the agents in code, so no script records it again.
