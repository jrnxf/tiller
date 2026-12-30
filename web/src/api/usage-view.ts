// The words of the reset time of a plan window.
import { formatDuration } from "@jrnxf/tiller/chat/client"

import { clockTime, localDay, shortDay } from "@/lib/message-time"

/** The day of `at` that is `days` after it, in the zone of the browser. */
function dayAfter(at: Date, days: number): string {
  const day = new Date(at)
  day.setDate(day.getDate() + days)
  return localDay(day)
}

/**
 * The reset time in the zone and the form of the browser: "4:47 AM" today,
 * "tomorrow at 4:47 AM", then "Wed 1:58 AM". From a week on, the weekday is
 * that of today or of a nearer day, so the date is there too: "Wed, Jan 6,
 * 1:58 AM".
 */
export function resetLabel(atMs: number, nowMs: number): string {
  const at = new Date(atMs)
  const now = new Date(nowMs)
  const time = clockTime(at)
  if (localDay(at) === localDay(now)) return time
  if (localDay(at) === dayAfter(now, 1)) return `tomorrow at ${time}`
  const weekday = at.toLocaleDateString([], { weekday: "short" })
  return localDay(at) < dayAfter(now, 7)
    ? `${weekday} ${time}`
    : `${weekday}, ${shortDay(at, now)}, ${time}`
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * "Resets in 2h 10m" within a day, else "Resets Mon 9:00 AM". Both times are
 * in milliseconds.
 */
export function resetWords(atMs: number, nowMs: number): string {
  const left = atMs - nowMs
  if (left < DAY_MS) {
    // A minute at least: a reset in seconds reads as "1m".
    return `Resets in ${formatDuration(Math.max(60, Math.round(left / 60_000) * 60))}`
  }
  return `Resets ${resetLabel(atMs, nowMs)}`
}
