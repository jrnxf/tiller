# A refused "Ask to fix" still jumps the conversation to the end

Status: built in PR 966, by option 3. The way back also stops the follow in the scroller's own state, so a refusal while a reply streams keeps the place: 0/10 to 10/10 with a 40ms refusal or error.

Spec: [the screens of a thread](../spec.md), section 5.3, the conversation.

## What happens

"Ask to fix" in the PR panel sends a message that asks the agent to fix a check. It is a plain `message.send` (`askToFixCommand`, `chat/client/owner-label.ts:275-283`). PR 800 made it scroll the conversation to the end, as a send from the composer does.

The panel calls `toEnd` before it sends the command (`web/src/components/thread/thread-panel.tsx:1113`). When the runner refuses the command, the panel shows the reason in its own failure line (`thread-panel.tsx:1122`, drawn at `:1209-1211`). A network error shows there too (`:1133-1134`). The panel adds no pending message for a refused send, so the conversation gets nothing new.

So after a refusal or an error, the owner sits at the end of the conversation with nothing new there, and the place they read before is gone.

A send from the composer differs. Its pending message shows at once next to the field, outside the conversation scroller (`PendingMessage`, `web/src/components/thread/thread-composer.tsx:728-761`). A refused composer send stays there, with Retry and Remove. A refused panel send shows only in the panel.

## Why

A refused fix moves the owner away from what they read, and the result of the click shows in another place.

## What to do

The options:

1. Scroll after the answer. A slow answer delays the jump of an accepted send.
2. Scroll when the message shows in the conversation. This also waits for the answer.
3. Scroll at once, as today, but save the scroll place first. On a refusal or an error, put the place back.

I recommend option 3. It keeps the instant jump of an accepted send, which the PR 800 probe measured, and nobody needs to measure the delay of the answer. No data compares the options in the app.

For `waiting`, when the hub holds the message for a Mac that sleeps, keep the jump: the message is sent, and the composer shows it with its delivery line (`keepSent`, `thread-panel.tsx:1126-1131`).

## Acceptance check

- A refused or failed "Ask to fix" keeps the scroll place of the conversation.
- An accepted "Ask to fix" still ends with the new message in view, as the PR 800 probe measured (gap 0 in 10 of 10 runs).
- `bun preflight` passes.

## Tests

Score a browser test first, by `docs/testing.md`. Under 60, do not add it.

## Dependencies

None.

<!--
Sources of each fact:
- Ask to fix is a message.send: read, chat/client/owner-label.ts:275-283 on origin/main 7fcc9e139.
- The scroll before the command, the failure line and the error path: read, web/src/components/thread/thread-panel.tsx:1109-1141 and :1209-1211 on origin/main 294fad052.
- The composer pending message sits outside the scroller: read, web/src/components/thread/thread-composer.tsx:728-761 and thread-view.tsx:1166-1188 on origin/main 294fad052, in the review of this issue.
- PR 800 made "Ask to fix" scroll to the end, and its probe result: the PR 800 body.
- Found in a follow-up list, read again on origin/main 164722353.
-->
