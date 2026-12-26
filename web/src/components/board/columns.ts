// The board (a throwaway demo): which column a thread shows in. The rule
// reads the band of the thread (`bandOf`), so the board says what the full
// list says. "Needs you" is the set of the shared list (`needsYou`), so its
// count is the sidebar count, snoozes included.
import type { Band, ListThread } from "@jrnxf/tiller/chat/client"

export type BoardColumn = "need" | "work" | "review" | "landed"

export const COLUMNS: readonly BoardColumn[] = [
  "need",
  "work",
  "review",
  "landed",
]

export const COLUMN_NAMES: Record<BoardColumn, string> = {
  need: "Needs you",
  work: "Working",
  review: "In review",
  landed: "Landed",
}

/**
 * The column of a thread, first match wins:
 * 1. it needs you (the sidebar rule);
 * 2. an agent works on it, or a turn runs;
 * 3. it has a pull request that is ready or waits for CI, or changes that
 *    no pull request holds yet;
 * 4. else it landed: merged, answered, failed or stopped.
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
  if (band.work.some((line) => line.kind === "uncommitted")) return "review"
  return "landed"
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
