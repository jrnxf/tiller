// The times of "Snooze until". Each one is a time of the calendar of this
// device, so 9:00 AM stays 9:00 AM over a change of the clock.
import { clockTime } from "../local-time"

export type SnoozeId = "hour" | "evening" | "tomorrow" | "next-week"

export type SnoozeTime = {
  id: SnoozeId
  /** "This evening". */
  label: string
  /** When the thread wakes, in ms. */
  at: number
  /** "6:00 PM" on this day, "Thu 9:00 AM" on a later one. */
  time: string
}

const HOUR_MS = 60 * 60 * 1000
const MORNING = 9
const EVENING = 18

/** An hour of the day that is `days` after today. */
function dayAt(now: number, days: number, hour: number): number {
  const date = new Date(now)
  date.setDate(date.getDate() + days)
  date.setHours(hour, 0, 0, 0)
  return date.getTime()
}

const withDay = (at: number) =>
  `${new Date(at).toLocaleDateString([], { weekday: "short" })} ${clockTime(new Date(at))}`

/**
 * The choices at `now`. The evening goes when it starts. On a Sunday, the
 * next week starts tomorrow, so one row stands for both.
 */
export function snoozeTimes(now: number): SnoozeTime[] {
  const hour = now + HOUR_MS
  const evening = dayAt(now, 0, EVENING)
  const tomorrow = dayAt(now, 1, MORNING)
  // The days to the next Monday: 7 on a Monday, 1 on a Sunday.
  const nextWeek = dayAt(now, (8 - new Date(now).getDay()) % 7 || 7, MORNING)
  const times: SnoozeTime[] = [
    {
      id: "hour",
      label: "In 1 hour",
      at: hour,
      time: clockTime(new Date(hour)),
    },
  ]
  if (evening > now) {
    times.push({
      id: "evening",
      label: "This evening",
      at: evening,
      time: clockTime(new Date(evening)),
    })
  }
  times.push({
    id: "tomorrow",
    label: "Tomorrow",
    at: tomorrow,
    time: withDay(tomorrow),
  })
  if (nextWeek !== tomorrow) {
    times.push({
      id: "next-week",
      label: "Next week",
      at: nextWeek,
      time: withDay(nextWeek),
    })
  }
  return times
}
