import { describe, expect, test } from "bun:test"

import {
  diskState,
  formatBytes,
  sparkline,
  uptimeLine,
  uptimeWords,
} from "./machine-view"

import type { ApiMachineSample } from "@platform/http/api-types"

const GIB = 1024 ** 3
const MIB = 1024 ** 2

describe("formatBytes", () => {
  test("a unit starts at its boundary, with one decimal under 10", () => {
    expect(formatBytes(0)).toBe("0 KiB")
    expect(formatBytes(MIB)).toBe("1.0 MiB")
    expect(formatBytes(GIB - 1)).not.toContain("GiB")
    expect(formatBytes(GIB)).toBe("1.0 GiB")
    expect(formatBytes(46.4 * GIB)).toBe("46 GiB")
    expect(formatBytes(3726 * GIB)).toBe("3.6 TiB")
  })
})

describe("uptimeWords", () => {
  test("says the two largest units, from each boundary", () => {
    expect(uptimeWords(59)).toBe("59s")
    expect(uptimeWords(60)).toBe("1m")
    expect(uptimeWords(3600)).toBe("1h")
    expect(uptimeWords(2 * 86_400 + 3 * 3600 + 59)).toBe("2d 3h")
  })
})

describe("diskState", () => {
  test("a disk under 10 percent free is low", () => {
    expect(diskState({ totalBytes: 100, freeBytes: 9 })).toEqual({
      percent: 9,
      low: true,
    })
    expect(diskState({ totalBytes: 100, freeBytes: 10 }).low).toBe(false)
  })
})

function sample(minute: number, over: Partial<ApiMachineSample> = {}) {
  return {
    at: new Date(Date.UTC(2026, 10, 28, 12, minute)).toISOString(),
    load1: 1,
    freeMemoryBytes: 8 * GIB,
    diskFreeBytes: null,
    dbBytes: null,
    ...over,
  } satisfies ApiMachineSample
}

describe("sparkline", () => {
  const end = Date.UTC(2026, 10, 28, 13, 0)
  const windowMs = 60 * 60_000
  const span = { endMs: end, windowMs }

  test("one point for each part of the window, in a 100 by 40 box", () => {
    const path = sparkline(
      [
        sample(0, { load1: 0 }),
        sample(30, { load1: 2 }),
        sample(60, { load1: 1 }),
      ],
      (s) => s.load1,
      { ...span, buckets: 3, zero: true },
    )
    // The parts stand from left to right. The line keeps 4 from each edge.
    expect(path.line).toBe("M0.0 36.0L50.0 4.0L100.0 20.0")
  })

  test("many samples that jump give a calm line, not a comb", () => {
    // 5 minutes apart, low and high in turn: each part keeps its peak.
    const samples = Array.from({ length: 13 }, (_, i) =>
      sample(i * 5, { load1: i % 2 ? 2 : 0.2 }),
    )
    const path = sparkline(samples, (s) => s.load1, {
      ...span,
      buckets: 4,
      zero: true,
    })
    expect(path.line).toBe("M0.0 4.0L33.3 4.0L66.7 4.0L100.0 4.0")
    // A part keeps its highest sample, or its lowest when it is told to.
    const two = [
      sample(0, { load1: 1 }),
      sample(10, { load1: 3 }),
      sample(40, { load1: 2 }),
      sample(50, { load1: 0.5 }),
    ]
    const options = { ...span, buckets: 2, zero: true }
    expect(sparkline(two, (s) => s.load1, options).line).toBe(
      "M0.0 4.0L100.0 14.7",
    )
    expect(
      sparkline(two, (s) => s.load1, { ...options, keep: "min" }).line,
    ).toBe("M0.0 4.0L100.0 20.0")
  })

  test("a short history stays at the right", () => {
    const path = sparkline([sample(50), sample(55)], (s) => s.load1, {
      ...span,
      buckets: 4,
      zero: true,
    })
    // One part is a dot: a line to its own place.
    expect(path.line).toBe("M100.0 4.0L100.0 4.0")
  })

  test("a series scales into the box by its own range, or by its baseline", () => {
    const flat = sparkline([sample(0), sample(59)], (s) => s.load1, {
      ...span,
      buckets: 2,
    })
    expect(flat.line).toBe("M0.0 20.0L100.0 20.0")
    // With a zero baseline, a series of zeros is a line at the bottom.
    const zeros = sparkline(
      [sample(0, { load1: 0 }), sample(59, { load1: 0 })],
      (s) => s.load1,
      { ...span, buckets: 2, zero: true },
    )
    expect(zeros.line).toBe("M0.0 36.0L100.0 36.0")
    // A trend that changes by under a tenth stays near the middle.
    const memory = (second: number) =>
      sparkline(
        [
          sample(0, { freeMemoryBytes: 100 }),
          sample(59, { freeMemoryBytes: second }),
        ],
        (s) => s.freeMemoryBytes,
        { ...span, buckets: 2 },
      ).line
    expect(memory(101)).toBe("M0.0 21.6L100.0 18.4")
    // A change over a tenth takes the whole box.
    expect(memory(50)).toBe("M0.0 4.0L100.0 36.0")
    // An amount under its least top stays low.
    const low = sparkline(
      [sample(0, { load1: 0.5 }), sample(59, { load1: 0.5 })],
      (s) => s.load1,
      { ...span, buckets: 2, zero: true, top: 1 },
    )
    expect(low.line).toBe("M0.0 20.0L100.0 20.0")
  })

  test("a part with no sample, or with no value, breaks the line", () => {
    const path = sparkline(
      [sample(0), sample(10), sample(40), sample(50)],
      (s) => s.load1,
      { ...span, buckets: 6 },
    )
    expect(path.line).toBe("M0.0 20.0L20.0 20.0M80.0 20.0L100.0 20.0")
    const nulls = sparkline(
      [
        sample(0, { diskFreeBytes: 3 }),
        sample(25, { diskFreeBytes: null }),
        sample(50, { diskFreeBytes: 3 }),
      ],
      (s) => s.diskFreeBytes,
      { ...span, buckets: 3 },
    )
    expect(nulls.line.match(/M/g)?.length).toBe(2)
    // No sample gives no path.
    expect(sparkline([], () => 1, { ...span, buckets: 4 })).toEqual({
      line: "",
      area: "",
    })
  })
})

describe("uptimeLine", () => {
  const start = Date.UTC(2026, 10, 28, 12, 0)
  const span = {
    endMs: start + 60 * 60_000,
    windowMs: 60 * 60_000,
    gapMs: 7.5 * 60_000,
  }
  const minute = (n: number) => start + n * 60_000
  const each5 = (from: number, to: number) =>
    Array.from({ length: (to - from) / 5 + 1 }, (_, i) => sample(from + i * 5))
  const longAgo = start - 9 * 86_400_000

  test("the line drops from the last sample to the start of the service", () => {
    const samples = [...each5(0, 10), ...each5(40, 60)]
    expect(uptimeLine(samples, { ...span, startedAtMs: minute(38) })).toBe(
      "M0.0 8L16.7 8L19.7 32L60.3 32L63.3 8L100.0 8",
    )
    // With no start in the window, the gap in the samples is the stop.
    expect(uptimeLine(samples, { ...span, startedAtMs: longAgo })).toBe(
      "M0.0 8L16.7 8L19.7 32L63.7 32L66.7 8L100.0 8",
    )
    // No stop is one flat line in the middle.
    expect(uptimeLine(each5(0, 60), { ...span, startedAtMs: longAgo })).toBe(
      "M0.0 20L100.0 20",
    )
    // A start after the last sample ends the stop.
    expect(uptimeLine(each5(0, 30), { ...span, startedAtMs: minute(50) })).toBe(
      "M0.0 8L50.0 8L53.0 32L80.3 32L83.3 8L100.0 8",
    )
    // The time before the first start has no line.
    expect(
      uptimeLine(each5(30, 60), { ...span, startedAtMs: minute(28) }),
    ).toBe("M46.7 20L100.0 20")
    expect(uptimeLine([], { ...span, startedAtMs: minute(45) })).toBe(
      "M75.0 20L100.0 20",
    )
    // No sample and no start in the window give no line.
    expect(uptimeLine([], { ...span, startedAtMs: longAgo })).toBe("")
  })

  test("a restart with no hole in the samples still shows as a dip", () => {
    expect(uptimeLine(each5(0, 60), { ...span, startedAtMs: minute(32) })).toBe(
      "M0.0 8L47.7 8L50.7 32L52.7 32L55.7 8L100.0 8",
    )
  })
})
