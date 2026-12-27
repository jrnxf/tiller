// What the Machine screen shows, from GET /api/machine: sizes in words and
// the shapes of the 24 h sparklines. A measured value (load, memory, disk,
// database) is a line. The uptime is a line that drops where the service did
// not run. The numbers of a Mac on the hub come from the last `machine` frame
// of its runner.

import { formatDuration } from "@jrnxf/tiller/chat/client"

import type { LineMachine } from "@jrnxf/tiller/chat/protocol"
import type {
  ApiMachineSample,
  MachineResponse,
} from "@platform/http/api-types"

/** A size in words: "3.6 TiB", "5.1 GiB", "184 MiB". */
export function formatBytes(bytes: number): string {
  const units = [
    ["TiB", 1024 ** 4],
    ["GiB", 1024 ** 3],
    ["MiB", 1024 ** 2],
  ] as const
  for (const [name, size] of units) {
    if (bytes >= size) {
      const value = bytes / size
      return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${name}`
    }
  }
  return `${Math.round(bytes / 1024)} KiB`
}

/** The two largest units: "4h 17m", "2d 3h", "12m", "40s". */
export function uptimeWords(seconds: number): string {
  return formatDuration(Math.floor(seconds))
}

/** How old the data is: "4s ago", "2m ago". */
export function agoWords(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return seconds < 60 ? `${seconds}s ago` : `${Math.floor(seconds / 60)}m ago`
}

/** The free share of the disk. Under 10 percent free the disk is low. */
export function diskState(disk: NonNullable<MachineResponse["disk"]>) {
  const percent = Math.round((disk.freeBytes / disk.totalBytes) * 100)
  return { percent, low: percent < 10 }
}

type Window = {
  /** The end of the window, in ms. The start is `windowMs` before it. */
  endMs: number
  windowMs: number
}

type SparkOptions = Window & {
  /** The window has this many equal parts. Each part is one point. */
  buckets: number
  /**
   * The sample that stands for a part: the highest, or the lowest for a
   * value that is bad when low, such as the free memory. A peak stays in the
   * line, and the noise between two peaks does not.
   */
  keep?: "max" | "min"
  /**
   * Count the zero as the bottom of the box, for an amount such as the load.
   * Without it the box holds the lowest and the highest value, for a trend.
   */
  zero?: boolean
  /** The least value at the top of the box, for an amount. */
  top?: number
}

const f = (n: number) => n.toFixed(1)

/** The share of the highest value that a trend spans at least. */
const LEAST_SPAN = 0.1

/** The samples of the window by part: one value for a part, or null. */
function byPart(
  samples: ApiMachineSample[],
  pick: (sample: ApiMachineSample) => number | null,
  { endMs, windowMs, buckets }: Window & { buckets: number },
  keep: "max" | "min",
): (number | null)[] {
  const start = endMs - windowMs
  const parts: (number | null)[] = Array.from({ length: buckets }, () => null)
  for (const sample of samples) {
    const at = Date.parse(sample.at)
    const value = pick(sample)
    if (value === null || at < start || at > endMs) continue
    const index = Math.min(
      buckets - 1,
      Math.floor(((at - start) / windowMs) * buckets),
    )
    const before = parts[index] ?? null
    parts[index] =
      before === null
        ? value
        : keep === "max"
          ? Math.max(before, value)
          : Math.min(before, value)
  }
  return parts
}

/**
 * The line and the area of a sparkline in a 100 by 40 box. The window has
 * `buckets` parts, and each part with a sample is one point, so a noisy
 * series still reads as a line. A part stands at its time, so a short history
 * stays at the right. A part with no sample breaks the line: the service did
 * not run then. A trend that changes by less than a tenth stays near the
 * middle, so noise does not look like a swing.
 */
export function sparkline(
  samples: ApiMachineSample[],
  pick: (sample: ApiMachineSample) => number | null,
  { keep = "max", zero = false, top = 0, ...span }: SparkOptions,
): { line: string; area: string } {
  const parts = byPart(samples, pick, span, keep)
  const values = parts.flatMap((value) => (value === null ? [] : [value]))
  if (values.length === 0) return { line: "", area: "" }
  let min = zero ? 0 : Math.min(...values)
  let max = zero ? Math.max(top, ...values) : Math.max(...values)
  if (!zero) {
    const least = Math.abs(max) * LEAST_SPAN
    if (max - min < least) {
      const middle = (max + min) / 2
      min = middle - least / 2
      max = middle + least / 2
    }
  }
  // The line keeps 4 from the top and the bottom, so its stroke has room. A
  // flat series with no zero baseline stands in the middle. With the baseline
  // it is all zeros, and it stands at the bottom, at its true place.
  const flat = zero ? 36 : 20
  const y = (value: number) =>
    max === min ? flat : 36 - ((value - min) / (max - min)) * 32
  const x = (index: number) =>
    span.buckets === 1 ? 100 : (index / (span.buckets - 1)) * 100

  const pieces: { x: number; y: number }[][] = []
  for (const [index, value] of parts.entries()) {
    if (value === null) continue
    if (index === 0 || parts[index - 1] === null) pieces.push([])
    pieces.at(-1)?.push({ x: x(index), y: y(value) })
  }
  const line = pieces
    .map((piece) => {
      const first = piece[0]
      // One part between two holes is a dot: a line to its own place.
      const drawn = piece.length === 1 && first ? [first, first] : piece
      return drawn
        .map((p, i) => `${i === 0 ? "M" : "L"}${f(p.x)} ${f(p.y)}`)
        .join("")
    })
    .join("")
  const area = pieces
    .map((piece) => {
      const first = piece[0]
      const end = piece.at(-1)
      if (!first || !end) return ""
      return `M${f(first.x)} 40.0${piece.map((p) => `L${f(p.x)} ${f(p.y)}`).join("")}L${f(end.x)} 40.0Z`
    })
    .join("")
  return { line, area }
}

/** The heights of the uptime line in the 40 high box, and its least dip. */
const UP = 8
const DOWN = 32
const LEAST_DIP = 8
const SLOPE = 3
/** The height of an uptime with no stop: the middle, as each flat line. */
const LEVEL = 20

/**
 * The uptime as a line in a 100 by 40 box. The line is high while the service
 * ran and it drops while the service was down. With no stop it is one flat
 * line. The service writes a sample
 * only while it runs, so a gap over `gapMs` between two samples is a stop.
 * The start of the service is a stop too, also when it was too short for a
 * gap. A short stop still shows as a dip of `LEAST_DIP`. The time before the
 * first sample has no line: nobody knows it.
 */
export function uptimeLine(
  samples: ApiMachineSample[],
  {
    endMs,
    windowMs,
    gapMs,
    startedAtMs,
  }: Window & { gapMs: number; startedAtMs: number },
): string {
  const start = endMs - windowMs
  const times = samples
    .map((sample) => Date.parse(sample.at))
    .filter((at) => at >= start && at <= endMs)
  // The stretches in which the service ran, as [from, to] in ms.
  const runs: [number, number][] = []
  for (const at of times) {
    const run = runs.at(-1)
    // The service started between the sample before and this one.
    const started =
      startedAtMs <= at && (run ? run[1] < startedAtMs : start <= startedAtMs)
    if (run === undefined || started || at - run[1] > gapMs) {
      runs.push([started ? startedAtMs : at, at])
    } else {
      run[1] = at
    }
  }
  const last = runs.at(-1)
  if (last === undefined) {
    if (startedAtMs < start || startedAtMs > endMs) return ""
    runs.push([startedAtMs, endMs])
  } else if (startedAtMs > last[1] && startedAtMs <= endMs) {
    // The service started after its last sample.
    runs.push([startedAtMs, endMs])
  } else {
    // The service answers now, so it runs up to the end of the window.
    last[1] = endMs
  }

  const x = (at: number) => ((at - start) / windowMs) * 100
  const only = runs.length === 1 ? runs[0] : undefined
  if (only) return `M${f(x(only[0]))} ${LEVEL}L${f(x(only[1]))} ${LEVEL}`
  let path = ""
  // Where the line stands high after the run before.
  let end: number | null = null
  for (const [from, to] of runs) {
    let left = x(from)
    if (end === null) {
      path = `M${f(left)} ${UP}`
    } else {
      // The stop from `end` to `left`, at least LEAST_DIP wide.
      let down = end
      if (left - down < LEAST_DIP) {
        const middle = Math.min(
          100 - LEAST_DIP / 2,
          Math.max(LEAST_DIP / 2, (down + left) / 2),
        )
        down = middle - LEAST_DIP / 2
        left = middle + LEAST_DIP / 2
      }
      const slope = Math.min(SLOPE, (left - down) / 2)
      path += `L${f(down)} ${UP}L${f(down + slope)} ${DOWN}L${f(left - slope)} ${DOWN}L${f(left)} ${UP}`
    }
    end = Math.max(left, x(to))
  }
  return end === null ? "" : `${path}L${f(end)} ${UP}`
}

/** One cell of the numbers of a machine card. */
export type MachineCell = {
  label: string
  value: string
  title?: string
  low?: boolean
}

const NOT_SENT = "This Mac has sent no numbers yet."

/**
 * The numbers of a Mac on the hub, from the last `machine` frame of its
 * runner (hub copy spec 5.12). They are live numbers, so a closed line
 * shows a dash in each cell, as a runner list shows a last-seen age and no
 * old numbers: the card head gives "Last heard 2m ago". With no frame, each
 * cell is a dash too.
 */
export function hubMachineCells(
  machine: LineMachine | null,
  open: boolean,
): MachineCell[] {
  if (machine === null || !open) {
    const title = open ? NOT_SENT : "This Mac is offline."
    return ["Live turns", "CPU", "Memory", "Disk"].map((label) => ({
      label,
      value: "—",
      title,
    }))
  }
  const { used, total } = machine.memory
  return [
    { label: "Live turns", value: String(machine.turns) },
    {
      label: "CPU",
      value: `${Math.round(machine.cpu * 100)}%`,
      title: "The share of all the cores in use",
    },
    total > 0
      ? {
          label: "Memory",
          value: `${Math.round((used / total) * 100)}%`,
          title: `${formatBytes(Math.max(0, total - used))} free of ${formatBytes(total)}`,
        }
      : { label: "Memory", value: "—", title: NOT_SENT },
    { label: "Disk", value: `${formatBytes(machine.disk.free)} free` },
  ]
}

/** "1 message waits", "2 messages wait". */
export function waitingWords(count: number): string {
  return count === 1 ? "1 message waits" : `${count} messages wait`
}

/**
 * True while the runner speaks a lower version than the highest of the hub:
 * its card shows "Update this Mac" (hub copy spec 5.4). A hub that names no
 * version asks for no update.
 */
export function needsUpdate(
  runner: { version: number },
  hubVersion: number | undefined,
): boolean {
  return hubVersion !== undefined && runner.version < hubVersion
}
