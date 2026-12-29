import { expect, test } from "bun:test"

import { familyScale, type Span } from "./family-scale"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const now = 1_800_000_000_000

const scaleOf = (span: number, parent: Partial<Span> = {}) =>
  familyScale({
    parent: { startedAt: now - span, endedAt: null, ...parent },
    parts: [{ startedAt: now - span, endedAt: null }],
    now,
    width: 600,
    most: 8,
  })

test("the bar of a parent older than the axis starts at 0 and stays inside", () => {
  const parent = { startedAt: now - 72 * HOUR, endedAt: null }

  expect(scaleOf(HOUR, parent).bar(parent)).toEqual({ left: 0, width: 600 })
})

test("a span of minutes, hours, days or months has 8 ticks or fewer", () => {
  const counts = [20 * MINUTE, 5 * HOUR, 72 * HOUR, 2000 * HOUR].map(
    (span) => scaleOf(span).ticks.length,
  )

  expect(counts.every((count) => count >= 2 && count <= 8)).toBe(true)
})

test("a subagent of 2 seconds in 5 hours has a bar inside the chart", () => {
  const { bar } = scaleOf(5 * HOUR)
  const short = { startedAt: now - HOUR, endedAt: now - HOUR + 2000 }
  const last = { startedAt: now - 1000, endedAt: null }

  expect(bar(short)?.width).toBe(3)
  expect(bar(last)).toEqual({ left: 597, width: 3 })
})

// Bug: a child with no entry kept the axis of a finished family at now.
test("a part with no start does not keep the axis at now", () => {
  const over = { startedAt: now - 2 * HOUR, endedAt: now - HOUR }
  const { live, bar } = familyScale({
    parent: over,
    parts: [over, { startedAt: null, endedAt: null }],
    now,
    width: 600,
    most: 8,
  })

  expect(live).toBe(false)
  expect(bar(over)).toEqual({ left: 0, width: 600 })
})
