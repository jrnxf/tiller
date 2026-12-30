// The file that has the lines of the open field (review screen spec 3.6). The
// agent can rename it, commit it or take its change back while the owner
// types. Without rows the field leaves the page, and the next letters press
// keys of the review. So the last rows stay under the field until new ones are
// here, and a file that left the list stays on the page until the note is
// added or dropped.
import * as React from "react"

import {
  fileContent,
  type FileDiff,
  type FileRead,
  type FileReads,
  hasRows,
  readUnderField,
  type ReviewFile,
  rowsAnswer,
} from "@/api/review"

import type { OpenNote } from "@/components/notes/open-note"

/** A file with rows, as the page showed it last under the field. */
type Kept = { era: number; file: ReviewFile; answer: FileDiff } | null

export type NotedFile = {
  noted: ReviewFile | null
  /** The file left the list, and stays on the page for the open field. */
  left: boolean
  /** The read to draw for the file. */
  notedRead: FileRead
  /** The file has rows, or a diff on its way. */
  notedRows: boolean
  /** Why the rows under the field are old ones: no new rows can come. */
  notedOver: ReturnType<typeof fileContent> | null
}

export function useNotedFile({
  era,
  note,
  files,
  at,
  reads,
}: {
  /** The boxes of the files: another number starts again. */
  era: number
  note: OpenNote | null
  /** The files of the list. */
  files: readonly ReviewFile[]
  at: (path: string) => string
  reads: FileReads
}): NotedFile {
  const path = note === null ? null : at(note.on.file)
  const listed = files.find((file) => file.path === path) ?? null
  const own = listed === null ? undefined : reads.get(listed.path)
  const open = note !== null && !note.parked
  const [held, setHeld] = React.useState<Kept>(null)
  let kept = held?.era === era ? held : null
  const answer = open ? rowsAnswer(own) : null
  if (listed !== null && open) {
    const rows = answer ?? kept?.answer ?? null
    if (
      rows !== null &&
      (kept === null || kept.file !== listed || kept.answer !== rows)
    ) {
      kept = { era, file: listed, answer: rows }
      setHeld(kept)
    }
  }
  const last = open ? kept : null
  const left = last !== null && listed === null
  const file = left ? last.file : null
  // Its counts and its mark are those of a change that is not there now.
  const stays = React.useMemo(
    () =>
      file && {
        ...file,
        added: 0,
        removed: 0,
        uncounted: false,
        uncommitted: false,
      },
    [file],
  )
  const noted = listed ?? stays
  const rows = last?.answer ?? null
  const notedRead = React.useMemo(() => readUnderField(own, rows), [own, rows])
  const notedRows = React.useMemo(
    () => noted !== null && hasRows(fileContent(noted, notedRead)),
    [noted, notedRead],
  )
  const notedOver = React.useMemo(() => {
    if (rows === null || noted === null) return null
    const now = fileContent(noted, left ? "gone" : own)
    return now.kind === "failed" || hasRows(now) ? null : now
  }, [noted, left, own, rows])
  return { noted, left, notedRead, notedRows, notedOver }
}
