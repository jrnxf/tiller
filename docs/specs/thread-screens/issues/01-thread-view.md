# The thread view

Status: built in PR 459.

The runner still sends the whole log. It has no history pages or snapshot for a reader that joins mid-step.

Wave 1. Spec: [the screens of a thread](../spec.md), sections 5.1, 5.2, 5.3 and 5.14.

## What

1. A fake thread source in `web/src/` for tests and for the dev server. It serves the protocol paths from a log in memory. A test adds entries to the log and sets the `session` frame. The desktop shell reuses it: its sidebar issues 05 to 08 depend on this issue and issue 05, which add the thread paths and the list paths. Its issue 04 keeps only fixture summaries for its own unit tests. Its issue 05 adds the gap fields of its section 5.24 to the fixture summaries of this source. Each path, with the issue that adds it:
   - `GET /v1/info`, `GET /v1/threads/:thread/events`, `GET /v1/threads/:thread/history`, and `POST /v1/threads/:thread/commands` with its receipts: this issue. Issues 03, 05 and 07 send their commands through it. The stream takes its cursor from the `Last-Event-ID` header, as protocol section 5.4, runner issue 08 and `chat/server/stream.ts` read it. The desktop shell sends that header.
   - `POST /v1/attachments` and the fixed list of the Claude provider: issue 02.
   - `GET /v1/threads` and `GET /v1/threads/events`: issue 05, for the child threads. Issues 06 and 09 read them too.
   - `thread.create` through the command path: issue 06.
   - The `mailbox` of the state and `DELETE /v1/threads/:thread/mailbox/:command`: issue 07.
2. A view model in `chat/client/` that turns the entries of a thread into turns. Name its type `ThreadTurn`: it is not the `Turn` of `chat/client/turns.ts`, which is one model turn. Each turn holds the message of the owner, its steps, its work time, its count of steps, its live step, and its answer split into the lead and the body. It has no React and no DOM. Build on `chat/client/turns.ts`. Do not add a second grouping. Group by the `turn` field of each entry, not by position: a stopped turn (a turn that a stop or "Send now" ended) writes its `approval.update` and its `result` after the `user.message` of the next turn (spec section 2.1). An entry with no `turn` is between two turns. A resumed turn starts with two `run.start` entries with the same `turn` id (section 5.9), so the view model keeps them in one turn.
3. Move `workedMs` and `shownWorkMs` from `web/src/components/chat/work-time.ts` into `chat/client/`, with their tests. The chat wall lets `chat/` import only `chat/` and npm packages (`scripts/lint/tiller-plugin.ts`), so the view model cannot import them from `web/`. `agent-message.tsx` imports them from the new place. Update the `chat-transcript` item in `registry.json`: remove the path `web/src/components/chat/work-time.ts`. Export the two functions from `chat/client/index.ts`. The item already lists `@jrnxf/tiller` as a dependency, and `agent-message.tsx` imports `@jrnxf/tiller/chat/client`, so the item ships the new place with no new file.
4. The thread view in `web/src/`: the top bar (repository mark, title, agent pill, place pill, state pill, panel toggle), the conversation, and the system lines of section 5.3. The agent pill does not show until the gap of the agent closes (section 5.14). The place pill says "This Mac" when the `runner` of `thread.start` is the `id` of `GET /v1/info`. The system lines include the limit line ("You hit the 5h limit. It resets at 18:00.", from the last `rate_limit.sample` with the status `rejected` before the `result`. A sample with a null `window` gives "You hit a usage limit. It resets at 18:00.") and the refusal line of a `model.refusal`. The refusal line is host only: only the model proxy of the host writes `model.refusal`, and a runner thread never has one (section 5.14). Build it on the fake source, so it shows when the host runner moves to the protocol. "You stopped this turn." shows after a `run.cancel` only when the entry right after it is not a `user.message` with no `queuedId`: on a runner thread, that pair is "Send now" (section 5.3). The composer, the cards and the panel are slots that later issues fill.
5. The title of the thread: one function of the view model gives it. It is the `title` of `thread.start` and `thread.update`. When that is empty, it is the first line of the first `user.message` of the thread: the log of a thread that the app makes holds no title, and the runner gives its summary the same first line (spec section 5.2). The top bar reads it, and issue 10 reads it for the phone header.
6. The repository label: one function of the view model gives it from the place of a thread. It is the `repository` of the place, else the last part of the `folder` path: a thread that "Choose a folder" started has no repository (spec sections 5.2 and 5.13). The repository mark of the top bar shows it. The phone header and the rows of issues 09 and 10, and the repository menu of issue 06, read it too.
7. The fold: the first line of the work of a turn, from its first step. It says "Working 12s" with a shimmer while the turn runs, then "Worked for 3m 40s" in the same place, with no step count (the T3 Code model). A click opens the steps in place. A turn with no steps has no fold, while it runs and after it ends.
8. The live step of a running turn: one row at the bottom, the open call or "Thinking", with a shimmer on the verb. It hides while text streams and for 750ms after a text ends. The text between calls stays in view.
9. The scroll: the thread opens at its end, stays at the end while the owner is there, and stays put when the owner scrolled up.
10. A skeleton in the shape of the turns while the history loads. No "Loading..." text.

## Why

Each other screen of a thread sits in this view. The fake source lets each later issue build and test before the runner serves the app (runner question 7.2).

## Acceptance check

- A thread of the fake source with three finished turns and one running turn shows three folds and one live step.
- A command sent to the fake source gets its receipt, and the fake source writes its entries to the log.
- The fold time does not count the waits for the owner.
- A thread whose place has a `folder` and no `repository` shows the last part of the folder path in the top bar.
- The lead of each answer is in the strong style, and the body in the normal style.
- A thread with no title shows the first line of its first message in the top bar.
- A turn that a `rate_limit.sample` with the status `rejected` stopped shows the limit line with the window and the reset time.
- The run page shows "Worked 11s · 5 steps", with no "for". The two browser tests that read the old text pass with the new one.
- `chat/client/` has no import from `web/`.
- `bun run registry:build` passes, and the `chat-transcript` item names no `work-time.ts`.
- `bun preflight` passes.

## Tests

1. "the fold counts the time the turn waited for the owner" (a unit test of the view model)
2. "a running turn with a step shows a fold before it ends" (a unit test of the view model)
3. "a turn of text alone has no fold, while it runs and after it ends" (a unit test of the view model)
4. "the answer lead is the first paragraph of a step, not of the answer" (a unit test of the view model)
5. "a resumed turn splits into two turns" (a unit test of the view model: two `run.start` entries with one `turn` id give one turn)
6. "send now puts the next message in the old turn" (a unit test of the view model: a `run.cancel` and a `user.message` with a new `turn` id, then the `result` of the old `turn` id, give two turns, each with its own entries)
7. "send now shows you stopped this turn" (a unit test of the view model: it plays a `run.cancel` and then the `user.message` of the interrupt, and checks that no stop line shows)

## Dependencies

None.
