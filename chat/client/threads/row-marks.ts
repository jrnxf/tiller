// What a row of the sidebar says of its thread in one small mark, one age and
// one count of changes (row builder, `docs/specs/thread-sections/spec.md`
// 4.11). Each list and each group header reads the same rule.
import { hasNews, restAge, restedAt, shortAge, shownState } from "./band"

import type { ThreadRow } from "./gaps"

/**
 * The mark of a row, or null for a thread at rest: it waits for the owner,
 * it failed, it has a result that the owner did not see, or it works.
 */
export type ThreadMark = "waits" | "failed" | "new" | "running"

/** The most urgent mark first: a closed parent or group shows that one. */
const URGENT: readonly ThreadMark[] = ["waits", "failed", "new", "running"]

export function threadMarkOf(
  summary: ThreadRow,
  {
    needs,
    seenSeq,
    now,
  }: {
    /** The thread needs the owner (`ThreadListSnapshot.needsYou`). */
    needs: boolean
    seenSeq: number
    now: number
  },
): ThreadMark | null {
  const state = shownState(summary, now)
  const news = hasNews(summary, seenSeq)
  // A failure that the owner saw and that needs nothing is at rest.
  if (state === "failed") return needs || news ? "failed" : null
  if (needs || state === "waiting") return "waits"
  if (state === "running" || (summary.tasks ?? []).length > 0) return "running"
  return news ? "new" : null
}

/** The most urgent of the marks, or null. */
export function urgentMark(
  marks: readonly (ThreadMark | null)[],
): ThreadMark | null {
  return URGENT.find((mark) => marks.includes(mark)) ?? null
}

/** The age of a row: how long it runs or waits, else how long it rests. */
export function rowAgeOf(summary: ThreadRow, now: number): string {
  const state = shownState(summary, now)
  if (state === "idle") {
    const at = restedAt(summary)
    return at === null ? "" : restAge(now - at)
  }
  const at = summary.stateSince ?? summary.lastAt ?? null
  return at === null ? "" : shortAge(now - at)
}

/**
 * The changes of a thread that are in no commit: the lines when the runner
 * counts them, else the number of files. Null with none.
 */
export type RowChanges =
  | { kind: "lines"; files: number; added: number; removed: number }
  | { kind: "files"; files: number }

export function rowChangesOf(summary: ThreadRow): RowChanges | null {
  const { uncommitted, worktree } = summary
  if (uncommitted != null) {
    return uncommitted.files > 0 ? { kind: "lines", ...uncommitted } : null
  }
  const files = worktree?.changed ?? 0
  return files > 0 ? { kind: "files", files } : null
}
