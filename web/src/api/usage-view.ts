// The words of the reset time of a plan window.
import { formatDuration } from "@jrnxf/tiller/chat/client"

const resetFormat = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
})

/** "Mon 09:00", in the time zone of the browser. */
export function resetLabel(at: string | number): string {
  return resetFormat.format(new Date(at)).replace(",", "")
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * "Resets in 2h 10m" within a day, else "Resets Mon 09:00", as the mock.
 * Both times are in milliseconds.
 */
export function resetWords(atMs: number, nowMs: number): string {
  const left = atMs - nowMs
  if (left < DAY_MS) {
    // A minute at least: a reset in seconds reads as "1m".
    return `Resets in ${formatDuration(Math.max(60, Math.round(left / 60_000) * 60))}`
  }
  return `Resets ${resetLabel(atMs)}`
}
