// The diff of a step of a thread, and where it comes from (notes issue 05).
// A runner log sets no output format on `step.start`, so a built-in Edit or
// Write gets its diff from its input and its result whatever the format.
// The run page keeps `callDiff` of `chat/call-detail`, which reads the
// format the runner sets.
import {
  builtinDiff,
  diffView,
  isBuiltinStep,
  shortPath,
  threadStartOf,
  type DiffView,
  type StreamStep,
  type ThreadEntry,
} from "@jrnxf/tiller/chat/client"

import type { DiffPlace } from "./diff-anchor"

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

/**
 * The seq of the result of a call: the source of a diff note on its diff.
 * Null while the call runs.
 */
export function resultSeq(
  entries: readonly ThreadEntry[],
  toolUseId: string | null,
): number | null {
  if (toolUseId === null) return null
  const entry = entries.find(
    (one) =>
      one.event.type === "tool.result" &&
      "toolUseId" in one.event &&
      one.event.toolUseId === toolUseId,
  )
  return entry?.seq ?? null
}

/**
 * The path of a file from the root of the place of the thread (notes spec
 * 5.4). A path outside the place stays as it is.
 */
export function placeFile(
  entries: readonly ThreadEntry[],
  path: string,
): string {
  return shortPath(path, threadStartOf(entries)?.place.folder ?? null)
}

/**
 * The place of the diff of a call, for the anchor of a note on it. Null
 * while the call runs: a note needs the seq of its result.
 */
export function stepPlace(
  entries: readonly ThreadEntry[],
  toolUseId: string | null,
  path: string,
): DiffPlace | null {
  const seq = resultSeq(entries, toolUseId)
  if (seq === null) return null
  const file = placeFile(entries, path)
  return { file, oldFile: file, source: { seq } }
}
