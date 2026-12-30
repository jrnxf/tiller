// The automation icon (automations spec 5.15): it sits before the title of a
// thread that an automation started, in the size and the fill of the child
// count chip.
import { CalendarClockIcon } from "lucide-react"

import { cn } from "@/lib/utils"

import type { ListThread } from "@jrnxf/tiller/chat/client"

/** The icon, or nothing for a thread that no automation started. */
export function AutomationMark({
  thread,
  phone = false,
}: {
  thread: ListThread
  /** The size of the phone, in the line of the title. */
  phone?: boolean
}) {
  const { startedBy } = thread.summary
  if (startedBy === undefined) return null
  return (
    <span
      role="img"
      data-slot="automation-mark"
      aria-label="Automation"
      title={`The automation “${startedBy.name}” started this thread`}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-xs bg-fg7 text-muted-foreground",
        phone ? "mr-1.5 h-4.5 w-5" : "h-4 w-4.5",
      )}
    >
      <CalendarClockIcon
        aria-hidden
        className={phone ? "size-3" : "size-[11px]"}
      />
    </span>
  )
}
