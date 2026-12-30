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

/**
 * A key for an account, from what the agent says of it: the same account
 * gives the same key on each machine, and the key does not hold the name. The
 * runner keeps and serves only the key. The hash has no secret, so a person who
 * holds the key can hash an email that they guess and see if it is this one.
 * So give the key only to a device that is paired.
 */
export function accountKey(parts: readonly (string | null | undefined)[]) {
  return new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(parts.map((part) => part ?? null)))
    .digest("hex")
}

/**
 * The limits as one agent process reports them. It keeps its account to its
 * end, also after a sign-in with another account. So once a later process
 * named another account, each report of this one is out of date and is ignored.
 */
export type AgentLimits = {
  /** The process runs with this account (the key of `accountKey`), or with
   * one that it does not name (undefined). The windows of another account go. */
  signedIn(account: string | undefined): void
  /** The agent has no account, so it has no windows. */
  signedOut(): void
  /** Keeps each window by its name. The windows that the reading does not
   * name (a sparse update) stay, when they are of the same account. */
  update(windows: readonly PlanLimitWindow[]): void
  /** Sets all the windows (a full reading). With no window, the provider has
   * no reading. */
  replace(windows: readonly PlanLimitWindow[]): void
}

export type Limits = {
  /** A new process of the agent of this provider. Call it as the process
   * starts: the order of the calls says which process is the later one. */
  agent(provider: string): AgentLimits
  /**
   * The providers with a window that did not reset yet. A window whose
   * reset time passed stays out, and a provider with no window left too. A
   * window of the store can be of an account that signed out since. Until the
   * agent names its account, a reached one is only a warning: it does not say
   * that the limit stops a turn.
   */
  list(): PlanLimits[]
  /**
   * Takes the windows of the store, and writes each later reading to it, so
   * the last numbers are there after a restart. A window with a newer reading
   * in memory keeps it. Gives the end of the writes, for the close of the
   * store.
   */
  keepIn(rows: PlanLimitRows): () => void
}

/**
 * The age that a stored reading of a later time than now gets: the clock went
 * back since, so the age is not known. The app shows it as old (15m).
 */
const UNKNOWN_AGE_S = 15 * 60

type Kept = {
  account: string | undefined
  windows: Map<string, ReadWindow>
  /** The windows of the store whose account no agent confirmed yet. */
  unsure: Set<string>
}

export function makeLimits(now: () => number = Date.now): Limits {
  const kept = new Map<string, Kept>()
  /**
   * The account of now of each provider, with the latest process that named
   * it. The account is null when the agent is signed out.
   */
  const signed = new Map<
    string,
    { account: string | null | undefined; start: number }
  >()
  let starts = 0
  let store: PlanLimitRows | null = null
  /** The last save failed, and the log says so: one line for each fault. */
  let saveFailed = false
  function set(provider: string, next: Kept) {
    if (next.windows.size === 0) kept.delete(provider)
    else kept.set(provider, next)
    save(provider, next)
  }
  // A driver calls this in the middle of a turn. A store that takes no write
  // (a full disk) costs only the copy for the next start, never the turn.
  function save(provider: string, { account, windows }: Kept) {
    try {
      store?.save(provider, account, [...windows.values()])
      saveFailed = false
    } catch (error) {
      if (saveFailed) return
      saveFailed = true
      console.error("The plan limits could not go to the store.", error)
    }
  }
  function read(
    windows: readonly PlanLimitWindow[],
    account: string | undefined,
    before?: Kept,
  ): Kept {
    const at = Math.floor(now() / 1000)
    const next = new Map(before?.windows)
    const unsure = new Set(before?.unsure)
    for (const window of windows) {
      next.set(window.window, { ...window, at })
      unsure.delete(window.window)
    }
    return { account, windows: next, unsure }
  }
  /**
   * Takes the account of a process as the one of now. False when a later
   * process named another one.
   */
  function claim(
    provider: string,
    account: string | null | undefined,
    start: number,
  ): boolean {
    const last = signed.get(provider)
    if (last !== undefined && start < last.start) {
      return last.account === account
    }
    signed.set(provider, { account, start })
    return true
  }
  /** Drops the windows of another account, and confirms those of this one. */
  function confirm(provider: string, account: string | undefined) {
    const held = kept.get(provider)
    if (held === undefined) return
    if (held.account !== account) {
      set(provider, { account, windows: new Map(), unsure: new Set() })
    } else if (account !== undefined) held.unsure.clear()
  }
  return {
    agent(provider) {
      starts += 1
      const start = starts
      let account: string | undefined
      return {
        signedIn(named) {
          account = named
          if (claim(provider, account, start)) confirm(provider, account)
        },
        signedOut() {
          if (claim(provider, null, start) && kept.has(provider))
            set(provider, read([], undefined))
        },
        update(windows) {
          if (windows.length === 0 || !claim(provider, account, start)) return
          confirm(provider, account)
          set(provider, read(windows, account, kept.get(provider)))
        },
        replace(windows) {
          if (claim(provider, account, start))
            set(provider, read(windows, account))
        },
      }
    },
    list() {
      const seconds = now() / 1000
      return [...kept].flatMap(([provider, { account, windows, unsure }]) => {
        const open = [...windows.values()]
          .filter((window) => window.resetsAt > seconds)
          .map((window) =>
            window.status === "rejected" && unsure.has(window.window)
              ? { ...window, status: "allowed_warning" as const }
              : window,
          )
        if (open.length === 0) return []
        const at = Math.max(...open.map((window) => window.at))
        return [
          {
            provider,
            ...(account === undefined ? {} : { account }),
            windows: open,
            at,
          },
        ]
      })
    },
    keepIn(rows) {
      for (const { provider, account, windows } of rows.list()) {
        const held = kept.get(provider)
        if (held !== undefined && held.account !== account) continue
        const seconds = Math.floor(now() / 1000)
        const next = new Map(
          windows.map((window) => [
            window.window,
            window.at > seconds
              ? { ...window, at: seconds - UNKNOWN_AGE_S }
              : window,
          ]),
        )
        const unsure = new Set(next.keys())
        for (const [name, window] of held?.windows ?? []) {
          if (window.at < (next.get(name)?.at ?? 0)) continue
          next.set(name, window)
          if (held?.unsure.has(name) !== true) unsure.delete(name)
        }
        kept.set(provider, { account, windows: next, unsure })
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
