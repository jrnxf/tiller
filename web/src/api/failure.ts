// The words and the retry of a failed run, by the kind of its failure. The
// run view, the pinned bar and the run list all use this, so they offer the
// same retry and say the same thing.

import type { ApiRun } from "@platform/http/api-types"

export type FailureKind = ApiRun["failureKind"]

/** The failure of a failed run, as the API gives it. */
export type RunFailure = {
  kind: FailureKind
  /** Why the run failed. For kind "result", the last text of the model. */
  message: string | null
  /** The error of the SDK, when the message is the text of the model. */
  detail: string | null
  /** The failed step, or null when the run failed before step 1. */
  step: number | null
  /**
   * If a retry from the step can copy the workspace of the run (M4 6.5).
   * Absent for a run with no workspace.
   */
  copy?: "ok" | "gone" | "over_limit"
  /**
   * The typed cause: the layer, the status class and the limit records
   * (docs/specs/run-failure.md). Absent for a run that failed before the
   * cause was kept.
   */
  cause?: NonNullable<ApiRun["failureCause"]>
}

export type FailureView = {
  /** The short name of the kind, for a chip or a list row. */
  label: string
  heading: string
  /** The words of the model, shown as a quote. Only for kind "result". */
  said: string | null
  /** A command to copy: the first `code` span in the words of the model. */
  command: string | null
  /** The error text that the failed step shows. */
  stepError: string | null
  /** True when a retry from the failed step can pass. */
  fromStep: boolean
  /** What a retry does, for the foot of the card. */
  note: string
  /** What a retry does, in one short line, for the run list. */
  short: string
}

/** The first `code` span of a text, or null when it has none. */
export function firstCommand(text: string | null): string | null {
  if (text === null) return null
  const match = /`([^`\n]+)`/.exec(text)
  const command = match?.[1]?.trim() ?? ""
  return command === "" ? null : command
}

/**
 * The failure of a run. The caller decides that the run failed: the stream
 * can say so before the run row does, and the row then has no kind yet.
 */
export function failureOf(run: ApiRun): RunFailure {
  return {
    kind: run.failureKind,
    message: run.failureMessage,
    detail: run.failureDetail,
    step: run.failedStep,
    ...(run.workspace ? { copy: run.workspace.copy } : {}),
    ...(run.failureCause ? { cause: run.failureCause } : {}),
  }
}

function keptNote(step: number): string {
  return step > 1
    ? `Steps 1 to ${step - 1} are kept. A retry from this step reuses them.`
    : "A retry starts the run again."
}

function keptShort(step: number): string {
  return step > 1
    ? `A retry reuses ${step === 2 ? "step 1" : `steps 1 to ${step - 1}`}.`
    : "A retry starts it again."
}

// The label and the heading of a failure that a retry from its step can
// pass. An error of the model API names the API, as its text is the cause.
function stopWords(
  kind: FailureKind,
  step: number | null,
): { label: string; heading: string } {
  if (kind === "model_api") {
    return {
      label: "Model API error",
      heading:
        step === null
          ? "The model API returned an error"
          : `The model API returned an error at step ${step}`,
    }
  }
  return {
    label: kind === "tool" ? "Tool failed" : "Failed",
    heading:
      step === null
        ? "The run failed"
        : kind === "tool"
          ? `A tool call failed at step ${step}`
          : `The run stopped at step ${step}`,
  }
}

export function failureView(failure: RunFailure): FailureView {
  const { kind, message, step } = failure
  if (kind === "result") {
    // The model gave no result that fits the schema. The same input gives
    // the same answer, so only a new start, after a fix, can pass.
    return {
      label: "No valid result",
      heading: "The agent could not give a result that fits its schema",
      said: message,
      command: firstCommand(message),
      stepError: failure.detail,
      fromStep: false,
      note:
        step === null
          ? "Fix the cause, then start the run again."
          : `A retry from step ${step} sends the same input and fails again. Fix the cause, then start the run again.`,
      short: "Fix the cause, then start the run again.",
    }
  }
  if (kind === "start" || kind === "init_tools") {
    // Nothing ran, or the tools of the agent do not match its file. A retry
    // from a step has nothing to reuse.
    return {
      label: kind === "start" ? "Could not start" : "Tools do not match",
      heading:
        kind === "start"
          ? "The run could not start"
          : "The tools of the agent do not match its file",
      said: null,
      command: null,
      stepError: message,
      fromStep: false,
      note: "A retry starts the run again.",
      short: "A retry starts it again.",
    }
  }
  if (kind === "process" && step === null) {
    // The child exited before its first step, so the model never ran. That
    // is almost always the setup of the run, and the same setup fails the
    // same way again.
    return {
      label: "Failed at startup",
      heading: "The child exited at startup, before the model ran",
      said: null,
      command: null,
      stepError: message,
      fromStep: false,
      note: "A retry runs the same setup and will likely fail the same way. Fix the cause, then start the run again.",
      short: "Fix the cause, then start the run again.",
    }
  }
  // A retry from the step works on a copy of the workspace. With no volume
  // to copy, or one over its disk limit, only a new start can run.
  if (
    step !== null &&
    (failure.copy === "gone" || failure.copy === "over_limit")
  ) {
    const gone = failure.copy === "gone"
    return {
      ...stopWords(kind, step),
      said: null,
      command: null,
      stepError: message,
      fromStep: false,
      note: gone
        ? "The workspace of the run is gone, so a retry cannot go on from this step. A retry from the start makes a new workspace."
        : "The workspace of the run is over its disk limit, so a copy of it would fail at once. Retry from the start, or raise the disk limit of the agent.",
      short: gone
        ? "Its workspace is gone. A retry starts it again."
        : "Its workspace is over the disk limit. A retry starts it again.",
    }
  }
  const fromStep = step !== null
  return {
    ...stopWords(kind, step),
    said: null,
    command: null,
    stepError: message,
    fromStep,
    note: step === null ? "A retry starts the run again." : keptNote(step),
    short: step === null ? "A retry starts it again." : keptShort(step),
  }
}
