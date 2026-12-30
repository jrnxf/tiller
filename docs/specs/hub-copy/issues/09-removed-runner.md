# A removed runner

Status: built in PR 967.

Known gaps:

- A removal from the host command line runs in another process, so the copy streams of the hub hear of it only at their next write. A removal from the app wakes them at once.
- A receipt and a removal run in line on the credential of the line: a receipt locks the credential, and a removal deletes it in the transaction of its refusals. So no receipt moves a command after a removal from the app or from the host command line. A receipt that the Mac sends after the removal commits still loses: the command then shows "removed" though the Mac ran it. The host command line runs in another process, so it closes the line through the removal note after it commits, and the app closes it as the last step before its commit.
- A removal from the host command line cannot answer a POST that waits for a receipt in the service: that POST answers `waiting` after its wait of 5s, and the next frame shows the refusal. A removal from the app answers it at once.
- The composer of a thread of a removed runner stays on. A send gets 409 with "The Mac was removed from the hub.", and the line offers Retry and Remove.
- The tests have other names than the list below, named for the behavior they prove: "a removal refuses the waiting commands of the runner and keeps its copy readable" covers test 1, and "a delete of the copy answers 409 while the runner is paired, and deletes only the copy of a removed runner" covers test 2.

Wave 4. Spec: [the hub copy and the mailbox](../spec.md), section 5.9, rule 6, decision 6.2 item 8, and "done when" item 7. Sign-in: [sign-in and pairing](../../sign-in/spec.md), section 5.10 (a removal).

## What

1. The removal of a runner (sign-in issue 07) sets `removed_at` on its row in `hub_runners`.
2. Each `waiting` and `sent` command of the runner moves to `refused` with the code `runner_removed`. The thread shows "The Mac was removed from the hub" in place of the delivery line.
3. A new command to a thread of the runner gets 409 with `runner_removed`.
4. The copy stays readable, with a mark "Removed" on its rows.
5. The Machines card of the runner has "Delete its threads from the hub", which calls `DELETE /v1/runners/:id/copy`. The confirm says how many threads it deletes.
6. A new line of the same runner, after a new pairing, clears `removed_at`, and the copy goes on from its `seq`. Today `openRunner` of `platform/db/hub-line.ts` keeps `removed_at`: this issue changes it.

## Why

No data is lost by a removal alone (decision 6.2 item 8). A waiting command of a removed runner would never reach a Mac, so the owner must see that it was refused.

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**A removed runner writes nothing more.** Its copy stays readable until the owner deletes it."

Checks:

- A removal of a runner refuses its waiting commands and keeps its copy readable. ("Done when" item 7.)
- A removed runner can open no line (sign-in issue 12).
- `DELETE /v1/runners/:id/copy` deletes only the copy of a removed runner. On a runner that is not removed it answers 409.
- `bun preflight` passes.

## Tests

1. "a waiting command of a removed runner stays waiting"
2. "a delete of the copy deletes the threads of a runner that is still paired"

## Files

Changed: `platform/db/copy.ts`, `platform/db/mailbox.ts`, `platform/http/routes/access.ts` (the removal of sign-in issue 07 calls the copy store), the copy routes, `web/src/routes/machines.tsx` ("Delete its threads from the hub"), `chat/client/delivery.ts` and `web/src/components/thread/thread-composer.tsx` ("The Mac was removed from the hub" in place of the delivery line), `web/src/components/thin-sidebar.tsx` and `web/src/components/phone-home.tsx` (the mark "Removed" on each row of the list).

## Dependencies

Issues 05 and 07. Sign-in issues 07 (the removal) and 12 (a removed runner opens no line).
