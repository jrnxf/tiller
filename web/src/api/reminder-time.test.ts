import { reminderTime } from "@shared/thread/reminder-time"
import { expect, test } from "bun:test"

const MINUTE = 60_000

test("a reminder line for a late runner shows only the late time", () => {
  const due = new Date(2027, 0, 5, 9, 0).getTime()
  const line = { dueAt: due, shownAt: due + 37 * MINUTE }
  const clock = (at: number) =>
    new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  const both = `${clock(due)}, shown ${clock(line.shownAt)}`

  expect(reminderTime(line, line.shownAt)).toBe(`due ${both}`)
  // Two lines of a daily reminder differ.
  const later = reminderTime(line, due + 3 * 24 * 60 * MINUTE)
  expect(later).toEndWith(both)
  expect(later).not.toBe(`due ${both}`)
})
