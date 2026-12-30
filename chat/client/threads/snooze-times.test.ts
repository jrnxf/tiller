import { afterEach, expect, test } from "bun:test"

import { snoozeTimes } from "./snooze-times"

const zone = process.env.TZ
afterEach(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

/** The choices at a local time of New York, as local times. */
function at(local: string): string[] {
  process.env.TZ = "America/New_York"
  return snoozeTimes(new Date(local).getTime()).map(({ id, at: wake }) => {
    const date = new Date(wake)
    const pad = (n: number) => String(n).padStart(2, "0")
    return `${id} ${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  })
}

// "I snoozed until Monday, and the thread came back on another day or hour."
test("a snooze wakes at its hour of the calendar, and no choice is past or there twice", () => {
  // A Wednesday.
  expect(at("2026-12-30T08:20:00")).toEqual([
    "hour 12-30 09:20",
    "evening 12-30 18:00",
    "tomorrow 12-31 09:00",
    "next-week 01-04 09:00",
  ])
  // The evening starts: its row goes.
  expect(at("2026-12-30T18:00:00")).toEqual([
    "hour 12-30 19:00",
    "tomorrow 12-31 09:00",
    "next-week 01-04 09:00",
  ])
  // On a Monday, the next week is 7 days away, not this day.
  expect(at("2026-12-28T08:00:00").at(-1)).toBe("next-week 01-04 09:00")
  // On a Sunday, tomorrow and next week are one row.
  expect(at("2027-01-03T20:00:00")).toEqual([
    "hour 01-03 21:00",
    "tomorrow 01-04 09:00",
  ])
  // The clock goes forward at 2:00 on Sunday, March 14.
  expect(at("2027-03-13T12:00:00").slice(2)).toEqual([
    "tomorrow 03-14 09:00",
    "next-week 03-15 09:00",
  ])
  expect(at("2027-03-14T01:30:00")[0]).toBe("hour 03-14 03:30")
})
