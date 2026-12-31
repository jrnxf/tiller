// The diff of a step of a thread, for the web app and the phone app. A runner
// log sets no output format on `step.start`, so a built-in Edit or Write gets
// its diff from its input and its result whatever the format. No React.
import {
  builtinDiff,
  diffView,
  isBuiltinStep,
  type DiffView,
  type StreamStep,
} from "@jrnxf/tiller/chat/client"

export type StepDiffData = { view: DiffView; text: string }

/**
 * The diff of each step that `stepDiff` read. A step is never changed in
 * place: a new event gives a new step object. So the diff of a step object
 * holds, and a turn that draws again does not diff its files again.
 */
const diffs = new WeakMap<StreamStep, StepDiffData | null>()

/** The diff of a step, when the step wrote a file and the diff has its text. */
export function stepDiff(step: StreamStep): StepDiffData | null {
  const known = diffs.get(step)
  if (known !== undefined) return known
  const diff = readStepDiff(step)
  diffs.set(step, diff)
  return diff
}

function readStepDiff(step: StreamStep): StepDiffData | null {
  if (step.kind !== "tool") return null
  if (isBuiltinStep(step)) {
    // A failed Edit or Write changed nothing, so it has no diff.
    if (step.status === "error" || step.isError) return null
    // A cut input holds only the start of its text, so a diff from it would
    // be wrong. With no result diff, the row opens the whole call instead
    // (protocol issue 15).
    const cutInput = (step.cuts ?? []).some((cut) => cut.path[0] === "input")
    if (cutInput && step.resultDiff === undefined) return null
    return builtinDiff(step)
  }
  if (step.format !== "diff" || step.output === null) return null
  const view = diffView(step)
  return view === null ? null : { view, text: step.output }
}
