// The file that has the lines of the open field (review screen spec 3.6). The
// agent can rename it while the owner types. The list tells of the new path
// before its diff comes, and a diff can also fail. Without rows the field
// leaves the page, and the next letters press keys of the review. So the last
// rows stay under the field until the new ones are here.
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

export function useNotedFile({
  scope,
  note,
  files,
  at,
  reads,
}: {
  /** The thread and the view: another one starts again. */
  scope: string
  note: OpenNote | null
  files: readonly ReviewFile[]
  at: (path: string) => string
  reads: FileReads
}): {
  noted: ReviewFile | null
  /** The read to draw for the file. */
  notedRead: FileRead
  /** The file has rows, or a diff on its way. */
  notedRows: boolean
} {
  const path = note === null ? null : at(note.on.file)
  const noted = files.find((file) => file.path === path) ?? null
  const own = noted === null ? undefined : reads.get(noted.path)
  const open = note !== null && !note.parked
  const [kept, setKept] = React.useState<{
    scope: string
    answer: FileDiff | null
  }>({ scope, answer: null })
  let last = kept.scope === scope ? kept.answer : null
  const answer = open ? rowsAnswer(own) : null
  if (answer !== null && answer !== last) {
    last = answer
    setKept({ scope, answer })
  }
  const notedRead = React.useMemo(
    () => (open ? readUnderField(own, last) : own),
    [open, own, last],
  )
  const notedRows = React.useMemo(
    () => noted !== null && hasRows(fileContent(noted, notedRead)),
    [noted, notedRead],
  )
  return { noted, notedRead, notedRows }
}
