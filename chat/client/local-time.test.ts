import { expect, test } from "bun:test"

import { resetLabel, resetWords } from "./local-time"

// The bug: "Resets Wed 01:58", read on a Wednesday, does not say which one.
test("a reset time names the date when its weekday can be another day", () => {
  // Wed 30 Dec 2026, 9:00 in the zone of the test.
  const from = new Date(2026, 11, 30, 9, 0).getTime()
  const on = (day: number, hour: number) =>
    resetWords(new Date(2026, 11, day, hour, 58).getTime(), from)
  expect([on(30, 11), on(31, 8), on(31, 13), on(35, 13), on(37, 1)]).toEqual([
    "Resets in 2h 58m",
    "Resets in 23h 58m",
    "Resets tomorrow at 1:58 PM",
    "Resets Mon 1:58 PM",
    "Resets Wed, Jan 6, 2027, 1:58 AM",
  ])
})

// The bug: the owner label takes the zone of the device of the owner, and the
// day was that of the runner.
test("a reset time has the day and the hour of the zone that it gets", () => {
  // Sun 20 Dec 2026, 22:00 in UTC: Monday 7:00 in Tokyo.
  const now = Date.UTC(2026, 11, 20, 22)
  const at = Date.UTC(2026, 11, 21, 16)
  expect(resetLabel(at, now, "UTC")).toBe("tomorrow at 4:00 PM")
  expect(resetLabel(at, now, "Asia/Tokyo")).toBe("tomorrow at 1:00 AM")
  expect(resetLabel(at, now, "America/New_York")).toBe("tomorrow at 11:00 AM")
  expect(resetLabel(at, at, "Asia/Tokyo")).toBe("1:00 AM")
})
