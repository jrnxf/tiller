# Spec: a live run page that does not flicker or jump

Removed with the agents in code (decision [0022](../../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)). The run page is gone. A thread keeps the one live slot of this spec (`web/src/components/chat/live-slot.ts`).

Status: built. The owner accepted the recommendations of section 6 on 2026-12-13. The nine issues are on `main`: PRs 311 to 318 and 320, and PR 324 for the tuning of the timing values. The run page of a host run keeps this build.
Date: 2026-12-13.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

The run page draws each state of the live stream at the moment it arrives. Some states last for one frame (17–42ms), so a person sees a flash that nobody can read. Some rows also change their place or height on each tool call, so the last line jumps.

The live run page is a success when all of these are true:

1. No text, number or row shows for less time than a person needs to notice it, unless it is append-only text that streams in place.
2. A final state (a failure, an exit code, a duration, a count) shows at once and is never delayed or dropped.
3. A live number never goes down and never starts again from zero while the run is live.
4. The live activity of a run (thinking, or a tool call) has one place and one shape. It does not move when it changes from one kind to the other.
5. A recording of a live run at 120fps shows none of the flashes in section 2.1.

## 2. Facts

### 2.1 The recording

A 6.7s screen recording of a live coding run, captured at up to 120fps (385 frames), showed these states. Times are from the start of the recording.

| What showed | How long | Kind |
|---|---|---|
| The command text of a Bash call that failed fast, then the row folded into the summary | 25ms (1 frame) | flash |
| The header cost changed from $3.51 to $0.75, then to $3.55 | 42ms (2 frames) | flash, wrong value |
| A finished row with "exit 0 · 2.1s" and the live timer "0.8s" at the same time, then the row folded | 17ms (1 frame) | flash, impossible state |
| "Thinking 1s" changed to "Thinking", then the row went away | 17ms (1 frame) | flash |
| The header cost showed $0.78 between two model requests | 850ms | wrong value |
| A Bash row with an empty grey bar while the model wrote the command, then the text appeared and the timer jumped about 320px to the right | 0.7–1.2s | placeholder |
| The live timer of a Bash row counted to 1.1s, then went back to 0.0s when the command started | each call | reset |
| "Thinking" showed above the summary line once, and below it later, with a different indent | each call | position |
| When the Bash row changed to "Thinking", the last line moved about 12px down and 7px right | each call | layout shift |

### 2.2 The code

| Fact | Where |
|---|---|
| The header cost is `max(run.costUsd, view.totalCostUsd)` while the run is live | `web/src/api/transcript.ts` (`liveTotals`) |
| For a sandbox run, `view.totalCostUsd` comes from `model.spend`: the spend of the run plus the worst cost of each open model request | `platform/model-proxy/proxy.ts` (`spendOf`, `report`), `chat/client/run-stream.ts` |
| `claude` sends `max_tokens: 128000`, so each open request holds a large worst-case reserve. Between two requests the reserve is 0, so the figure drops to the spend | kb note on claude 2.1.332 `max_tokens` |
| "Thinking" renders in two places: inside a section, above its fold, when the thinking step belongs to that section; and after the whole timeline with `pl-17`, when the model thinks between steps | `web/src/components/chat/agent-message.tsx` (`Section`, `AgentMessage`) |
| A live call is pinned under its fold. When it ends, it leaves the pinned list unless it is long, waits for an answer, or failed the run. A recovered failure is not pinned | `agent-message.tsx` (`pinnedCalls`, `isFailed`) |
| The live timer of a call shows `callStartedAt ?? startedAt`. `startedAt` is when the tool block started to stream. `callStartedAt` is when the input was complete | `agent-message.tsx` (`PinnedCall`), `chat/client/run-stream.ts` |
| The final time of a call (`call.ms`) starts at the step start, so it counts the time the model wrote the input. The live timer, once the input is complete, counts only the execution. So the live value (0.8s) and the final value (2.1s) measure different spans | `chat/client/outline.ts` (`callTime`, `stepStart`) |
| A step time shows in tenths of a second under 60s ("0.7s") | `chat/client/transcript.ts` (`formatStepDuration`) |
| The "Thinking" count shows from 1s on, and goes away when `since` changes or the row unmounts | `web/src/components/ai/thinking.tsx` (`ThinkingLabel`) |
| A `bun -e` script that writes a file counts as an edit in the fold line ("1 edit · ran 3 commands") | `chat/client/outline.ts` (`classifyCommand`, `SCRIPT_WRITES`) |
| The `num` utility sets tabular figures | `web/src/index.css` |

### 2.3 What other apps do

A research pass read the code and docs of open-source live UIs (Codex CLI, Gemini CLI, VS Code chat, Zed, Aider, Ink, cargo, Docker BuildKit, Rich, tqdm, indicatif, the Vercel AI SDK and AI Elements), and design guidance (React, Vue, Angular, Apple, Microsoft, IBM Carbon, Nielsen Norman Group, web.dev). The full report, with a link to each file and line, is in [research.md](research.md). The findings this spec uses:

| Pattern | Numbers in real code | Sources |
|---|---|---|
| Wait before a transient row shows. If the work ends first, draw nothing | 100ms (Gemini), 200ms (Vue), 300ms (Codex hook rows), 500ms (cargo, Android, `spin-delay`), 750ms (VS Code working indicator), 1s (Zed) | `hook_cell.rs` in Codex, `progress.rs` in cargo, `ContentLoadingProgressBar` in AndroidX |
| After a row shows, keep it for a minimum time | 200ms (`spin-delay`), 500ms (Gemini, Android), 600ms (Codex), 1s (AI Elements reasoning) | same |
| Codex models a transient row as four states: hidden, visible and running, done and lingering, kept. A row with output or a failure is always kept | — | Codex `hook_cell.rs` |
| Append-only text shows live | every chunk (AI SDK), 16ms (Zed, Turborepo), 33ms (Ink), 120fps cap (Codex) | AI SDK docs, Codex `frame_rate_limiter.rs` |
| Status and numbers redraw slower | 100ms (cargo, BuildKit, tqdm), 500ms for estimates (Rich: "to prevent jitter") | `progress.py` in Rich |
| A final state is never throttled | AI SDK publishes the last messages before `ready` or `error`; cargo has `tick_now` | AI SDK docs, cargo |
| Frozen history above, one live region below, always in that order | — | Ink `<Static>`, Gemini CLI, Aider (6-line live window), Codex active cell |
| Fast calls group into one row that changes in place ("Exploring" → "Explored"), with a failure count in its header | — | Codex `exec_cell`, Claude Code changelog ("· 1 failed") |
| Hysteresis: a state that flips back waits before it changes again | 250ms (Codex), 300ms (Gemini, "between model turn segments"), 5s (BuildKit) | Codex `chunking.rs`, Gemini `useExecutionLifecycle.ts` |
| Keep the old content until the new content is ready. Do not show a row with no content | — | React Suspense docs, VS Code `chatToolStreamingSubPart.ts` |
| A live number goes only up, never restarts, and does not bounce | — | Microsoft progress bar guideline, Apple HIG |
| Keep two money figures apart, not summed | — | Stripe `available` and `pending` balance |
| A command timer counts the execution only | — | Codex takes the start time when the command begins; Claude Code changelog fixed a timer that counted waits |
| Small timers are hidden | Zed: a command time shows after 10s, a turn time after 30s | Zed `terminal_tool_header.rs` |
| Timers tick in whole seconds under a minute | Gemini 1000ms interval; Codex "0s … 59s, 1m 00s" | Gemini `useTimer.ts`, Codex `status_indicator_widget.rs` |
| A progress indicator keeps one place and one shape | — | Apple HIG |
| Use `transform` for motion. Reserve space for content that will arrive | — | web.dev CLS |
| Safari does not support `overflow-anchor`, so a chat that sticks to the bottom must handle growth and shrink itself | — | `use-stick-to-bottom` README |

### 2.4 Perception data

- An eye fixation in reading lasts about 200–250ms (Rayner 1998 and 2009, as cited in PMC3543826 and PMC2906818).
- Silent reading runs at about 238 words per minute, about 250ms per word (Brysbaert 2019, a meta-analysis of 190 studies).
- So a 17–42ms state cannot be read. A 6-word command needs about 1.5s to read.

### 2.5 No data

- Claude.ai, ChatGPT, Cursor, Windsurf, v0 and Bolt are closed source. No timing data was found for them.
- No study gives a minimum display time for a status row in a live log.
- No source covers a live cost figure built from spend plus a reserve.
- The Codex 300ms and 600ms values are for hook rows. Their use for tool rows is an inference. The waves below tune them on a recording.

## 3. The rules

These rules hold for every live part of the run page.

1. **Show continuous change live.** Append-only text that grows in place (reply text, a command that streams) shows as it arrives.
2. **Gate discrete change.** A row that appears, goes away or changes its kind waits for the reveal delay, then stays for the minimum display time (issue 04).
3. **Never delay a final state.** A failure count, an exit code and a final duration show in the first frame they exist.
4. **Never render a state the model should not be in.** A row is running or finished, never both. A number has one meaning for its whole life.
5. **One live slot.** The live activity has one place (after all history) and one shape.
6. **Live numbers only go up.** They never restart from zero, and they use tabular figures.

## 4. Design

### 4.1 Timing values

The start values are picks inside the ranges of section 2.3. Issue 09 tunes them on a recording.

| Setting | Start value | Range in sources |
|---|---|---|
| Reveal delay of a transient tool row | 300ms | 100–500ms |
| Minimum display once visible | 600ms | 200ms–1s |
| Hold before the live slot flips back (thinking ↔ tool) | 250ms | 250–750ms |
| Streaming text | every frame | 16–50ms |
| Numbers in the header | at most 2 updates per second | 100–500ms |
| Final state | at once | — |

Keep all values in one module of named constants, so issue 09 can tune them in one place.

### 4.2 The live slot

- One component renders the live activity: "Thinking", a tool call that is being written, and a tool call that runs. It has one height, one indent and one icon column. Only the icon and the text change.
- It is always the last item of the timeline, after the summary line and the pinned calls of the newest section.
- Thinking that belongs to a section and thinking between steps both render in this slot. The `pl-17` row after the timeline and the row above the fold become one.
- The reply empties the slot at once, so the reply text is never late. A line of the model that is the reply for a moment and then goes back into the work, as a call follows it, holds the empty slot for 600ms from its start, like any other state. So "Thinking" never leaves for one frame and comes back.

### 4.2.1 The end of a run

- With no reply text, the call that gives the result (`StructuredOutput`) counts as thinking: the result sentence of the run row is the reply then. After a reply text, "Thinking" never shows: not in the wait before the result call, nor while it runs, nor after it. Only a successful result call ends the run. In a replay of a real run, the next step started 3ms to 14ms after each text, and a real thought comes as its own step.
- The page holds a success for the run row, for 1s at most. Only the row holds the result sentence and the pull request. So "Thinking" leaves, and the reply, the pull request card, "Worked for" and the result sentence show, in one draw, and the transcript scrolls once. The service writes the row before the end frame, so one read gets it (17ms in a replay of a real run). Past 1s the end of the stream shows alone.
- The run stopped work at its result, so the header clock and "Working for" both stand still from then, also while the page holds the end.
- The newest call keeps its row through a thought after it, and a thought with text keeps it for good (4.3, item 4), so the last call of a run stays through the thought that ends the run (section 6, decision 6).
- The header clock and "Working for" read one clock, which never stands before the start of the newest turn, so they change in the same draw.
- Every clock of the run counts from the start of the run row, not from the start of the stream (about 4s later in a replay of a real run). So a page that opens before the stream comes shows the right time, and no clock drops back when the stream starts.
- The transcript keeps the view at the end in the frame that a message grows, only while the scroller follows the end. A wheel, a touch or a scroll key of the owner, or a jump to a message, stops that, as it stops the scroller.

### 4.3 A transient tool row

A tool row goes through the Codex states:

1. **Hidden.** The call started less than 300ms ago. Nothing draws. The live slot keeps its current content.
2. **Visible.** The row shows in the live slot.
3. **Lingering.** The call finished. The row shows its final state (exit code, final duration) in the same element, in the same frame. It stays until it has been visible for 600ms.
4. **Folded or kept.** A quiet success folds into the summary line. A failure that ends the run stays pinned, as today. The newest call keeps its own row, live and after the end (section 6, decision 6). A line of the model after it does not fold it: while the model writes, the line can still be the reply. A call row that a line of the model or a thought with text follows never folds (owner decision 2026-12-15), so the line or the thought never moves up when the next call shows. This makes the page taller by one row for each such thought, and the owner picked that over a moving text. The other calls fold, and the fold line counts only the calls in the fold. A line that goes from the reply into the work keeps its place to the pixel.

A call that ends while it is hidden never draws. Its count goes into the summary line at once (rule 3).

A call that waited for the owner skips the hidden state. It showed as its card, so when no other call or thinking holds the slot for its minimum display time, its row takes the place of the card in the frame of the answer, with the header and the composer. Before, the card went and the call showed nowhere until its result came, for 17-50ms on a loaded machine.

### 4.4 The call timer

- The timer of a call starts when the command starts to run (`callStartedAt`). While the model writes the input, the row shows no timer.
- The timer shows next to the spinner of a running row from 1s, in whole seconds.
- While the model writes the input of a file call, the row shows the path. The service sends the whole path in one `command.delta` once the model has written it.
- The final duration measures the same span as the live timer, so the value does not jump at the end. The time the model took to write the input can show apart, in the call detail.

### 4.5 The header cost

Decided (section 6): the header shows the settled spend, which only goes up. The reserve of open requests shows as a second, labelled figure in a tooltip, not added in. The budget check on the service keeps using spend plus reserve, as today.

## 5. Waves

1. **Wave 1, wrong values and impossible states (no timing).** Issues 01, 02 and 03. These fix what is wrong, not what is fast. They are independent.
2. **Wave 2, timing.** Issues 04, 05 and 06. They build on the live slot of issue 03.
3. **Wave 3, polish and the guard.** Issues 07, 08 and 09.

## 6. The owner's decisions

The owner accepted each recommendation on 2026-12-13.

1. **The header cost.** Options: (a) settled spend only; (b) spend with the reserve as a tooltip; (c) one figure that holds the reserve across the gap between requests; (d) a high-water mark. Recommendation: (b). Options (c) and (d) hide the dip but keep a figure that overstates the cost.
2. **The thinking timer.** Options: show the count from 1s (today); from 3s; never. Recommendation: from 3s. This is an inference from the Nielsen Norman 1s limit and the Zed thresholds. No source gives a number for thinking rows.
3. **Tenths of a second on a call timer.** Options: keep "0.7s"; whole seconds under a minute, as Gemini and Codex do. Recommendation: whole seconds for a live timer, tenths only in a final duration under 10s. Tenths change 10 times a second, which rule 6 and section 2.3 advise against.
4. **A script that writes a file counts as an edit.** A `bun -e` call that downloaded a file showed as "1 edit". Options: keep; count it as a run unless it writes a file of the work. Recommendation: count it as a run unless a path it writes is inside the work folder. `classifyCommand` already has the work folder idea for `/tmp` scripts.

The owner accepted these on 2026-12-14, after the owner saw a run that hid text and showed a running row with no change for 80s:

5. **Thoughts.** A thought shows as a muted italic line between the folds, clamped to 2 lines with "Show all". It streams in place and never goes into a fold.
6. **The newest call.** The newest call of the newest section keeps its row, so a call row no longer shows and then folds away. The row stays after the end, so the end moves nothing.
7. **A call that waits for the owner.** It shows only as its approval card. The row above the card is gone, and the header says "Waiting for you".

## 7. Done when

1. A 120fps recording of a live run in the fake service shows no state shorter than the minimum display time, except streaming text.
2. The header cost never goes down while a run is live.
3. No call timer goes back to 0.0s, and the final duration equals the last live value plus at most one tick.
4. The live slot does not move when it changes between thinking and a tool call.
5. Issue 09's browser test passes in `bun preflight`.

## 8. Out of scope

- The cost figures that the service stores and the budget check. Only the page display changes.
- Animations beyond what a layout change needs.
- The finished run page, except where it shares components with the live page.
