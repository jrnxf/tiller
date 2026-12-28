# Push for runner threads

Status: built. [Issue 23](23-push-when-a-thread-ends.md) adds the "Done" push and its switch. Three texts of needs-you wait on a later issue (see "Not in this issue").

Wave 5. Spec: [the hub copy and the mailbox](../spec.md), section 5.11, decision 6.2 item 7, and "done when" item 6.

## What

1. `platform/notify/thread-push.ts` checks each write of the copy, and pushes with the Web Push of today:

   | What changed | Push text | Setting |
   |---|---|---|
   | `needsYou` is true with an open approval | Title, then "Wants to run <tool name>", or "Wants approval" when the name does not have the shape of a tool name | "Push to the phone" |
   | `needsYou` is true with an open question | Title, then "Asks a question" | "Push to the phone" |
   | The state became `failed` when no open card is newer than the last result: a failed turn, or a host stop (a failed restart check writes one `restart.failed` entry). A provider that is gone sends no push: the summary carries its `reason` | Title, then "Failed" | "Push to the phone" |
   | A turn ended with `result` and no card waits | Title, then "Done" | "Push when a thread ends": off by default (issue 23) |
   | A waiting command was refused | Title, then "Your message was refused" | "Push to the phone" |

   The approval push names the tool only, as the push of host runs does. The input of the tool stays out: it can hold a secret, and a push shows on the lock screen.

   The push title is the thread title, as spec 5.11 says. With no set title, that is the first line of the first message (`chat/protocol/title.ts`), or "New thread" when no message has words. The phone's own setting "Show previews: when unlocked" hides it on the lock screen.

2. One push for each fact: the key is the thread id and `entry:<log id>:<seq>` of the entry that made it (a `restart.failed` entry that is the newest entry that is not a `thread.update` counts, with the age rule of a stop), `stop:<log id>:<seq>:<stateSince>` for a failed state that no entry made (a host stop), with the `seq` of the newest entry that is not a `thread.update` (a rename or a model change after the stop is no new fact), the `stateSince` part when the source sends it, and its age from `stateSince` when the source sends it (a stop pushes only when the thread had an entry in the last 24h), or `command:<id>` for a refused command. The hub claims the key in `thread_push_claims` before it sends, so a batch that comes again, or a restart of the hub, sends no second push. A claim goes after 48h.
3. No push while an app streams that thread on the hub. The hub still claims the fact, so the push does not go when the stream closes.
4. The URL opens the thread: `/threads/:thread`. The web app shows a hub thread there only after hub copy issue 15.
5. The push of host runs stays as it is (`platform/notify/notifier.ts`).
6. No push while the copy is behind its summary, and none for an entry older than 24h on the clock of the hub: the TTL of a push. So a Mac with a long history that joins the hub sends no push for its old cards.
7. A refused command pushes only when its POST already answered `waiting`. A POST that waits gets the refusal in its answer.

## Why

The phone tells the owner when a Mac thread needs them, while the Mac app is shut or the Mac is away (spec section 5.11). The owner is looking at a thread that an app streams, so a push then is noise (decision 6.2 item 7).

## Acceptance check

- A push goes out when a copied thread needs the owner, and none while an app streams it. ("Done when" item 6.)
- A replay of the same batch after a drop sends no second push.
- A removed device gets no push: its push rows are gone (sign-in issue 07).
- `bun preflight` passes.

## Tests

1. "a replayed batch pushes the same fact twice"
2. "a thread that an app streams still pushes"
3. "a log that copies for the first time pushes each old approval"
4. "the push texts of a runner thread": one table test. The payload is a contract.

## Files

New: `platform/notify/thread-push.ts`, `platform/db/migrations/0087_thread_push_claims.sql`. Changed: `platform/db/push.ts` (the claim), `platform/db/copy-reads.ts` (the newest card and result entries), `platform/hub/bus.ts` (a listener with the thread of each write), `platform/hub/line.ts` (`isWatched`), `platform/hub/mailbox.ts` (a listener for a late refusal), `platform/main.ts`. `platform/db/copy.ts` does not change: the line wakes the bus after each copy write.

## Dependencies

Issues 02, 03 and 05 (the open streams). Sign-in issue 07 (push rows per device).

## Not in this issue

- The "Done" push and its switch: [issue 23](23-push-when-a-thread-ends.md).
- "A cut turn waits", "A limit stopped the turn" and "A check failed" (spec 5.11, row 3). They wait on thread-protocol issue 11: the runner sets `needsYou` only for `waiting` and `failed` (`runner/core/core.ts`).
- The tap opens `/threads/:thread`. The web app shows a hub thread there after hub copy issue 15.
