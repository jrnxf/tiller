# Waiting commands on screen

Status: built in PR 945, with the name of the Mac and the sender's device added after it. The delivery line says "Waiting for Studio Mac · 3h", with the name from `owner.name` of the hub, and "the Mac" when the hub gives none. On the device that sent a message, the device goes into its delivery line ("From your phone · Taken by Studio Mac 14:21"), in place of the "From" line over the message. A device row with no name shows "From your phone". The list row shows the count ("1 waiting", item 3), not the age with "Take back" of the acceptance rule: the age and "Take back" are in the thread. "1 waiting" stays in the full sidebar, where the state fades, because no part holds the count. A message that another device takes back shows "Taken back on another device" on the device that sent it, with Retry and Remove. The device judges it so only when the frame that drops the message shows the line of the Mac closed (`owner.open`), because on an open line the hub can have sent it, and only once the log holds the entries up to the copy mark of that frame, because on a resume the state comes before the entries. A message that the line drop put back to waiting counts as waiting again in each tab, also in a tab that opens or comes back to the thread after the drop (the stored `handed` mark). A take back seen only with the line open stays "Sent to the Mac" until a reload: [issue 22](22-taken-back-tombstone.md) closes that gap with a tombstone of the hub. The page keeps the text until a reload or a move to another thread. "1 waiting" is muted, because the attention color means "needs you". The fixture of the sleeping Mac in the fake source holds a phone message and a waiting command, so a dev build shows each part.

Wave 4. Spec: [the hub copy and the mailbox](../spec.md), sections 5.8 ("How the owner sees a waiting command") and 5.12, rule 5, and the owner's pick 6.1.4.

## What

1. In the thread, on the device that sent it: the delivery line of the thread screens spec section 5.10, with "Take back" and the age: "Waiting for Studio Mac · 3h".
2. In the thread, on each other device: the `mailbox` field of the state lists each waiting command. The screen shows the message as pending, with "From your phone" and "Take back".
3. In the list: a row with `mailboxWaiting` above 0 shows "1 waiting" next to its state.
4. A `user.message` with a `from` of kind device shows as the owner's message, with "From your phone" (or the name of that device). It never shows as a notice.
5. "Take back" calls `DELETE /v1/threads/:thread/mailbox/:command`.

## Why

The owner sees each waiting command, so a message that waits 3d does not start work with no warning (the owner's pick 6.1.3). Each device shows "From your phone", the Mac too (the owner's pick 6.1.4).

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**The owner sees each waiting command.** A command that waits shows its age in the thread and in the list, with "Take back"."

Checks:

- A waiting command shows on the device that sent it and on each other device, with its age.
- Each time in the UI has no space between the number and the unit ("3h").
- A message of a device shows in the owner's bubble, not as a notice.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. "a message from the phone shows as a notice on the Mac"

## Files

Changed: `web/src/components/thread/thread-turn.tsx` (the owner's bubble), `web/src/components/thread/thread-composer.tsx` (the delivery line), the list rows in `web/src/components/thin-sidebar.tsx` and `web/src/components/phone-home.tsx`, `chat/client/delivery.ts` (the delivery line), `chat/client/thread-turns.ts`.

The thread screens build and the thread tools build change these files too. Merge the base before review.

## Dependencies

Issue 07. Issue 06 (the hub source).
