// What the box of a file shows when it has no plain rows (review screen spec
// 3.4): one sentence with the reason, and the act that helps.
import { Button } from "@/components/ui/button"
import { useIsPhone } from "@/hooks/use-media-query"

import type * as React from "react"

import type { FileContent } from "@/api/review"

const WORDS = {
  no_lines: "No line changed in this file.",
  moved: "Renamed. The content is the same.",
  binary: "Binary file. No text diff.",
  too_large: "Too large to show here.",
  gone: "This file has no change now.",
  no_source: "This source shows no diffs.",
} as const

const UNREADABLE = {
  folder: "No diff shows, because the folder of this file cannot be opened.",
  file: "No diff shows, because this file cannot be read.",
} as const

/** The act of a state. On a phone it is as high as a thumb needs. */
function ActButton(props: React.ComponentProps<typeof Button>) {
  const size = useIsPhone() ? "touch" : "sm"
  return <Button variant="outline" size={size} {...props} />
}

const LINE = "flex flex-wrap items-center gap-x-3 gap-y-2 px-4 text-xs"

/** A state with one sentence and no rows. */
type Plain = Exclude<FileContent, { kind: "waiting" | "failed" | "text" }>

const wordOf = (content: Plain) =>
  content.kind === "unreadable" ? UNREADABLE[content.why] : WORDS[content.kind]

/** The sentence for a file with no rows. */
export function FileNote({
  content,
  onOpen,
}: {
  content: Plain
  /** Opens the file in the editor, where the shell can. */
  onOpen: (() => void) | null
}) {
  const opens =
    onOpen !== null &&
    (content.kind === "binary" || content.kind === "too_large")
  return (
    <div className={`${LINE} min-h-12 py-2.5 text-muted-foreground`}>
      <span>{wordOf(content)}</span>
      {opens && <ActButton onClick={onOpen}>Open in editor</ActButton>}
    </div>
  )
}

/** Says that the rows under an open field are not those of the file now. */
export function FileOver({
  content,
  unlisted,
}: {
  content: FileContent
  /** The file can be past the end of the list. */
  unlisted: boolean
}) {
  if (
    content.kind === "waiting" ||
    content.kind === "failed" ||
    content.kind === "text"
  )
    return null
  return (
    <p
      role="status"
      data-slot="review-over"
      className={`${LINE} border-b py-2.5 text-pretty text-foreground`}
    >
      {unlisted ? "This file is not in the list now." : wordOf(content)} You can
      still add your note.
    </p>
  )
}

/** The reason of a failed read, above the last good rows when it has some. */
export function FileFailure({
  reason,
  stale,
  onAgain,
}: {
  reason: string
  /** The rows below are of an older read. */
  stale: boolean
  onAgain: () => void
}) {
  return (
    <div
      role="alert"
      className={`${LINE} min-h-12 py-2.5 ${stale ? "border-b" : ""}`}
    >
      <span className="min-w-0 wrap-anywhere text-foreground">
        {stale ? "This diff may be old. " : ""}
        {/[.!?]$/.test(reason) ? reason : `${reason}.`}
      </span>
      <ActButton onClick={onAgain}>Try again</ActButton>
    </div>
  )
}

/** A file that starts folded says why, and offers its diff. */
export function ShowDiff({ why, onShow }: { why: string; onShow: () => void }) {
  return (
    <div className={`${LINE} min-h-12 py-2.5 text-muted-foreground`}>
      <span>{why}</span>
      <ActButton onClick={onShow}>Show diff</ActButton>
    </div>
  )
}

/** The end of a diff that the runner cut. */
export function CutNote() {
  return (
    <p className="border-t px-4 py-3 text-xs text-muted-foreground">
      The rest is not shown: this diff is over 20,000 lines.
    </p>
  )
}
