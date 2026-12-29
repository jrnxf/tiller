// The scale of the Timeline view of a thread (thread family spec 5.4): the
// span of the axis, its ticks, and the place of each bar, in px.
import { formatDuration } from "@jrnxf/tiller/chat/client"

/** The times of a part. A null end goes on, a null start has no bar. */
export type Span = { startedAt: number | null; endedAt: number | null }

export type FamilyScale = {
  ticks: readonly { left: number; label: string }[]
  /** The end of the axis is now, because a part of the family works. */
  live: boolean
  bar: (span: Span) => { left: number; width: number } | null
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const STEPS = [
  MINUTE,
  5 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
]
/** A shorter bar has nothing to see. */
const LEAST = 3

/** The smallest step with `most` ticks or fewer, the one at 0 too. */
function stepOf(span: number, most: number): number {
  const fits = (step: number) => Math.floor(span / step) < most
  const step = STEPS.find(fits)
  if (step !== undefined) return step
  let days = 2 * DAY
  while (!fits(days)) days *= 2
  return days
}

export function familyScale({
  parent,
  parts,
  now,
  width,
  most,
}: {
  /** Its bar is cut to the axis: it can be days older than the rest. */
  parent: Span
  /** The child threads and the subagents. The axis starts at the first. */
  parts: readonly Span[]
  now: number
  width: number
  /** The most ticks. */
  most: number
}): FamilyScale {
  // A thread with no entry has no start and no end, and it does not work.
  const spans = [parent, ...parts].filter(({ startedAt }) => startedAt !== null)
  const live = spans.some(({ endedAt }) => endedAt === null)
  const starts = parts.flatMap(({ startedAt }) => startedAt ?? [])
  const start = Math.min(...(starts.length > 0 ? starts : [now]))
  const end = live
    ? now
    : Math.max(start, ...spans.map(({ endedAt }) => endedAt ?? now))
  const span = Math.max(1000, end - start)
  const at = (time: number) =>
    Math.min(1, Math.max(0, (time - start) / span)) * width
  const step = stepOf(span, most)
  return {
    live,
    ticks: Array.from({ length: Math.floor(span / step) + 1 }, (_, index) => ({
      left: at(start + index * step),
      label: index === 0 ? "0" : formatDuration((index * step) / 1000),
    })),
    bar: ({ startedAt, endedAt }) => {
      if (startedAt === null) return null
      const left = Math.min(at(startedAt), Math.max(0, width - LEAST))
      return { left, width: Math.max(LEAST, at(endedAt ?? now) - left) }
    },
  }
}
