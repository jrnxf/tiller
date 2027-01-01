// Where the diff of a step of a thread comes from (notes issue 05). The diff
// itself is in `shared/thread/step-diff.ts`. The run page keeps `callDiff` of
// `chat/call-detail`, which reads the format the runner sets.
import {
  shortPath,
  threadStartOf,
  type ThreadEntry,
} from "@jrnxf/tiller/chat/client"

import type { DiffPlace } from "./diff-anchor"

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
