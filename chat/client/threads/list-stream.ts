// The rows of one list stream of a source (protocol 5.8 and 5.21), across
// its requests. From no cursor, the stream gives each thread, then `live`.
// The replay goes to a list of its own, which takes the place of the list
// at `live`: a thread that it did not give is gone, and a cut replay paints
// nothing. The cursor is that of the last list that reached `live`, so a
// cut replay reads the whole list again: a cursor from the middle of a
// replay would skip a thread that was gone before it. After a cursor, the
// source sends each change, archived or not. A summary out of the filter
// stays as a hidden row when the list holds the thread (`isVisible` and
// `archivedThreads` hide it), so the join still picks the runner of this
// Mac over a copy of the hub that is behind. A thread that the list does
// not hold stays out.
import { matchesArchived, type ArchivedFilter } from "../../protocol"

import type { ThreadRow } from "./gaps"
import type { ListFrame } from "./wire"

export type ListStream = {
  /** The cursor of the next request, or null to read the whole list. */
  readonly cursor: string | null
  /** A new request starts, from `cursor`. */
  connect(): void
  /**
   * Applies one frame. True when the list shows the change now, false while
   * a replay holds it until `live`.
   */
  apply(frame: ListFrame): boolean
}

/** The rows of a page that match the filter, by id. */
export function pageRows(
  rows: readonly ThreadRow[],
  filter: ArchivedFilter,
): Map<string, ThreadRow> {
  return new Map(
    rows
      .filter((row) => matchesArchived(row, filter))
      .map((row) => [row.id, row]),
  )
}

export function listStream(
  filter: ArchivedFilter,
  list: {
    get(): Map<string, ThreadRow>
    set(rows: Map<string, ThreadRow>): void
  },
): ListStream {
  let cursor: string | null = null
  let replay: Map<string, ThreadRow> | null = null
  let replayCursor: string | null = null

  function mark(next: string | null) {
    if (next === null) return
    if (replay === null) cursor = next
    else replayCursor = next
  }

  return {
    get cursor() {
      return cursor
    },
    connect() {
      replay = cursor === null ? new Map() : null
      replayCursor = null
    },
    apply(frame) {
      const rows = replay ?? list.get()
      switch (frame.type) {
        case "thread":
          if (
            matchesArchived(frame.summary, filter) ||
            rows.has(frame.summary.id)
          ) {
            rows.set(frame.summary.id, frame.summary)
          }
          mark(frame.cursor)
          break
        case "thread.gone":
          rows.delete(frame.thread)
          mark(frame.cursor)
          break
        case "reset":
          cursor = null
          replay = new Map()
          replayCursor = null
          break
        case "live":
          if (replay !== null) {
            list.set(replay)
            cursor = replayCursor
            replay = null
          }
          break
        case "info":
        case "automations":
          break
      }
      return replay === null
    },
  }
}
