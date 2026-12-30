// What the app shows of the plan limits (more drivers spec 5.8): the quota of
// the sidebar foot, the meters of Usage, the usage line of the phone and the
// limit line of the composer. The shell reads `GET /v1/limits` of its runner.
// Another device reads those of each machine at its door.
import {
  providerLabelOf,
  resetLabel,
  resetWords,
  shortAge,
} from "@jrnxf/tiller/chat/client"

import type {
  PlanLimits,
  PlanLimitWindow,
  ProviderInfo,
} from "@jrnxf/tiller/chat/protocol"

const NO_LIMITS: readonly PlanLimits[] = []

/**
 * A window of a reading. `online` is there only for one of another machine:
 * false when that machine does not answer now.
 */
type ReadingWindow = PlanLimitWindow & { online?: boolean }

/** The limits of one provider. */
export type LimitsReading = PlanLimits & {
  windows: ReadingWindow[]
}

/**
 * From this age, a reading shows its age also while its machine answers. The
 * runner asks Codex again after 10m, and the app reads each half minute, so a
 * younger one is current. The runner keeps its readings over a restart, and
 * Claude gives a new one only with a turn, so each can be hours old.
 */
const OLD_READING_MS = 15 * 60_000

/** A reading of another machine can be this far ahead: two clocks differ. */
const CLOCK_SLACK_MS = 60_000

/**
 * The age of a reading, in ms. A reading of a later time than now comes from a
 * clock that is wrong or went back. Its age is not known, so it gets the least
 * age of an old one.
 */
function ageOf(at: number, nowMs: number): number {
  const passed = nowMs - at * 1000
  return passed < -CLOCK_SLACK_MS ? OLD_READING_MS : passed
}

/**
 * True when `a` is newer than `b`. The later time wins between two that are
 * both of the future: then the clock of this device can be the wrong one.
 */
function isNewer(a: number, b: number, nowMs: number): boolean {
  const older = ageOf(b, nowMs) - ageOf(a, nowMs)
  return older === 0 ? a > b : older > 0
}

/** The time of the newest window of a reading. */
function newestAt(reading: LimitsReading, nowMs: number): number {
  const [first = reading.at, ...rest] = reading.windows.map(
    (window) => window.at ?? reading.at,
  )
  return rest.reduce(
    (held, at) => (isNewer(at, held, nowMs) ? at : held),
    first,
  )
}

/** The windows of two readings of one account, each one the newest. */
function newestWindows(
  a: LimitsReading,
  b: LimitsReading,
  nowMs: number,
): LimitsReading {
  const windows = new Map<string, ReadingWindow & { at: number }>()
  for (const reading of [a, b]) {
    for (const window of reading.windows) {
      const at = window.at ?? reading.at
      const held = windows.get(window.window)
      if (held === undefined || isNewer(at, held.at, nowMs))
        windows.set(window.window, { ...window, at })
    }
  }
  const newest = { ...a, windows: [...windows.values()] }
  return { ...newest, at: newestAt(newest, nowMs) }
}

/**
 * The limits of each provider, from the readings of all machines. The plan is
 * of an account and not of a machine, so the machines of one account give the
 * newest reading of each window. The windows of two accounts never mix: the
 * account with the newest reading shows. A machine that does not name its
 * account counts as an account of its own.
 */
export function newestLimits(
  readings: readonly LimitsReading[],
  nowMs: number,
): LimitsReading[] {
  const accounts: LimitsReading[] = []
  for (const reading of readings) {
    const same = accounts.findIndex(
      ({ provider, account }) =>
        provider === reading.provider &&
        account !== undefined &&
        account === reading.account,
    )
    const held = accounts[same]
    if (held === undefined) accounts.push(reading)
    else accounts[same] = newestWindows(held, reading, nowMs)
  }
  const newest = new Map<string, LimitsReading>()
  for (const reading of accounts) {
    const held = newest.get(reading.provider)
    if (
      held === undefined ||
      isNewer(newestAt(reading, nowMs), newestAt(held, nowMs), nowMs)
    )
      newest.set(reading.provider, reading)
  }
  return [...newest.values()]
}

/**
 * "3h ago" for a window that is not live: its machine is offline, or gave no
 * new reading of it for a while. Null for a live one.
 */
function readingAge(
  reading: LimitsReading,
  window: ReadingWindow,
  nowMs: number,
): string | null {
  const age = Math.max(0, ageOf(window.at ?? reading.at, nowMs))
  if (window.online !== false && age < OLD_READING_MS) return null
  return `${shortAge(age)} ago`
}

/** A read of the limits, as TanStack Query keeps it. */
type LimitsQuery = {
  data: readonly LimitsReading[] | undefined
  dataUpdatedAt: number
  errorUpdatedAt: number
}

export type PlanLimitsRead = {
  /** Undefined while the first read runs. */
  limits: readonly LimitsReading[] | undefined
  /** The first read failed, so the app has no limits to show. */
  failed: boolean
}

/** The limits, and the time that their ages count from. */
export type PlanUsageRead = PlanLimitsRead & { now: number }

/**
 * The limits read of the query. A new read of a query with no data sets its
 * status back to pending (TanStack Query 5.108), so `isError` is false while
 * the interval or the loader reads again. The time of the last error stays,
 * so the error line does not turn into the skeleton every 30s.
 */
export function planLimitsReadOf(query: {
  data: readonly LimitsReading[] | undefined
  errorUpdatedAt: number
}): PlanLimitsRead {
  if (query.data !== undefined) return { limits: query.data, failed: false }
  return query.errorUpdatedAt > 0
    ? { limits: NO_LIMITS, failed: true }
    : { limits: undefined, failed: false }
}

/**
 * The time to rank and to age readings by: the clock of the page, or the end
 * of the last read when that is later. The page clock moves once a minute and
 * stands still while the computer sleeps, so on wake a new reading would look
 * like one of the future, and lose to an old one.
 */
function readClock(
  pageMs: number,
  queries: readonly Omit<LimitsQuery, "data">[],
): number {
  return Math.max(
    pageMs,
    ...queries.flatMap((query) => [query.dataUpdatedAt, query.errorUpdatedAt]),
  )
}

/** The read of one machine, with its time. `pageMs` is the page clock. */
export function planLimitsAsOf(
  query: LimitsQuery,
  pageMs: number,
): PlanUsageRead {
  return { ...planLimitsReadOf(query), now: readClock(pageMs, [query]) }
}

/**
 * The newest of each window from the machine of the page and the others. A
 * machine that does not answer keeps its last reading, which then says how
 * old it is. A home that is silent or off does not hide what another machine
 * gave.
 */
export function planUsageOf(
  home: LimitsQuery,
  others: readonly LimitsQuery[],
  pageMs: number,
): PlanUsageRead {
  const now = readClock(pageMs, [home, ...others])
  const readings = others.flatMap(
    ({ data = NO_LIMITS, dataUpdatedAt, errorUpdatedAt }) =>
      data.map((limits) => ({
        ...limits,
        windows: limits.windows.map((window) => ({
          ...window,
          online: errorUpdatedAt <= dataUpdatedAt,
        })),
      })),
  )
  if (readings.length === 0) return { ...planLimitsReadOf(home), now }
  return {
    limits: newestLimits([...(home.data ?? NO_LIMITS), ...readings], now),
    failed: false,
    now,
  }
}

/**
 * The windows that still count: a window past its reset time is a new
 * window, with no reading yet. The runner drops such a window too, but the
 * app holds its last answer for up to a read.
 */
function current(
  windows: readonly ReadingWindow[],
  nowMs: number,
): ReadingWindow[] {
  return windows.filter((window) => window.resetsAt * 1000 > nowMs)
}

/** "5h", "weekly", or the label of another window, for a sentence. */
function windowWords(window: PlanLimitWindow): string {
  return window.window === "seven_day" ? "weekly" : window.label
}

/** The title of a meter: "5-hour window", "this week", or "1440m window". */
function meterTitle(window: PlanLimitWindow): string {
  if (window.window === "five_hour") return "5-hour window"
  if (window.window === "seven_day") return "this week"
  return `${window.label} window`
}

/** "41% used", and its age when the number is not live. */
const usedWords = (percent: number, age: string | null) =>
  `${percent}% used${age === null ? "" : `, read ${age}`}`

export type LimitMeter = {
  /** The provider and the window: "provider:five_hour". */
  key: string
  /** "Codex · 5-hour window". */
  title: string
  /** A whole percent. It can pass 100. */
  percent: number
  /** The window is at its limit: the meter turns red. */
  reached: boolean
  /** "Resets in 3h", or "Resets Mon 9:00 AM" past a day. */
  reset: string
  /** "3h ago" when the number is not live. */
  age: string | null
}

/**
 * The meters of Usage: each current window of each provider, in the order of
 * the readings.
 */
export function limitMeters(
  limits: readonly LimitsReading[],
  nowMs: number,
): LimitMeter[] {
  return limits.flatMap((entry) =>
    current(entry.windows, nowMs).map((window) => ({
      key: `${entry.provider}:${window.window}`,
      title: `${providerLabelOf(entry.provider)} · ${meterTitle(window)}`,
      percent: Math.round(window.utilization * 100),
      reached: window.status === "rejected",
      reset: resetWords(window.resetsAt * 1000, nowMs),
      age: readingAge(entry, window, nowMs),
    })),
  )
}

/** The kinds of provider that give plan limits, each with two windows. */
const LIMIT_KINDS: ReadonlySet<ProviderInfo["kind"]> = new Set([
  "claude",
  "codex",
])

/**
 * The meter cards of the skeleton of Usage, before the limits read
 * answers: two windows for each ready provider that gives plan limits.
 * Before the provider list answers, two: the shell carries its own Claude. The
 * answer can still differ (Claude gives its windows after a first turn, and a
 * provider can give one window), so the meters are the last part of Usage, and
 * a change of their height moves nothing on the screen.
 */
export function skeletonMeters(
  providers: readonly ProviderInfo[] | undefined,
): number {
  if (providers === undefined) return 2
  return (
    2 *
    providers.filter(
      (provider) => provider.ready && LIMIT_KINDS.has(provider.kind),
    ).length
  )
}

/**
 * True when "This Mac" says "Sign in to Codex to see its limits.": Codex is
 * installed and signed out, and gives no window. A Codex that is not
 * installed, too old or not responding gets no line.
 */
export function codexSignInLine(
  providers: readonly ProviderInfo[] | undefined,
  meters: readonly LimitMeter[],
): boolean {
  const codex = providers?.find((provider) => provider.kind === "codex")
  return (
    codex?.notReady === "signed_out" &&
    !meters.some((meter) => meter.key.startsWith(`${codex.id}:`))
  )
}

/**
 * The plan week in the sidebar foot, in the phone bottom bar and in the usage
 * line of the phone.
 */
export type Quota = {
  /** "Codex". */
  provider: string
  /** A whole percent of the week. It can pass 100. */
  percent: number
  /** The week is at its limit: the bar turns red. */
  atCeiling: boolean
  /** "Mon 9:00 AM". */
  resets: string
  /** "3h ago" when the number is not live. */
  age: string | null
  /** "Codex week: 41% used, read 3h ago", for a screen reader. */
  label: string
  /** "Codex weekly limit: 41% used. It resets Mon 9:00 AM." */
  title: string
}

/**
 * The quota of the plan week: the weekly window of `provider`, the agent of
 * the open thread. With none open, the one with the highest use. The bar has
 * room for one number, and the weekly window stops work for longer than the 5h
 * one. Null with no current weekly window: the bar never shows a false 0%, nor
 * the number of an agent that the thread does not use.
 */
export function quotaOfLimits(
  limits: readonly LimitsReading[],
  nowMs: number,
  provider?: string,
): Quota | null {
  let top: { entry: LimitsReading; window: ReadingWindow } | null = null
  for (const entry of limits) {
    if (provider !== undefined && entry.provider !== provider) continue
    for (const window of current(entry.windows, nowMs)) {
      if (window.window !== "seven_day") continue
      if (top === null || window.utilization > top.window.utilization) {
        top = { entry, window }
      }
    }
  }
  if (top === null) return null
  const name = providerLabelOf(top.entry.provider)
  const percent = Math.round(top.window.utilization * 100)
  const resets = resetLabel(top.window.resetsAt * 1000, nowMs)
  const age = readingAge(top.entry, top.window, nowMs)
  const used = usedWords(percent, age)
  return {
    provider: name,
    percent,
    atCeiling: top.window.status === "rejected",
    resets,
    age,
    label: `${name} week: ${used}`,
    title: `${name} weekly limit: ${used}. It resets ${resets}.`,
  }
}

export type LimitLine = {
  /** "Codex: 5h limit 92% used. Resets in 42m." */
  text: string
  /** The limit stops the turns now. */
  reached: boolean
}

/**
 * The line of the composer: only when a window of the provider of the thread
 * is close (`allowed_warning`) or reached (`rejected`), as the thread screens
 * spec 6.3 item 4 asks. A reached window comes first, then the window with
 * the highest use. A window of another provider never shows here: it does
 * not stop this thread.
 */
export function limitLine(
  limits: readonly PlanLimits[],
  provider: string,
  nowMs: number,
): LimitLine | null {
  const entry = limits.find((limit) => limit.provider === provider)
  if (entry === undefined) return null
  const close = current(entry.windows, nowMs)
    .filter((window) => window.status !== "allowed")
    .toSorted(
      (a, b) =>
        Number(b.status === "rejected") - Number(a.status === "rejected") ||
        b.utilization - a.utilization,
    )
  const window = close[0]
  if (window === undefined) return null
  const reached = window.status === "rejected"
  const name = providerLabelOf(provider)
  const what = reached
    ? "reached"
    : usedWords(
        Math.round(window.utilization * 100),
        readingAge(entry, window, nowMs),
      )
  const reset = resetWords(window.resetsAt * 1000, nowMs)
  return {
    text: `${name}: ${windowWords(window)} limit ${what}. ${reset}.`,
    reached,
  }
}
