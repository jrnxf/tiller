// The words of a day and a time, in the form of the device: in `timeZone`,
// else in the zone of the device.
import { formatDuration } from "./duration"

const pad = (n: number) => String(n).padStart(2, "0")

/** The calendar day of a time: "2026-12-20". */
export function localDay(at: Date, timeZone?: string): string {
  if (timeZone === undefined) {
    return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
  }
  // The Swedish form of a date is the ISO form.
  return at.toLocaleDateString("sv-SE", { timeZone })
}

/** "9:00 AM". */
export const clockTime = (at: Date, timeZone?: string) =>
  at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone })

/** "Jun 3", with its year when that is not the year of `near`. */
export function shortDay(at: Date, near: Date, timeZone?: string): string {
  const year = (day: Date) => localDay(day, timeZone).slice(0, 4)
  return at.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    ...(year(at) === year(near) ? {} : { year: "numeric" }),
    timeZone,
  })
}

const DAY_MS = 24 * 60 * 60 * 1000

/** An unknown zone throws a RangeError: then the zone of the device counts. */
function knownZone(timeZone: string | undefined): string | undefined {
  try {
    new Intl.DateTimeFormat([], { timeZone })
    return timeZone
  } catch {
    return undefined
  }
}

/**
 * The reset time of a limit: "4:47 AM" today, "tomorrow at 4:47 AM", then "Wed
 * 1:58 AM". From a week on, the weekday is that of today or of a nearer day,
 * so the date is there too: "Wed, Jan 6, 1:58 AM". Usage, the owner label and
 * the limit line of a turn share it. Both times are in milliseconds.
 */
export function resetLabel(
  atMs: number,
  nowMs: number,
  timeZone?: string,
): string {
  const zone = knownZone(timeZone)
  const at = new Date(atMs)
  const now = new Date(nowMs)
  const time = clockTime(at, zone)
  // A day of UTC has no change of the clock, so each is as long.
  const days =
    (Date.parse(localDay(at, zone)) - Date.parse(localDay(now, zone))) / DAY_MS
  if (days === 0) return time
  if (days === 1) return `tomorrow at ${time}`
  const weekday = at.toLocaleDateString([], {
    weekday: "short",
    timeZone: zone,
  })
  return days < 7
    ? `${weekday} ${time}`
    : `${weekday}, ${shortDay(at, now, zone)}, ${time}`
}

/**
 * When the words of `resetLabel` change in the zone of the device: the start
 * of the day of the reset, of the day before, and of the sixth day before.
 */
export function resetLabelChanges(atMs: number): number[] {
  return [6, 1, 0].map((days) => {
    const day = new Date(atMs)
    day.setHours(0, 0, 0, 0)
    day.setDate(day.getDate() - days)
    return day.getTime()
  })
}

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
