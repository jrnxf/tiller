import type { StreamStep } from "./run-stream"

/**
 * The one state of a call row (spec rule 4): the model writes its input, the
 * call runs, or it finished. A row draws a live timer only while it runs,
 * and its final facts only once it finished, so it never shows both.
 */
export type CallPhase = "writing" | "running" | "finished"

export function callPhase(step: StreamStep): CallPhase {
  if (step.status !== "running" || step.resultAt !== null) return "finished"
  // The input, not its time: a frame with no time still moves the phase.
  return step.input === null ? "writing" : "running"
}
