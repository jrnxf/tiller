// The small parts that the thread panel and the review share: the counts and
// the marks of a file.
import { MinusIcon, PlusIcon } from "lucide-react"
import * as React from "react"

import { cn } from "@/lib/utils"

import type { ChangedFile } from "@jrnxf/tiller/chat/client"

import type { ReviewFile } from "@/api/review"

/** The counts of a file row: in the meta size and the UI font (round 12). */
export const COUNTS = "shrink-0 gap-1.25 font-sans meta-size"

/** The color of a mark that says a fact, not a state: "quoted name". */
export const QUIET_MARK = "bg-muted text-muted-foreground"

/** What "quoted name" means. */
export const QUOTED_MEANS =
  "The name as git quotes it: it is not valid UTF-8, starts with a quote or holds a control character."

/** "+12 −3": the lines that a change added and removed. */
export function Counts({
  added,
  removed,
  short = false,
  className,
}: {
  added: number
  removed: number
  /** Leaves out a side that is zero. */
  short?: boolean
  className?: string
}) {
  return (
    <span className={cn("inline-flex gap-1 font-mono num", className)}>
      {(added > 0 || !short) && <span className="text-pass">+{added}</span>}
      {(removed > 0 || !short) && (
        <span
          className={removed > 0 ? "text-destructive" : "text-muted-foreground"}
        >
          −{removed}
        </span>
      )}
    </span>
  )
}

/**
 * A small mark after the name of a file: "new" or "deleted". In a quoted
 * name row it takes the room of that row: under it, the words become a
 * 24px icon pill with the same words as its name and title, as the
 * "quoted name" mark does.
 */
export function FileMark({
  tone,
  word,
  room,
}: {
  tone: "pass" | "fail"
  word: "new" | "deleted"
  room?: { text: string; icon: string }
}) {
  const color =
    tone === "pass" ? "bg-pass-soft text-pass" : "bg-fail-soft text-fail"
  const Icon = word === "new" ? PlusIcon : MinusIcon
  return (
    <>
      <span
        className={cn(
          "inline-flex h-4 shrink-0 items-center rounded px-1 meta-size",
          color,
          room?.text,
        )}
      >
        {word}
      </span>
      {room && (
        <span
          role="img"
          aria-label={word}
          title={word}
          className={cn(
            "hidden h-4 w-6 shrink-0 items-center justify-center rounded",
            color,
            room.icon,
          )}
        >
          <Icon aria-hidden className="size-3" />
        </span>
      )}
    </>
  )
}

/** Fades a mark in and out. It leaves the page after the fade. */
export function Fading({
  on,
  className,
  children,
}: {
  on: boolean
  className?: string
  children: React.ReactNode
}) {
  const [there, setThere] = React.useState(on)
  if (on && !there) setThere(true)
  if (!on && !there) return null
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center transition-opacity duration-150 ease-out starting:opacity-0",
        className,
        !on && "opacity-0",
      )}
      onTransitionEnd={() => {
        if (!on) setThere(false)
      }}
    >
      {children}
    </span>
  )
}

/** The header of a file in the review. It stays at the top of the view. */
export const HEAD =
  "sticky top-0 z-10 flex h-10 items-center gap-2 border-b bg-subtle pr-2.5 pl-4"

/** A 24px icon button in the header of a file. */
export const ICON_BUTTON =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 active:translate-y-px"

/** The counts of a file, or why it has none. Null when it says nothing. */
export function countsWord(file: ChangedFile): string | null {
  if (file.binary) return "binary"
  if (file.unsearchable) return "folder not readable"
  return null
}

type Facts = {
  file: ReviewFile
  /** The counts of the diff, for a file that the list did not count. */
  counted?: { added: number; removed: number }
  /** Says "not counted" for a file with no count. A header reads its diff. */
  says?: boolean
  /** The word that stands for the counts can shorten, in a narrow row. */
  shortens?: boolean
}

/** The marks and the counts after the name of a file of the review. */
export function FileFacts(facts: Facts) {
  return (
    <>
      <FileMarks file={facts.file} />
      <FileCounts {...facts} />
    </>
  )
}

export function FileMarks({ file }: Pick<Facts, "file">) {
  return (
    <>
      {file.unreadable && (
        <span
          title="Git quotes this name"
          className={cn(
            "inline-flex h-4 shrink-0 items-center rounded px-1 meta-size",
            QUIET_MARK,
          )}
        >
          quoted name
        </span>
      )}
      {file.isNew && <FileMark tone="pass" word="new" />}
      {file.from !== undefined && (
        <span
          title={`Renamed from ${file.from}`}
          className={cn(
            "inline-flex h-4 shrink-0 items-center rounded px-1 meta-size",
            QUIET_MARK,
          )}
        >
          renamed
        </span>
      )}
      {file.isDeleted && <FileMark tone="fail" word="deleted" />}
      {file.uncommitted && (
        <span
          role="img"
          aria-label="not committed"
          title="Not committed"
          className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60"
        />
      )}
    </>
  )
}

/** The counts of a file, or the word that stands for them. */
export function FileCounts({
  file,
  counted,
  says = false,
  shortens = false,
}: Facts) {
  const word =
    countsWord(file) ?? (says && file.uncounted ? "not counted" : null)
  if (word !== null)
    return (
      <span
        title={shortens ? word : undefined}
        className={cn(
          "meta-size text-muted-foreground",
          shortens ? "min-w-0 truncate" : "shrink-0",
        )}
      >
        {word}
      </span>
    )
  const all = file.uncounted ? counted : file
  // An empty file, or a file that only moved, has no line to count.
  if (all === undefined || all.added + all.removed === 0) return null
  return (
    <Counts short added={all.added} removed={all.removed} className={COUNTS} />
  )
}
