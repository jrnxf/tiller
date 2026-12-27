# 02: Start a thread from the phone and the browser

Status: built in PR 0000. Changed from the plan: see "What changed from the plan".
Task 4 of [the spec](../spec.md), section 5. It solves the start of a thread in coupling 1 of section 3.

## Goal

The owner starts and opens a thread of a Mac on the phone, or in a browser on the hub. No path to a thread needs the form of the agents in code.

## What was built

1. **What a Mac can take.** The hub asks the runner for its providers and its folders with their trust marks (`new.ask`, [thread protocol](../../thread-protocol/spec.md) 5.28). It stores none of it.
2. **The page.** `/` and `/threads/new` show the new thread page of the Mac app. With more than one Mac, the owner picks one, as in the form of an automation.
3. **A folder that is not trusted** shows "Trust it on the Mac first", and send is off.
4. **A Mac that is off.** The page says so, and the message waits in the mailbox. The hub serves the thread from the waiting command, so a reload keeps it. A message that the owner takes back returns to the page, with its Mac and its folder.
5. **The form of the agents in code** opens only for an agent that the URL names (`/?agent=<id>`), as from its page. Issue 11 removes it.

## Choices

- A frame, not a column in `hub_runners`. A stored answer goes stale, and it needs a migration.
- A runner that is off or older gives no facts. The page then offers the folders and the providers of its threads. The runner checks the folder again.
- The page on the hub opens no dialog for trust, a setup script or git settings. Only the Mac gives those approvals.

## What changed from the plan

1. The hub serves a thread before its copy is there. The plan named only the source and the page, but a reload lost the waiting message without it.
2. The answer to an accepted `thread.create` waits for the copy, 5s at most. Without it, the page opened a thread that the hub did not know yet.

## What stays open

1. A thread that waits for its Mac is not in the thread list until the Mac makes it.
2. A message that comes back has its text and no files, as in a thread.
3. The page sees a Mac come back in 15s at most.
4. An id that no source holds shows "No thread has this id." The route still asks for a run with that id first, because a host thread opens in the run page until issue 12. With no run routes, the page is the same.

## Tests

- `tests/hub-line.test.ts`: a new thread from the phone never reached the Mac, now or when the Mac was back.
- `tests/hub-line.test.ts`: the phone offered a folder that the Mac does not trust, or waited on an older runner.
- `chat/client/delivery.test.ts`: the first message of a waiting thread was gone after a reload.

No browser test is new. The two tests of the hub guard the path, and `e2e/page-reads.spec.ts` loads the page cold.
