# The session frame names the commands that a device took back

Status: open. Found in the review of PR 945. Not built.

Spec: [the hub copy and the mailbox](../spec.md), section 5.8 ("How the owner sees a waiting command"). Thread screens spec 5.10, the delivery line.

## What happens

When a command leaves the mailbox, the `session` frame only drops its row. The device that sent it must guess why: the Mac took it, or another device took it back. PR 945 guesses from two facts (`deliveryOf`, `chat/client/delivery.ts`):

- The command was last listed as waiting, and the frame that drops it shows the line of the Mac closed (`owner.open: false`). The hub sends nothing on a closed line, so a take back removed it.
- The frame names no copy entry that the log of the device lacks (`copy` mark). On a resume the hub sends the state before the entries, so the `user.message` can still be on its way.

The guess fails in four cases:

1. **A take back seen with the line open.** The line is open but held for backpressure (`isOpen` is true while the line is held, `platform/hub/line.ts`), or the device resumes after the Mac woke. The device shows "Sent to the Mac" for good, with no Retry or Remove, until a reload.
2. **A receipt before the copy.** The Mac takes the command, and its receipt deletes the row before the copy of the `user.message` reaches the hub. If the line closes right after, the device shows "Taken back on another device" with Retry. A Retry press sends the message twice. Not measured.
3. **A refused take back, in a tab that stays on the thread.** The hub marks the command sent, and Take back gets `mailbox_sent`. The `sent` frame folds away, the line drops, and another device takes the command back. The tab listed it as waiting the whole time, so it never counts it as waiting again (`before.get(id)` wins over the stored `handed` mark, `chat/client/delivery.ts`). It shows "Sent to the Mac" for good, with no Retry or Remove. Measured in the re-review of PR 945: "Sent to the Mac" 345..1034ms, 0 frames "taken back". A reload or a new tab before the take back shows it right. A reload after the take back loses the message, as in case 4.
4. **A tab that comes back after both the drop and the take back.** The tab left the thread, the line dropped, and another device took the command back. When the tab comes back, the message is gone from the page: no "Taken back", no text, no Retry. The stored command stays (`handed`). Measured in the re-review of PR 945: 0 frames "taken back", 0 frames "Sent".

## What to do

1. When `takeBack` of the mailbox (`platform/hub/mailbox.ts`) deletes a row, keep its command id for a short time, per thread: a tombstone.
2. Add the ids to the `session` frame of the hub, for example `takenBack: string[]`, beside `mailbox`.
3. In `deliveryOf`, show "Taken back on another device" only for a command in `takenBack`. Drop the `owner.open` and copy-mark rules: a command that leaves with no tombstone was sent.
4. Keep the draft text with the sent command, so a tab that comes back to the thread can show the message and Retry it. Add the field to the `SentCommand` type (`chat/client/delivery.ts`) and to the `isSent` guard of the local storage store (`web/src/components/thread/sent-commands.ts`). Today the text lives only in the `Outgoing` list, which is component state, so it leaves with the thread screen. Drop the stored text when the message lands (its `user.message` shows in the thread), or when the owner removes it or takes it back (`forgetSent`), so local storage keeps no text for good.

## Acceptance check

- A take back with the line open (held for backpressure) shows "Taken back on another device" on the device that sent the message, with Retry and Remove.
- A message that the Mac took never shows "Taken back on another device", in any frame order, with the line open or closed.
- A refused take back (`mailbox_sent`) that another device then takes back shows "Taken back on another device", in a tab that stays on the thread the whole time.
- A tab that comes back to the thread after the drop and the take back shows the message as taken back, with Retry and Remove.
- `bun preflight` passes.

## Tests

- One bug test in `chat/client/delivery.test.ts`: "a message taken back while the line is held shows as taken back".
- One hub test: "the session frame names a command that a device took back".

## Dependencies

PR 945 (the delivery line and the mailbox rows on screen).

<!--
Sources of each fact:
- deliveryOf and its rules: read, chat/client/delivery.ts on the PR 945 branch.
- isOpen is true while the line is held: read, platform/hub/line.ts:777-780 on the PR 945 branch, in the review of PR 945.
- The hub sends the state before the entries on a resume: read, threadFrames in platform/http/routes/threads.ts.
- takeBack deletes the row through moveMailboxRows: read, platform/hub/mailbox.ts:240.
-->
