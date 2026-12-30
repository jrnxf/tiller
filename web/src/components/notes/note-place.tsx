// The place of a note on a chip and in the bubble. A long name of a file
// shortens, and the lines after it always show: they are what tells two notes
// on one file apart.
import { cn } from "@/lib/utils"

import type { NoteKind } from "@jrnxf/tiller/chat/client"

export function NotePlace({
  kind,
  place,
  nameClass,
}: {
  kind: NoteKind
  /** `main.ts:12-18`, "Answer, turn 3", `#pricing h2`. */
  place: string
  /** The most width of the name. */
  nameClass?: string
}) {
  // The lines hold no colon, and the name of a file can.
  const cut = kind === "diff" ? place.lastIndexOf(":") : -1
  return (
    <span
      className={cn(
        "flex min-w-0",
        // A file or a selector shows as code. "Answer, turn 3" is words.
        (kind === "diff" || kind === "page") && "font-mono",
      )}
    >
      <span className={cn("min-w-0 truncate", nameClass)}>
        {cut === -1 ? place : place.slice(0, cut)}
      </span>
      {cut !== -1 && (
        <span className="shrink-0 whitespace-nowrap">{place.slice(cut)}</span>
      )}
    </span>
  )
}
