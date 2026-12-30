// The viewed marks of the review (review screen spec 3.7): which files the
// owner saw, kept in the browser for each thread and view. The rules are in
// `web/src/api/review.ts`. This file holds the marks, and the files that wait
// for their answer.
//
// A mark counts only while the diff has its `key`, so a marked file needs an
// answer. Until the first one, the review takes the mark as good: the file
// stays folded, and nothing opens and shuts again. A file that the owner
// marks before its answer (a lock file that they never opened) gets its mark
// when the answer comes. It waits outside the component, so a review that
// closes before the answer asks again when it opens.
import * as React from "react"

import {
  type FileRead,
  type FileReads,
  loadMarks,
  markViewed,
  pruneMarks,
  saveMarks,
  viewedFiles,
  type ViewedMarks,
} from "@/api/review"
import { windowStorage } from "@/api/thread-sources"

import type {
  ChangedFile,
  ChangesView,
  StoragePort,
  ThreadChanges,
} from "@jrnxf/tiller/chat/client"

/** What the browser did not take: a private window, or a full store. */
const refused = new Map<string, string>()

const storage: StoragePort = {
  get: (key) => refused.get(key) ?? windowStorage.get(key),
  set(key, value) {
    windowStorage.set(key, value)
    if (windowStorage.get(key) === value) refused.delete(key)
    else refused.set(key, value)
  },
}

const NO_MARKS: ViewedMarks = new Map()
const NO_PATHS: ReadonlySet<string> = new Set()

/** Whether a file can take a mark: an answer that has no `key` gives none. */
export function takesMark(path: string, read: FileRead): boolean {
  return (
    read === undefined || markViewed(NO_MARKS, path, read, true) !== NO_MARKS
  )
}

/** The files that wait for their answer, by the scope of the marks. */
const waiting = new Map<string, ReadonlySet<string>>()

const sameMarks = (a: ViewedMarks, b: ViewedMarks): boolean =>
  a.size === b.size && [...a].every(([path, key]) => b.get(path) === key)

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && [...a].every((path) => b.has(path))

type Kept = {
  scope: string
  marks: ViewedMarks
  /** Marked by the owner, with no answer yet. */
  waits: ReadonlySet<string>
}

export function useViewed({
  scope,
  threadId,
  view,
  files,
  list,
  reads,
  onLost,
}: {
  /** The thread and the view: another one has its own marks. */
  scope: string
  threadId: string
  view: ChangesView
  /** Each file of the view. */
  files: readonly ChangedFile[]
  /** The list as the runner read it, or null for one that is not good now. */
  list: ThreadChanges | null
  reads: FileReads
  /** These files take no mark: their diffs did not load. */
  onLost: (paths: readonly string[]) => void
}) {
  const load = (): Kept => ({
    scope,
    marks: loadMarks(storage, threadId, view),
    waits: waiting.get(scope) ?? NO_PATHS,
  })
  const [kept, setKept] = React.useState(load)
  let now = kept
  if (kept.scope !== scope) {
    now = load()
    setKept(now)
  }
  const { marks, waits } = now

  /** Changes the marks as they are now: another tab can have saved some. */
  const change = React.useCallback(
    (edit: (marks: ViewedMarks) => ViewedMarks) => {
      const before = loadMarks(storage, threadId, view)
      const after = edit(before)
      if (after !== before) saveMarks(storage, threadId, view, after)
      setKept((last) =>
        last.scope !== scope || sameMarks(last.marks, after)
          ? last
          : { ...last, marks: after },
      )
    },
    [scope, threadId, view],
  )

  /** Says whether files wait for their answer. */
  const hold = React.useCallback(
    (paths: readonly string[], wait: boolean) => {
      const next = new Set(waiting.get(scope))
      for (const path of paths) {
        if (wait) next.add(path)
        else next.delete(path)
      }
      waiting.set(scope, next)
      setKept((last) =>
        last.scope !== scope || sameSet(last.waits, next)
          ? last
          : { ...last, waits: next },
      )
    },
    [scope],
  )

  const mark = (path: string, viewed: boolean) => {
    const read = reads.get(path)
    const wait = viewed && read === undefined
    hold([path], wait)
    if (!wait) change((held) => markViewed(held, path, read, viewed))
  }

  // The answers of the files that waited. One that failed takes no mark.
  const lost = React.useEffectEvent(onLost)
  React.useEffect(() => {
    const came = [...waits].filter((path) => reads.get(path) !== undefined)
    if (came.length === 0) return
    // oxlint-disable-next-line react/set-state-in-effect -- the answer writes the mark to the browser store, and a render writes nothing
    change((held) =>
      came.reduce(
        (next, path) => markViewed(next, path, reads.get(path), true),
        held,
      ),
    )
    hold(came, false)
    const none = came.filter((path) => !takesMark(path, reads.get(path)))
    if (none.length > 0) lost(none)
  }, [waits, reads, change, hold])

  // A file that left the view takes its mark with it. An empty list can stand
  // for one that no runner read, so it drops nothing.
  React.useEffect(() => {
    if (list === null || list.files.length === 0) return
    // oxlint-disable-next-line react/set-state-in-effect -- the list writes to the browser store, and a render writes nothing
    change((held) => pruneMarks(held, list))
  }, [list, change])

  React.useEffect(() => {
    const onStorage = () => change((held) => held)
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [change])

  // The files that count as viewed. The set stays the same object while it
  // holds the same files, so an answer draws no other file again.
  const [last, setLast] = React.useState(NO_PATHS)
  const next = new Set(viewedFiles(files, marks, reads))
  // The owner looks at a file that waits, so it goes before the old marks.
  const checks = new Set(waits)
  for (const { path } of files) {
    if (!marks.has(path) && !waits.has(path)) continue
    checks.add(path)
    const read = reads.get(path)
    // A file that waited gets its mark just after this draw.
    if (read === undefined || (waits.has(path) && takesMark(path, read)))
      next.add(path)
  }
  const viewed = sameSet(last, next) ? last : next
  if (viewed !== last) setLast(viewed)

  return {
    viewed,
    /** The files whose mark needs an answer, the first one first. */
    checks,
    mark,
  }
}
