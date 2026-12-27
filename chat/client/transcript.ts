// The parts of the transcript that need only the stream view (spec 7): the
// approval cards, the skill call of a message, and how the times and the
// numbers read. No React and no DOM, so `bun test` covers it.
import { formatDuration } from "./duration"

import type { TokenCounts } from "../protocol"
import type { StreamStep } from "./run-stream"

/* ------------------------------------------------------------------
   Approval cards
------------------------------------------------------------------ */

/** `open` has the buttons. `answered` shows the answer of the owner. */
export type ApprovalCardState = "open" | "answered"

/**
 * The steps of a waiting run that show an approval card, by step number: the
 * calls of the open wait. An answered call keeps its card until the last
 * answer, so the owner sees what each answer was. No card is left when no
 * call waits.
 *
 * The events do not say which wait an approval belongs to. The SDK keeps the
 * last deferred call of a turn and drops the others (spec 5.7), so the kept
 * call after a dropped one says it: that call runs only after the resume.
 *
 * Only a stored approval (an `approval` event) opens a card. The
 * approval.request before it only sets `approvalRequested`. When the service
 * approves a call by itself, it stores an approved row but sends no
 * `approval` event, so that call shows no card.
 */
export function approvalCards(
  steps: StreamStep[],
): Map<number, ApprovalCardState> {
  const cards = new Map<number, ApprovalCardState>()
  if (!steps.some((s) => s.approval?.state === "pending")) return cards
  // Backwards, so each dropped call knows the kept call of its turn.
  let keptWaits = false
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]
    if (step === undefined || step.approval === null) continue
    if (step.status !== "dropped") keptWaits = step.status === "running"
    const { state } = step.approval
    if (state === "pending") cards.set(step.step, "open")
    else if (keptWaits && (state === "approved" || state === "denied")) {
      cards.set(step.step, "answered")
    }
  }
  return new Map([...cards].toReversed())
}

/**
 * True while a call waits for its stored approval: the stream sent its
 * approval.request, and its card comes a moment later.
 */
export function awaitsStoredApproval(steps: readonly StreamStep[]): boolean {
  return steps.some((s) => s.status === "running" && s.approvalRequested)
}

/**
 * The effect of a call as lines, for the list of the phone approval screen:
 * one line for each sentence. A sentence ends at a line break, or at a full
 * stop with a capital letter after it.
 */
export function effectLines(effect: string | null): string[] {
  return (effect ?? "")
    .split(/\n|(?<=[.!?])\s+(?=\p{Lu})/u)
    .map((line) => line.trim())
    .filter((line) => line !== "")
}

/**
 * The skill that a message calls (spec 5.4): the text starts with `/name`,
 * and `name` is in the list of the run. The service puts one space before
 * every other `/`, so an escaped text never matches and stays text.
 * `rest` is the text after the name.
 */
export function skillCall(
  text: string,
  skills: ReadonlySet<string>,
): { name: string; rest: string } | null {
  const name = /^\/(\S+)/.exec(text)?.[1]
  if (name === undefined || !skills.has(name)) return null
  // The composer puts one space after the name. The rest stays as sent.
  return { name, rest: text.slice(name.length + 1).replace(/^ /, "") }
}

/* ------------------------------------------------------------------
   Numbers
------------------------------------------------------------------ */

/**
 * The final duration of a step. Tenths show only under 10s: "0.2s", "9.4s".
 * From 10s it has whole seconds ("31s"), and from a minute "2m 12s". A live
 * timer uses `formatLiveDuration`.
 */
export function formatStepDuration(ms: number): string {
  const tenths = Math.round(ms / 100)
  if (tenths < 100) return `${(tenths / 10).toFixed(1)}s`
  return formatDuration(ms / 1000)
}

/**
 * The timer of a call that runs now: whole seconds, rounded down, so the
 * text changes once a second ("0s", "31s", "2m 12s"). The final duration
 * (`formatStepDuration`) is the last value plus at most one tick (live run
 * stability spec, decision 3).
 */
export function formatLiveDuration(ms: number): string {
  return formatDuration(Math.floor(Math.max(0, ms) / 1000))
}

export function formatCount(n: number): string {
  return n.toLocaleString("en-US")
}

/**
 * The token line of a step. `input` is all the model read: new, cached and
 * written to the cache. Only the first block of a model call holds it, so a
 * later block has `input` 0 and shows its output alone.
 */
export function stepTokenLabel(
  tokens: TokenCounts | null,
): { input: number; text: string } | null {
  if (tokens === null) return null
  const input =
    tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheCreationTokens
  const out = `${formatCount(tokens.outputTokens)} out`
  return {
    input,
    text: input > 0 ? `${formatCount(input)} in · ${out}` : out,
  }
}

/** The size of the context: what the newest model call read. */
export function contextTokens(steps: StreamStep[]): number | null {
  for (let i = steps.length - 1; i >= 0; i--) {
    const input = stepTokenLabel(steps[i]?.tokens ?? null)?.input ?? 0
    if (input > 0) return input
  }
  return null
}
