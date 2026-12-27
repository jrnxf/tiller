// The timing of the live run page (spec "a live run page that does not
// flicker or jump", 4.1). Each value is inside the range of the sources in
// spec 2.3. The tuning task (issue 09) set them on a recording of the
// live-run fixture in the fake service, at about 110 frames a second: with
// these values no state of the page shows for less than `MIN_DISPLAY_MS`,
// except text that streams in. Before, the same recording had 4 such states
// of 12-488ms.

/**
 * A tool row waits this long after its call starts before it shows. A call
 * that ends sooner never draws a row. Sources: 100–500ms (Codex hook rows
 * use 300ms). Kept: the fast-failing `bun run check` of the recording ends
 * inside it and never draws, and a command the model writes shows 300ms
 * after its call opens, while the text grows.
 */
export const REVEAL_MS = 300

/**
 * Once a state of the live slot shows (a tool row or "Thinking"), it stays at
 * least this long, so a person can read it. A row keeps its final state this
 * long after its call ends. Sources: 200ms–1s (Codex uses 600ms). Kept: the
 * final "exit 0" of the recording shows for 609ms. A call that is ready while
 * another state holds the slot waits, and never draws if it ends first.
 */
export const MIN_DISPLAY_MS = 600

/**
 * The live slot waits this long before it changes back to "Thinking": after
 * the model starts to think, and after the minimum display of a call that
 * ended. A reply that starts in that time replaces the final state of the
 * call, with no "Thinking" between them. Sources: 250–750ms (Codex uses
 * 250ms). Raised from 250ms: the time to the first token of a model request
 * is 0.66-1.02s for Claude Haiku 4.5 across its API providers (Artificial
 * Analysis), so with 250ms "Thinking" showed for 326-488ms before the reply.
 * With 750ms a reply in the first 1.35s after a call ends skips it.
 */
export const FLIP_BACK_HOLD_MS = 750
