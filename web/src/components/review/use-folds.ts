// Which files are open (review screen spec 3.2, 3.4 and 3.7). A deleted, a
// generated or a very long file starts folded. The first answer of a file
// says so for good: lines that the agent adds later fold nothing that the
// owner reads. A deleted file says it for itself only: the agent can write its
// lines at another path, and that file opens.
//
// A file that shows a sentence and no rows, such as the reason of a first read
// that failed, is open also when it starts folded.
//
// A viewed file is folded, until the owner opens it to look again. When it
// is viewed no more, it is as it was before its mark. A file that the owner
// folded and then marked opens, because its lines are new.
//
// All of this goes by the box of a file, so a renamed file stays as it was.
import * as React from "react"
import { flushSync } from "react-dom"

import { moveTo } from "./use-review-scroll"
import {
  type FileBoxes,
  fileContent,
  type FileReads,
  hasRows,
  startsFolded,
} from "@/api/review"

import type { ChangedFile } from "@jrnxf/tiller/chat/client"

/** A press of the pointer. A key gives null, and then nothing moves. */
export type Press = {
  /** The box slides. A tall box and one that sticks at the top do not. */
  slides: boolean
} | null

type Kept = {
  scope: string
  /** The value of the first answer. */
  starts: ReadonlyMap<number | string, boolean>
  /** The files that the owner opened (true) or folded (false). */
  picks: ReadonlyMap<number | string, boolean>
  /** The viewed files that the owner opened again. */
  peeks: ReadonlySet<number | string>
}

const nothing = (scope: string): Kept => ({
  scope,
  starts: new Map(),
  picks: new Map(),
  peeks: new Set(),
})

/**
 * Makes a change that shuts or hides a file, and holds its place. A header
 * that sticks at the top stays there, and the next file comes up under it.
 */
export function holdPlace(
  scroller: HTMLElement | null,
  box: HTMLElement | null,
  change: () => void,
): void {
  const top = box?.offsetTop ?? 0
  if (scroller === null || box === null || !isStuck(scroller, box)) {
    change()
    return
  }
  flushSync(change)
  moveTo(scroller, top)
}

/** The top of the file is above the view, so its header sticks. */
export function isStuck(scroller: HTMLElement | null, box: HTMLElement) {
  return scroller !== null && scroller.scrollTop > box.offsetTop + 1
}

export function useFolds(
  /** The thread and the view: another one starts again. */
  scope: string,
  files: readonly ChangedFile[],
  reads: FileReads,
  viewed: ReadonlySet<string>,
  /** The box of a path, also after a rename. */
  boxes: FileBoxes,
) {
  const idOf = (path: string) => boxes.get(path)?.id ?? path
  const [kept, setKept] = React.useState(() => nothing(scope))
  let now = kept.scope === scope ? kept : nothing(scope)
  const first = files.filter(
    ({ path, isDeleted }) =>
      !isDeleted &&
      reads.get(path) !== undefined &&
      !now.starts.has(idOf(path)),
  )
  if (first.length > 0) {
    now = {
      ...now,
      starts: new Map([
        ...now.starts,
        ...first.map(
          (file) =>
            [
              idOf(file.path),
              // The mark can go later, so it is no part of the start.
              startsFolded(file, reads.get(file.path), false),
            ] as const,
        ),
      ]),
    }
  }
  if (now !== kept) setKept(now)

  const { starts, picks, peeks } = now
  /** The file starts folded, so its closed box offers "Show diff". */
  const offers = (file: ChangedFile): boolean =>
    !viewed.has(file.path) &&
    (starts.get(idOf(file.path)) ?? startsFolded(file, undefined, false))
  const isOpen = (file: ChangedFile): boolean =>
    viewed.has(file.path)
      ? peeks.has(idOf(file.path))
      : (picks.get(idOf(file.path)) ??
        (!offers(file) || !hasRows(fileContent(file, reads.get(file.path)))))
  const fold = (path: string, open: boolean) => {
    const seen = viewed.has(path)
    const id = idOf(path)
    setKept((before) => {
      if (!seen)
        return { ...before, picks: new Map(before.picks).set(id, open) }
      const next = new Set(before.peeks)
      if (open) next.add(id)
      else next.delete(id)
      return { ...before, peeks: next }
    })
  }
  /**
   * The owner marks a file or takes its mark off. A marked file folds, and
   * forgets that it was folded. A viewed file that is open stays open.
   */
  const mark = (path: string, on: boolean) => {
    const id = idOf(path)
    setKept((before) => {
      const next = new Set(before.peeks)
      const open = new Map(before.picks)
      if (on && open.get(id) === false) open.delete(id)
      if (!on && next.has(id)) open.set(id, true)
      next.delete(id)
      return { ...before, peeks: next, picks: open }
    })
  }
  return { offers, isOpen, fold, mark }
}
