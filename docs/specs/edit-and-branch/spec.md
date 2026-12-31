# Proposal: edit a sent message, or branch a thread from an earlier point

Status: the owner decided the branch on 2026-12-30: a new thread in the same folder, with no restore of files (section 5). Not built. Editing a sent message in place is not decided. It is the last of three builds of that day, after the [review screen](../review-screen/spec.md) and [diagrams and images in replies](../reply-media/spec.md).

The coordinator of that build refines this file after it reads the code named in section 5. It builds a part only if that part proves additive and easy to revert, and only after the two builds before it. Else this file is the plan for the owner's return.

## 1. Objective

The owner sees that a message took the agent the wrong way. Today the only way on is a new message. The owner wants to go back: to say it again in other words, or to try a second way and keep the first.

## 2. What other products do

Read on 2026-12-30. "Quoted" is text of the page.

| Product | Edit a sent message | History | Files | A branch |
|---|---|---|---|---|
| Claude Code | No edit in place. Rewind to a message, and "the original prompt from the selected message is restored into the input field so you can re-send or edit it" (quoted) | Rewind replaces the context from that point | The menu: "Restore code and conversation", "Restore conversation", "Restore code" (quoted). "A file that only Bash commands changed isn't tracked" (quoted) | `/branch`, or `--fork-session`: "branch off and try a different approach while preserving the original session intact" (quoted). Its VS Code extension has "Fork session from here" and "Fork session and rewind code" |
| Claude Agent SDK | - | `forkSession`: "creates a new session that starts with a copy of the original's history. The original stays unchanged." (quoted) | "Forking branches the conversation history, not the filesystem." (quoted). `enableFileCheckpointing` and `rewindFiles()` restore files to a user message, and `rewindFiles` "does not rewind the conversation itself" (quoted) | `forkSession` |
| Zed | "Any message that you send to the model is editable." (quoted) | Not stated | Not stated | "New From Summary" starts a thread from a summary |
| Cursor | Not read: its docs redirected. A search summary says "Restore Checkpoint" on an earlier request, and that manual edits are not tracked | - | - | - |
| Codex | Not found on the page read. `codex resume` returns to a saved chat | - | - | - |

Sources: [Claude Code checkpointing](https://code.claude.com/docs/en/checkpointing), [Agent SDK sessions](https://code.claude.com/docs/en/agent-sdk/sessions), [Agent SDK file checkpointing](https://code.claude.com/docs/en/agent-sdk/file-checkpointing), [Zed agent panel](https://zed.dev/docs/ai/agent-panel).

What the table shows: the two products with a full source (Claude Code and Zed) both let the owner say a message again. Only Claude Code documents what happens to the history and the files, and it keeps the two apart: the conversation and the code go back by separate choices. Two products are too few for a majority.

## 3. Facts of this app

| Fact | Where |
|---|---|
| The log of a thread never changes. An app changes a thread only with a command, and an entry stays for good | [Thread protocol spec](../thread-protocol/spec.md), and `chat/protocol/commands.ts` |
| The installed Claude Agent SDK (0.3.332) has `forkSession`, `resumeSessionAt` and `enableFileCheckpointing` in its types | `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts`, read on 2026-12-30 |
| The Claude driver resumes a session by its id | `runner/drivers/claude/driver.ts`, `queryOptions` |
| A thread can have a parent: the summaries carry `parent` for child threads | [Thread screens spec](../thread-screens/spec.md), section 5.14 |
| `turn.retry` starts the last message of the owner again | Thread screens spec, section 5.9 |

Not checked: whether the Codex driver and the generic ACP driver can start a session from an earlier point. Section 5 lists it.

## 4. The options

| Option | What the owner sees | What it changes | To undo it |
|---|---|---|---|
| (a) **Branch into a new thread.** "Branch from here" on a message of the owner | A new thread opens. It holds the conversation up to that message, and the message is in the composer, ready to edit. The first thread stays as it is | One new command (`thread.branch`, with the thread and the entry). The new thread has a `branchOf` field. The driver starts with a fork of the session at that message. No old entry changes | Remove the command and the menu item. The threads it made are plain threads |
| (b) **Rewind in place.** "Edit" on a message of the owner | The turns after the message fold away as "3 turns before your edit", and the edited message runs | A new event that hides entries without removing them. Each reader must know it: the thread view, the outline, the search, the saved copy of the phone, the owner label. The driver resumes at that message | Hard. Each log that holds the event needs it read for good |
| (c) **Either, with the files restored too** | As Claude Code's "Restore code and conversation" | File checkpoints for each turn, in the runner. Bash changes are not tracked, so the restore is partial. For (a), the branch needs a folder of its own, or it shares the folder with the first thread | Hard. Stored snapshots, and a restore that can remove the owner's own edits |

## 5. The planner's pick

**(a), with no restore of files, as the first step.**

- It is additive: one command, one optional field, and no change to a log that exists (protocol rule 7).
- It matches the rule of this app that a log never changes.
- The SDK says that a fork branches the history and not the files, so the branch starts with the files as they are now. The new thread must say so in one line.

**Decided by the owner on 2026-12-30:** the branch opens as a new thread in the same folder, and no file goes back. The question to the owner did not name the stop of the first thread, so that part of choice 1 stays the pick of the planner.

**The choices that are costly to undo:**

1. **Where a branch runs.** In the folder of the first thread (two threads then write the same files), or in a new worktree from the commit of that point (the runner must know that commit, and uncommitted work of that time is gone). The planner's pick: the same folder, with the first thread stopped first, because no stored snapshot exists.
2. **Whether "edit" ever rewinds in place** (option b). It adds an event that each reader keeps for good. The planner's pick: no, until option (a) has been used for a time.
3. **Whether files go back** (option c). The planner's pick: not in this app until the runner keeps a snapshot for each turn, which the "last turn" view of the review also needs.

**Before any build**, the coordinator checks, and writes the answers here:

1. Does `resumeSessionAt` with `forkSession` give a session that ends at the chosen message? Prove it with the scripted agent, not from the types.
2. What do the Codex driver and the ACP driver offer? A provider that cannot fork shows no "Branch from here".
3. Which commands, events and store rows does `thread.branch` touch? If the answer holds more than one new command, one optional field and one driver call, the build waits for the owner.

## 6. The screen, if option (a) is built

- A menu on a message of the owner: "Branch from here". It shows on hover and on focus, and in the long-press menu on the phone.
- The new thread opens at once, with the message in its composer and the line "Branched from <title>. The files are as they are now, not as they were then."
- The first thread gets one system line: "Branched to <title>", with a link.
- The sidebar shows the branch as a thread of its own, with a link to its first thread. It has no `parent`, so a settle or a snooze of the first thread does not reach it.
- The build uses the `emil-design-eng` skill. A menu opens from its trigger. Nothing else animates.

## 7. Out of scope

- A switch between versions of one message inside one thread.
- A restore of files.
- A merge of two branches of a thread.
