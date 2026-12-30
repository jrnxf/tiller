// What the box of a file shows when it has no plain rows (review screen spec
// 3.4): one sentence with the reason, and the act that helps.
import { Button } from "@/components/ui/button"

import type { FileContent } from "@/api/review"

const WORDS = {
  no_lines: "No line changed in this file.",
  binary: "Binary file. No text diff.",
  too_large: "Too large to show here.",
  gone: "This file has no change now.",
  no_source: "This source shows no diffs.",
} as const

const UNREADABLE = {
  name: "No diff shows, because the name of this file is not plain text.",
  folder: "No diff shows, because the folder of this file cannot be opened.",
  file: "No diff shows, because this file cannot be read.",
} as const

const LINE = "flex flex-wrap items-center gap-x-3 gap-y-2 px-4 text-xs"

/** The sentence for a file with no rows. */
export function FileNote({
  content,
  onOpen,
}: {
  content: Exclude<FileContent, { kind: "waiting" | "failed" | "text" }>
  /** Opens the file in the editor, where the shell can. */
  onOpen: (() => void) | null
}) {
  const word =
    content.kind === "unreadable"
      ? UNREADABLE[content.why]
      : WORDS[content.kind]
  const opens =
    onOpen !== null &&
    (content.kind === "binary" || content.kind === "too_large")
  return (
    <div className={`${LINE} min-h-12 py-2.5 text-muted-foreground`}>
      <span>{word}</span>
      {opens && (
        <Button variant="outline" size="sm" onClick={onOpen}>
          Open in editor
        </Button>
      )}
    </div>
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
      <Button variant="outline" size="sm" onClick={onAgain}>
        Try again
      </Button>
    </div>
  )
}

/** A file that starts folded says why, and offers its diff. */
export function ShowDiff({ why, onShow }: { why: string; onShow: () => void }) {
  return (
    <div className={`${LINE} min-h-12 py-2.5 text-muted-foreground`}>
      <span>{why}</span>
      <Button variant="outline" size="sm" onClick={onShow}>
        Show diff
      </Button>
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
