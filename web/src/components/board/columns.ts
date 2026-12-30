// The board: which column a thread shows in. The rule
// reads the band of the thread (`bandOf`), so the board says what the full
// list says. "Needs you" is the set of the shared list (`needsYou`), so its
// count is the sidebar count, snoozes included.
import { finishOf, type Band, type ListThread } from "@jrnxf/tiller/chat/client"

export type BoardColumn = "need" | "work" | "review" | "done" | "landed"

export const COLUMNS: readonly BoardColumn[] = [
  "need",
  "work",
  "review",
  "done",
  "landed",
]

export const COLUMN_NAMES: Record<BoardColumn, string> = {
  need: "Needs you",
  work: "Working",
  review: "In review",
  done: "Done",
  landed: "Landed",
}

/**
 * The column of a thread, first match wins:
 * 1. it needs you (the sidebar rule);
 * 2. an agent works on it, a turn runs, or the runner still reads what the
 *    turn left, so a card does not pass through a column on its way;
 * 3. it has a pull request that is ready or waits for CI;
 * 4. its work is merged or pushed, and nothing is left (`finishOf`);
 * 5. else it is only done: work is left, no change, failed or stopped.
 */
export function columnOf(
  thread: ListThread,
  band: Band,
  needsYou: ReadonlySet<string>,
): BoardColumn {
  if (needsYou.has(thread.summary.id)) return "need"
  const { owner } = band
  if (owner.who === "agent" || thread.summary.state === "running") {
    return "work"
  }
  if (owner.who === "ready" || owner.who === "ci") return "review"
  if (finishOf(thread.summary).reading) return "work"
  return owner.case === "landed" ? "landed" : "done"
}

/**
 * Whether a child shows only as a count on the card of its parent. One that
 * needs you or that has work left has a card of its own: "Landed" on the
 * parent says that nothing is left, so it must not hide that work.
 */
export function foldsIntoParent(
  thread: ListThread,
  column: BoardColumn,
): boolean {
  return column !== "need" && finishOf(thread.summary).left === null
}

/**
 * The column of each card, with the hold of the pointer: a card that would
 * leave or enter the column under the pointer keeps the column it shows,
 * so nothing moves under a click. The hold ends when the pointer leaves.
 */
export function heldColumns(
  shown: ReadonlyMap<string, BoardColumn>,
  wanted: ReadonlyMap<string, BoardColumn>,
  hovered: BoardColumn | null,
): Map<string, BoardColumn> {
  const next = new Map<string, BoardColumn>()
  for (const [id, column] of wanted) {
    const was = shown.get(id)
    const held =
      hovered !== null &&
      was !== undefined &&
      was !== column &&
      (was === hovered || column === hovered)
    next.set(id, held ? was : column)
  }
  return next
}

export function sameColumns(
  a: ReadonlyMap<string, BoardColumn>,
  b: ReadonlyMap<string, BoardColumn>,
): boolean {
  if (a.size !== b.size) return false
  for (const [id, column] of a) if (b.get(id) !== column) return false
  return true
}
