// The place of a thread row: a laptop or server icon and "Mac", or the name of
// a machine that the owner added. A page from the door of a runner shows the
// name of each machine, because it is on another device. The thin sidebar, the phone
// list and the Archived view show the same label, as T3 Code shows the machine
// of a thread.
import { type ListThread } from "@jrnxf/tiller/chat/client"
import { LaptopIcon, ServerIcon } from "lucide-react"

import { isOther } from "@/api/other-machines"
import { useOwnMachine } from "@/api/own-machine"
import { atDoor } from "@/lib/shell"
import { cn } from "@/lib/utils"

export function PlaceLabel({
  thread,
  iconOnly = false,
  className,
}: {
  thread: Pick<ListThread, "source" | "place">
  /** The icon with its name in the tooltip. */
  iconOnly?: boolean
  /** Over the look of the label with its name: a row cuts a long name. */
  className?: string
}) {
  const PlaceIcon = thread.place === "mac" ? LaptopIcon : ServerIcon
  const machine = useOwnMachine(thread.source)
  const name = atDoor || isOther(thread.source) ? machine.label : null
  const place = thread.place === "mac" ? "Mac" : "Remote"
  if (iconOnly) {
    return (
      <span
        role="img"
        data-slot="row-place"
        aria-label={name ?? place}
        title={name ?? place}
        className="flex shrink-0 text-muted-foreground"
      >
        <PlaceIcon aria-hidden className="size-3.25" />
      </span>
    )
  }
  return (
    <span
      data-slot="row-place"
      title={name ?? undefined}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground",
        // A name keeps its width up to 128px, then ends in an ellipsis. A
        // label that shrank with the row would cut a short name and leave a
        // long one wide.
        name === null ? "shrink-0" : "max-w-32 shrink-0",
        className,
      )}
    >
      <PlaceIcon aria-hidden className="size-3.5 shrink-0" />
      {name === null ? (
        <span className="truncate">{place}</span>
      ) : (
        // `dir="auto"` isolates the name, so a right-to-left name cannot
        // turn the text around it.
        <span dir="auto" className="truncate">
          {name}
        </span>
      )}
    </span>
  )
}
