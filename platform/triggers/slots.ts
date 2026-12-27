// Slot matching for the times of automations (spec 5.9).
//
// `matchSlot` says whether a UTC minute is a real slot of a cron line in its
// own time zone. The key of a match is the unique key of the run.
//
// DST rules (spec 5.9 is silent, so these follow cronie/Vixie cron):
// - Spring change, a local time that does not exist: the slot runs once, at
//   the first minute after the change. Its key keeps the nominal local time,
//   for example 02:30 on the day that 02:00 jumps to 03:00. If several
//   nominal times in the skipped range match, they run as one slot with the
//   key of the first. If the first minute after the change matches by itself,
//   that run has its own key and absorbs the skipped slots.
// - Autumn change, a local time that occurs twice: both passes match, and both
//   give the same key, so the unique key makes one run. If the service was
//   down in the first pass, the second pass can still start the slot.
// - The wall clock decides: "0 9 * * 1" is Monday 09:00 in the zone of the
//   agent, never in UTC.
import { Cron } from "croner"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

// Offsets and changes of a zone come from this window.
const OFFSET_WINDOW_START = Date.UTC(2026, 0, 1)
export const OFFSET_WINDOW_END = Date.UTC(2037, 0, 1)

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone)
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
    formatters.set(timeZone, found)
  }
  return found
}

// The wall clock of an instant, written as a UTC time with the same digits.
function wallOf(timeZone: string, instant: number): number {
  const parts: Record<string, number> = {}
  for (const part of formatter(timeZone).formatToParts(instant)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value)
  }
  return Date.UTC(
    parts.year ?? 0,
    (parts.month ?? 1) - 1,
    parts.day ?? 1,
    parts.hour ?? 0,
    parts.minute ?? 0,
  )
}

// Offset of the zone from UTC in ms at an instant.
function offsetAt(timeZone: string, instant: number): number {
  const minute = Math.floor(instant / MINUTE) * MINUTE
  return wallOf(timeZone, minute) - minute
}

const cronCache = new Map<string, Cron>()

// Croner reads a UTC time as a wall clock, which keeps its own DST logic out
// of the way: the rules above live in this file.
function wallCron(expression: string): Cron {
  let found = cronCache.get(expression)
  if (!found) {
    found = new Cron(expression, { timezone: "UTC" })
    cronCache.set(expression, found)
  }
  return found
}

function wallMatches(expression: string, wall: number): boolean {
  return wallCron(expression).match(new Date(wall))
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0")
}

// The key of a local slot: `YYYY-MM-DDTHH:mm[Zone]`, the wall time without an
// offset, then the zone name. A time that occurs twice has one key.
function keyOfWall(wall: number, timeZone: string): string {
  const date = new Date(wall)
  const day = `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
  const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
  return `${day}T${time}[${timeZone}]`
}

export type SlotMatch = {
  key: string
  // True when the slot ran at the first minute after a spring change because
  // its own local time does not exist.
  late: boolean
}

// Is this UTC minute a slot of the schedule? Returns the slot, or null.
export function matchSlot(
  expression: string,
  timeZone: string,
  instant: Date,
): SlotMatch | null {
  const minute = Math.floor(instant.getTime() / MINUTE) * MINUTE
  const offset = offsetAt(timeZone, minute)
  const wall = minute + offset
  if (wallMatches(expression, wall)) {
    return { key: keyOfWall(wall, timeZone), late: false }
  }
  // At the first minute after a spring change, the local times that the
  // change skipped run now.
  const before = offsetAt(timeZone, minute - MINUTE)
  if (before < offset) {
    const lastWall = minute - MINUTE + before
    for (let skipped = lastWall + MINUTE; skipped < wall; skipped += MINUTE) {
      if (wallMatches(expression, skipped)) {
        return { key: keyOfWall(skipped, timeZone), late: true }
      }
    }
  }
  return null
}

type Segment = { from: number; offset: number }

const segmentCache = new Map<string, Segment[]>()

// The offset segments of a zone over the window: sample every 12 hours, then
// bisect each change to its minute.
function segmentsOf(timeZone: string): Segment[] {
  const cached = segmentCache.get(timeZone)
  if (cached) return cached
  const segments: Segment[] = [
    {
      from: OFFSET_WINDOW_START,
      offset: offsetAt(timeZone, OFFSET_WINDOW_START),
    },
  ]
  let last = segments[0] as Segment
  for (
    let t = OFFSET_WINDOW_START + DAY / 2;
    t <= OFFSET_WINDOW_END;
    t += DAY / 2
  ) {
    const offset = offsetAt(timeZone, t)
    if (offset === last.offset) continue
    let low = t - DAY / 2
    let high = t
    while (high - low > MINUTE) {
      const middle = low + Math.floor((high - low) / 2 / MINUTE) * MINUTE
      if (offsetAt(timeZone, middle) === last.offset) low = middle
      else high = middle
    }
    last = { from: high, offset }
    segments.push(last)
  }
  segmentCache.set(timeZone, segments)
  return segments
}

export type LocalSlot = { at: number; key: string }

/**
 * The slots of a schedule with `start <= slot < before`, as UTC minutes, in
 * order. It gives the same answer as `matchSlot` on every minute of the range
 * and walks the days, hours and minutes of the expression instead of each minute. A repeated
 * local time gives one slot for each pass (the key is the same). A skipped
 * local time gives the slot of `matchSlot` at the minute of the change.
 */
export function slotsInRange(
  expression: string,
  timeZone: string,
  start: number,
  before: number,
): LocalSlot[] {
  const first = Math.ceil(start / MINUTE) * MINUTE
  if (first >= before) return []
  const segments = segmentsOf(timeZone)
  // The segments that the range touches, each with its own end.
  const touched = segments
    .map((segment, index) => ({
      from: index === 0 ? -Infinity : segment.from,
      to: segments[index + 1]?.from ?? Infinity,
      offset: segment.offset,
    }))
    .filter((segment) => segment.from < before && segment.to > first)
  const found = new Map<number, string>()
  const offsets = touched.map((segment) => segment.offset)
  const fields = fieldsOf(expression)
  const [minuteField = "*", hourField = "*"] = fields
  const dayCron = wallCron(`0 0 ${fields.slice(2).join(" ")}`)
  const minutes = minuteList(minuteField)
  const hours = hourList(hourField)
  // The wall times of the range: the instants move by the offsets of the zone.
  const wallStart = first + Math.min(...offsets)
  const wallEnd = before + Math.max(...offsets)
  const firstDay = Math.floor(wallStart / DAY) * DAY
  for (let day = firstDay; day < wallEnd; day += DAY) {
    if (!dayCron.match(new Date(day))) continue
    for (const hour of hours) {
      for (const minute of minutes) {
        const wall = day + (hour * 60 + minute) * MINUTE
        for (const segment of touched) {
          const instant = wall - segment.offset
          if (
            instant >= Math.max(first, segment.from) &&
            instant < Math.min(before, segment.to)
          ) {
            found.set(instant, keyOfWall(wall, timeZone))
          }
        }
      }
    }
  }
  // A skipped local time runs at the change, and `matchSlot` knows which.
  for (const segment of touched) {
    if (segment.from < first || segment.from >= before) continue
    const match = matchSlot(expression, timeZone, new Date(segment.from))
    if (match) found.set(segment.from, match.key)
  }
  return [...found]
    .map(([at, key]) => ({ at, key }))
    .toSorted((a, b) => a.at - b.at)
}

// How far `nextSlots` looks, in days. A daily rule costs one short scan. The
// last step holds three leap days, so a rule of 29 February has its next
// three times.
const NEXT_HORIZONS = [2, 30, 366, 13 * 366]

/**
 * The slots with `from <= slot < before`, in order, one for each local time.
 * The second pass of a repeated local time is no slot of its own, also when
 * `from` is between the two passes.
 */
export function distinctSlots(
  expression: string,
  timeZone: string,
  from: number,
  before: number,
): LocalSlot[] {
  const passed = slotsInRange(expression, timeZone, from - DAY, from)
  const seen = new Set(passed.map((slot) => slot.key))
  return slotsInRange(expression, timeZone, from, before).filter((slot) => {
    if (seen.has(slot.key)) return false
    seen.add(slot.key)
    return true
  })
}

/**
 * The next `count` slots after `after`, in order, one for each local time.
 * Fewer than `count`, or none, when the rule has no more (30 February).
 */
export function nextSlots(
  expression: string,
  timeZone: string,
  after: number,
  count: number,
): LocalSlot[] {
  const from = Math.floor(after / MINUTE) * MINUTE + MINUTE
  let found: LocalSlot[] = []
  for (const days of NEXT_HORIZONS) {
    found = distinctSlots(expression, timeZone, from, from + days * DAY)
    if (found.length >= count) break
  }
  return found.slice(0, count)
}

/** The local day of an instant, as a count of days. */
export function localDay(timeZone: string, instant: number): number {
  return Math.floor(wallOf(timeZone, instant) / DAY)
}

/** The local time of a slot key, as a UTC time with the same digits. */
export function wallOfKey(key: string): number {
  return Date.parse(`${key.slice(0, 16)}Z`)
}

function minuteList(field: string): number[] {
  const cron = wallCron(`${field} * * * *`)
  const base = Date.UTC(2026, 0, 1)
  return Array.from({ length: 60 }, (_, index) => index).filter((minute) =>
    cron.match(new Date(base + minute * MINUTE)),
  )
}

function hourList(field: string): number[] {
  const cron = wallCron(`0 ${field} * * *`)
  const base = Date.UTC(2026, 0, 1)
  return Array.from({ length: 24 }, (_, index) => index).filter((hour) =>
    cron.match(new Date(base + hour * 60 * MINUTE)),
  )
}

function fieldsOf(expression: string): string[] {
  return expression.trim().split(/\s+/)
}
