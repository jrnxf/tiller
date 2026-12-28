// The rule of the automatic settling (thread sections spec 4.6).
import { expect, test } from "bun:test"

import { autoSettleAt, type SettleSettings, type SettleThread } from "./rule"

const DAY = 24 * 60 * 60_000
const NOW = 100 * DAY
/** The last activity: an hour ago. */
const LAST = NOW - 60 * 60_000

const settings: SettleSettings = {
  settleAfterDays: 7,
  settleOnPullRequestEnd: true,
  keepOpenPullRequests: false,
}

type Facts = Partial<Omit<SettleThread, "summary" | "ownerMessageAt">> & {
  summary?: Partial<SettleThread["summary"]>
  askedAt?: number
}

function threadOf({ summary, askedAt, ...facts }: Facts): SettleThread {
  return {
    summary: {
      state: "idle",
      archived: false,
      needsYou: false,
      seq: 9,
      newsSeq: 9,
      lastAt: LAST,
      ...summary,
    },
    keptSeq: null,
    queued: false,
    pullRequests: [],
    ownerMessageAt: () => askedAt ?? null,
    ...facts,
  }
}

const merged = { endedAt: LAST }
const open = { endedAt: null }
const old = { lastAt: NOW - 8 * DAY }
const quiet = {
  startedBy: { id: "a", name: "Daily" },
  newsSeq: 0,
  lastResult: { turn: "t", status: "success", subtype: "success", at: LAST },
} as Partial<SettleThread["summary"]>

// Each name is the bug. The first facts give the bug, and the second ones
// differ in one fact and settle.
test.each<[string, Facts, Facts, number]>([
  [
    "my pull request merged, I asked for one more change, and the thread was settled under me",
    { pullRequests: [merged], askedAt: LAST + 1 },
    { pullRequests: [merged], askedAt: LAST - 1 },
    LAST,
  ],
  [
    "a thread waited for my answer for 8 days, and it went to Settled",
    { summary: { ...old, state: "waiting", needsYou: true } },
    { summary: old },
    old.lastAt,
  ],
  [
    "I un-settled a thread with a merged pull request, and it was settled again a minute later",
    { pullRequests: [merged], keptSeq: 9 },
    { pullRequests: [merged], keptSeq: 8 },
    LAST,
  ],
  [
    "one pull request of a stack merged, and the thread settled while the next one was open",
    { pullRequests: [merged, open] },
    { pullRequests: [merged, merged] },
    LAST,
  ],
  [
    "a daily automation with nothing to report filled my active list",
    { summary: { ...quiet, newsSeq: 9 } },
    { summary: quiet },
    LAST,
  ],
])("%s", (_bug, stays, goes, at) => {
  expect(autoSettleAt([threadOf(stays)], settings, NOW)).toBeNull()
  expect(autoSettleAt([threadOf(goes)], settings, NOW)).toBe(at)
})
