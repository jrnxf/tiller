# The phone home list

Status: built in PR 491.

The phone needs sign-in and the hub copy to list real Mac threads.

Wave 4. Spec: [the screens of a thread](../spec.md), section 5.12. This issue is input to the later spec of the phone app (decision 0014, item 1).

Until the hub copy exists, the phone gets no thread of the protocol (decision 0014). So the build tests this issue on the fake source.

## What

1. The push stack of the phone layout: a header with a back button on each screen above the home list. No tab bar. Each screen has its own URL, so the back of the browser and the back button agree.
2. The home list: the header row "Threads" with search and more, then "Needs you", "Working" and "Recent", in this order.
3. The groups read the joined list of issue 04 of the desktop shell (`GET /v1/threads` and `GET /v1/threads/events`), and `ownerOf` of issue 04 of this spec, with the fallback for a row with no stream. "Needs you" holds the threads of the needs-you set of the shared core (desktop shell issue 04), not `ownerOf` alone. That set follows the "needs you" rule of section 5.8, so a snoozed thread leaves it until its snooze ends. The list does not read the "needs you" mark of a summary. Each thread is in one group only, checked in the order of the groups. "Working" holds the other threads in the state `running` or `waiting`, so a snoozed thread with an approval shows in "Working". "Recent" holds the rest that are not archived, newest last entry first.
4. A card of "Needs you": the kind ("Approval", "Question", "Check failed", "Failed", "Cut", "Limit" or "Waits"), the agent (not shown until its gap closes) and the repository label of issue 01, the age, the title or the question, and the actions in place. The open card comes from the tail streams of the shared core of the desktop shell: `tail=0`, at most 5 thread streams for each source with the stream of the open thread counted, for the threads in the state `waiting` (desktop shell spec section 5.10, its issue 07). The home list passes the ids of the cards in view to the shared core, as the rows of the desktop shell do, so a card opens its stream when it scrolls into view. Do not open a second stream for it. The answer is the same command as in issue 03.
5. A row: the place, the repository label of issue 01, the agent (not shown until its gap closes), the state, the title, and the line of the owner label and the pull requests. A summary with no title shows "New thread". The runner gives a thread with no title in its log the first line of its first message, so only a thread with no words in that message has none (spec section 5.2).
6. The bottom bar: "Workspace" with a live mark, and a compose button. The count of agents that run does not show until the gap of the agent closes (section 5.14). Workspace opens the Workspace screens of the shell spec. Compose opens the new thread screen of issue 10. The two issues do not depend on each other, so the one that lands second wires the button. Until then, the compose button shows disabled, with no route.
7. The usage line at the top of the list from 80% of any window, and the line names that window (question 7.1, settled on 2026-12-20). It reads the same source as the quota bar of the desktop shell: `GET /api/usage` of the host. With no hub, it does not show. The quota of the Mac account is a gap (section 5.14). Until it closes, the line shows the host week only.

## Why

The phone is where the owner answers a card away from the Mac. Round 12 settled the order and the push stack.

## Acceptance check

- At 390px wide, a thread with an open approval shows in "Needs you", above the threads that run.
- "Approve" on the card sends `approval.answer`, and the card leaves the group after `approval.update`.
- The back button and the back of the browser both go to the home list.
- With 6 threads in the state `waiting` in the fake source, the sixth card answers in place after a scroll brings it into view.
- `bun preflight` passes.

## Tests

1. "an approval answered from the phone list stays in Needs you" (a browser test at 390px. Score it in the pull request)
2. "a failed run with no pull request has no card in Needs you" (a unit test of the groups)
3. "an archived thread shows in Recent" (a unit test of the groups)
4. "a snoozed thread with an approval stays in Needs you" (a unit test of the groups: the thread shows in "Working" only)
5. "a thread with an open approval shows in two groups" (a unit test of the groups: a thread in the state `waiting` that is not snoozed shows in "Needs you" only)

## Dependencies

Issues 03 and 04. Issue 05, for the list paths of the fake source. Issue 04 of the desktop shell, for the joined list. Issue 07 of the desktop shell, for the tail streams. That issue is in the sixth wave of the desktop shell, so this issue starts after it.
