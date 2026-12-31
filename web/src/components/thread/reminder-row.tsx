// The line of a reminder in a thread (automations spec 5.6): a bell, the
// text and the time. No model ran for it, so it is no message of the agent.
import { type ReminderLine } from "@jrnxf/tiller/chat/client"
import { reminderTime } from "@shared/thread/reminder-time"
import { BellIcon } from "lucide-react"

import { useClockValue } from "@/lib/clock"

export function ReminderRow({ line }: { line: ReminderLine }) {
  const time = useClockValue((now) => reminderTime(line, now))
  return (
    <p data-slot="thread-reminder" className="flex items-start gap-1.5 text-ui">
      <BellIcon
        aria-hidden
        className="mt-0.75 size-3.5 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 wrap-break-word whitespace-pre-wrap">
        <span className="sr-only">Reminder: </span>
        <span className="mr-1">{line.text}</span>{" "}
        <time
          dateTime={new Date(line.dueAt).toISOString()}
          className="inline-block meta-size text-muted-foreground num"
        >
          {time}
        </time>
      </span>
    </p>
  )
}
