# The composer

Status: built in PR 464.

The runner still refuses attachments. The effort picker and model lists from drivers are pending.

Wave 2. Spec: [the screens of a thread](../spec.md), sections 5.6 and 5.14.

## What

1. The composer of the thread view: the field, the plus button, the mode pick, the model pick and the send button, in one row under the field. Reuse `web/src/components/chat/composer.tsx` and `composer-queue.tsx`. Do not fork them.
2. Send: `message.send` with a draft id that the app makes. The message shows as pending until the stream returns it, as a `user.message` with its draft id or in `queued`.
3. While a turn runs, the composer follows `can.send`: the queue (`queue`), steer (`steer`), send off (`none`), and "Send now" (`interrupt`). With `none` and `interrupt` true, only "Send now" shows. The queue list sits above the field, each message with a remove button that sends `queue.remove`. The runner gives `interrupt: true`, and `whileBusy: "steer"` for a driver that can steer (spec section 5.6). Its "Send now" writes `run.cancel` and then the `user.message` of the interrupt, with no `queuedId`, in one write. It writes no `steer.now` (spec section 2.1). The old turn keeps its fold, and no "You stopped this turn." line shows (section 5.3).
4. The stop button replaces send while the field is empty. It sends `turn.cancel` with the id of the turn.
5. A control that is off (spec section 5.6): with `can.send` set to `false`, the field and the send button are disabled, and the field shows the `reason` of the `session` frame when the frame sets one. With `can.cancel` set to `false`, the stop button hides. The runner never sends `can.send: false`. It sends `can.cancel: false` only while no turn runs, when the stop button does not show. Another driver can send both, so the fake source sets them while a turn runs in a test.
6. On the desktop, the plus button shows only when `can.attachments` is set. It checks the kinds and the size limit, and it sends the file with `POST /v1/attachments`.
7. The mode pick reads the option `permissionMode` of the `session` frame. The model pick reads the option `model`. A change sends `option.set` with that id. Each pick shows the `value` of its option in the latest `session` frame, so a change shows only when the stream returns it. Do not read `thread.update` for the picks.
8. The runner lists "Default" (`""`) and its models, each with a label, in the option `model`, and gives no effort option (section 5.14). The model pick also holds the models of one fixed list in `chat/client/`: the Claude provider, its models, its modes and its default mode (section 5.13). The fake source uses the same list in the option `model` of its `session` frame. The pick shows no effort. Issue 06 reuses the list.
9. The draft stays when the owner leaves the thread and comes back.
10. A refused command shows its reason under the message, with a retry and a remove. A remove drops the message and puts its text back in the field when the field is empty. A retry sends a new command with a new id, because the same id gets the same refusal again (protocol rule 6).

## Why

The composer is how the owner acts on a thread. Each action is a command of the protocol, so the screen follows the stream and not the click (rule 6).

## Acceptance check

- A message, a queued message, a removed queued message and a cancel each send the right command to the fake source, through the command path of issue 01.
- The screen changes only when the stream answers.
- On the desktop, the plus button hides when `can.attachments` is not set.
- With `can.send` set to `false`, the field is disabled and shows the `reason` of the frame. With `can.cancel` set to `false`, no stop button shows.
- The model pick lists the models of the fixed list, and a pick sends `option.set` with the id `model`.
- `bun preflight` passes.

## Tests

1. "a message sent while the turn runs is lost" (a browser test: send, queue, remove, cancel. Score it in the pull request)
2. "the mode pick shows the new mode before the runner took it" (a unit test of the pick state)
3. "a retry of a refused message is refused again" (a unit test: the retry has a new command id)

## Left for later

- The browser test of test 1 ("a message sent while the turn runs is lost"). Score: 65 of 100. It guards the whole command path of the composer (send, queue, remove, cancel) against the fake source, and no unit test covers that join. It waits for the first e2e that serves the thread view: no e2e serves it yet, and the fake source runs only in the page. Write it there. It takes one control state too: the fake source threads "Move the timer to a worker" (`can.send: false` with a reason while a turn runs) and "Check the start list on a phone" (`can.cancel: false`) show the stop button on and off.

## Dependencies

Issue 01.
