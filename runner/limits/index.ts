// The plan limits of the Mac (more drivers spec, section 5.8). The runner
// keeps the latest windows of each provider in memory and in its store, so a
// restart does not lose them. `GET /v1/limits` serves them (`./read.ts`).
// Never log the windows: they describe the account of the owner.
import { planLimitStatusSchema } from "@jrnxf/tiller/chat/protocol"

import type {
  PlanLimitStatus,
  PlanLimitWindow,
  PlanLimits,
  RateLimitSampleEvent,
} from "@jrnxf/tiller/chat/protocol"

import type { PlanLimitRows, ReadWindow } from "../store/plan-limits"

const labels: Partial<Record<string, string>> = {
  five_hour: "5h",
  seven_day: "Week",
  seven_day_opus: "Opus week",
  seven_day_sonnet: "Sonnet week",
}

function labelOf(window: string) {
  return labels[window] ?? window
}

/** One window of a Codex rate limit snapshot (`RateLimitWindow`). */
export type CodexWindow = {
  usedPercent: number
  windowDurationMins: number | null
  resetsAt: number | null
}

/** The status that Codex does not give. Codex CLI offers a switch to
 * another model at 90% (spec section 2.2). */
function codexStatus(usedPercent: number): PlanLimitStatus {
  if (usedPercent >= 100) return "rejected"
  if (usedPercent >= 90) return "allowed_warning"
  return "allowed"
}

/**
 * A Codex window as a plan window, or null when it gives no length or no
 * reset time. The 300-minute window is `five_hour` and the 10080-minute
 * window is `seven_day`. A window of another length is named by its length.
 */
export function codexWindow(window: CodexWindow): PlanLimitWindow | null {
  const { usedPercent, windowDurationMins: minutes, resetsAt } = window
  if (minutes === null || resetsAt === null) return null
  const name =
    minutes === 300
      ? "five_hour"
      : minutes === 10_080
        ? "seven_day"
        : `${minutes}m`
  return {
    window: name,
    label: labelOf(name),
    utilization: usedPercent / 100,
    resetsAt,
    status: codexStatus(usedPercent),
  }
}

/** The windows of a Codex snapshot. A null window gives none. */
export function codexWindows(snapshot: {
  primary?: CodexWindow | null
  secondary?: CodexWindow | null
}): PlanLimitWindow[] {
  return [snapshot.primary, snapshot.secondary].flatMap((one) => {
    const window = one ? codexWindow(one) : null
    return window === null ? [] : [window]
  })
}

/**
 * A `rate_limit.sample` of the Claude stream as a plan window. Null when it
 * names no window, holds no value or no reset time, or has a status that
 * the plan limits do not know: for Claude the server decides the status.
 */
export function claudeWindow(
  sample: Omit<RateLimitSampleEvent, "type">,
): PlanLimitWindow | null {
  const { window, utilization, resetsAt } = sample
  const status = planLimitStatusSchema.safeParse(sample.status)
  if (!window || utilization === null || resetsAt === null || !status.success) {
    return null
  }
  return {
    window,
    label: labelOf(window),
    utilization,
    resetsAt,
    status: status.data,
  }
}

export type Limits = {
  /** Keeps each window by its name. A provider keeps the windows that the
   * reading does not name (a sparse update). */
  update(provider: string, windows: readonly PlanLimitWindow[]): void
  /** Sets all the windows of a provider (a full reading). With no window,
   * the provider has no reading. */
  replace(provider: string, windows: readonly PlanLimitWindow[]): void
  /** The providers with a window that did not reset yet. A window whose
   * reset time passed stays out, and a provider with no window left too. */
  list(): PlanLimits[]
  /**
   * Takes the windows of the store, and writes each later reading to it, so
   * the last numbers are there after a restart. A window with a newer reading
   * in memory keeps it. Gives the end of the writes, for the close of the
   * store.
   */
  keepIn(rows: PlanLimitRows): () => void
}

export function makeLimits(now: () => number = Date.now): Limits {
  const kept = new Map<string, Map<string, ReadWindow>>()
  let store: PlanLimitRows | null = null
  function keep(
    provider: string,
    windows: readonly PlanLimitWindow[],
    before: Iterable<[string, ReadWindow]>,
  ) {
    const at = Math.floor(now() / 1000)
    const next = new Map(before)
    for (const window of windows) next.set(window.window, { ...window, at })
    if (next.size === 0) kept.delete(provider)
    else kept.set(provider, next)
    store?.save(provider, [...next.values()])
  }
  return {
    update(provider, windows) {
      if (windows.length > 0) keep(provider, windows, kept.get(provider) ?? [])
    },
    replace(provider, windows) {
      keep(provider, windows, [])
    },
    list() {
      const seconds = now() / 1000
      return [...kept].flatMap(([provider, windows]) => {
        const open = [...windows.values()].filter(
          (window) => window.resetsAt > seconds,
        )
        if (open.length === 0) return []
        const at = Math.max(...open.map((window) => window.at))
        return [{ provider, windows: open, at }]
      })
    },
    keepIn(rows) {
      for (const { provider, windows } of rows.list()) {
        const next = new Map(windows.map((window) => [window.window, window]))
        for (const [name, window] of kept.get(provider) ?? []) {
          if (window.at >= (next.get(name)?.at ?? 0)) next.set(name, window)
        }
        kept.set(provider, next)
      }
      store = rows
      return () => {
        if (store === rows) store = null
      }
    },
  }
}

/** The limits of this runner. */
export const planLimits = makeLimits()
