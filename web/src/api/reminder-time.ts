import type { ReminderLine } from "@jrnxf/tiller/chat/client"

const pad = (n: number) => String(n).padStart(2, "0")

/** The calendar day of a time, in the zone of the browser. */
const localDay = (at: Date) =>
  `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`

const clock = (at: Date) =>
  at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })

/** "9:00 AM", with its day when that is not the day of `near`. */
function timeNear(at: Date, near: Date): string {
  if (localDay(at) === localDay(near)) return clock(at)
  const day = at.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    ...(at.getFullYear() === near.getFullYear() ? {} : { year: "numeric" }),
  })
  return `${day}, ${clock(at)}`
}

/**
 * The time of the line of a reminder: "9:00 AM", or "due 9:00 AM, shown
 * 9:37 AM" for a line that came late (automations spec 5.6). A time of
 * another day than today has its day, so the lines of a daily reminder
 * differ.
 */
export function reminderTime(
  line: Pick<ReminderLine, "dueAt" | "shownAt">,
  now: number,
): string {
  const due = new Date(line.dueAt)
  const today = new Date(now)
  if (line.shownAt === null) return timeNear(due, today)
  const shown = new Date(line.shownAt)
  // The day of the due time holds for both when they are on one day.
  const shownText =
    localDay(shown) === localDay(due) ? clock(shown) : timeNear(shown, today)
  return `due ${timeNear(due, today)}, shown ${shownText}`
}
