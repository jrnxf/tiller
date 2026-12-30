// Which files are open (review screen spec 3.2 and 3.4). A deleted, a
// generated or a very long file starts folded. The first answer of a file
// says so for good: lines that the agent adds later fold nothing that the
// owner reads. Only the owner changes a fold after that.
//
// The viewed marks (issue 06) add to this file: a file that the owner marks
// as viewed folds, and `startsFolded` takes the mark.
import * as React from "react"

import { type FileReads, startsFolded } from "@/api/review"

import type { ChangedFile } from "@jrnxf/tiller/chat/client"

type Kept = {
  scope: string
  /** The value of the first answer. */
  starts: ReadonlyMap<string, boolean>
  /** The files that the owner opened (true) or folded (false). */
  picks: ReadonlyMap<string, boolean>
}

const nothing = (scope: string): Kept => ({
  scope,
  starts: new Map(),
  picks: new Map(),
})

export function useFolds(
  /** The thread and the view: another one starts again. */
  scope: string,
  files: readonly ChangedFile[],
  reads: FileReads,
) {
  const [kept, setKept] = React.useState(() => nothing(scope))
  let now = kept.scope === scope ? kept : nothing(scope)
  const first = files.filter(
    ({ path }) => reads.get(path) !== undefined && !now.starts.has(path),
  )
  if (first.length > 0) {
    now = {
      ...now,
      starts: new Map([
        ...now.starts,
        ...first.map(
          (file) =>
            [
              file.path,
              startsFolded(file, reads.get(file.path), false),
            ] as const,
        ),
      ]),
    }
  }
  if (now !== kept) setKept(now)

  const { starts, picks } = now
  /** The file starts folded, so its closed box offers "Show diff". */
  const offers = (file: ChangedFile): boolean =>
    starts.get(file.path) ?? startsFolded(file, undefined, false)
  const isOpen = (file: ChangedFile): boolean =>
    picks.get(file.path) ?? !offers(file)
  const fold = React.useCallback((path: string, open: boolean) => {
    setKept((before) => ({
      ...before,
      picks: new Map(before.picks).set(path, open),
    }))
  }, [])
  return { offers, isOpen, fold }
}
