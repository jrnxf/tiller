// The detail view of an automation (automations spec 5.15).
import { expect, test } from "bun:test"

import {
  historyRow,
  lineParts,
  newOwnRun,
  nextChips,
  noteSize,
  ownRuns,
  todayWords,
} from "./automation-view"

import type { Automation, AutomationRun } from "@jrnxf/tiller/chat/protocol"

const ZONE = "America/New_York"
const at = (iso: string) => Date.parse(`${iso}-05:00`)
/** A Friday. */
const NOW = at("2026-12-25T10:18:00")

const run = (more: Partial<AutomationRun> = {}): AutomationRun => ({
  id: crypto.randomUUID(),
  dueAt: at("2026-12-25T10:00:00"),
  dueTo: null,
  count: 1,
  outcome: "ran",
  reason: null,
  detail: null,
  startedAt: null,
  endedAt: null,
  lateMs: null,
  waitsSince: null,
  waitedMs: null,
  thread: null,
  by: "trigger",
  ...more,
})

const names = {
  kind: "run",
  timeZone: ZONE,
  runner: "This Mac",
  provider: "Claude",
} as const

test("four missed times show as four rows", () => {
  const missed = run({
    dueAt: at("2026-12-23T10:00:00"),
    dueTo: at("2026-12-23T16:00:00"),
    count: 4,
    outcome: "missed",
    reason: "runner_away",
    detail: "This Mac was offline for 8h.",
  })
  expect(historyRow(missed, names, NOW)).toMatchObject({
    state: "Missed",
    times: "4 times",
    when: "Wed 10:00 AM to 4:00 PM",
    detail: "This Mac was offline for 8h.",
  })
})

test("an outage of two days shows as one of a few hours", () => {
  const missed = run({
    dueAt: at("2026-12-22T10:00:00"),
    dueTo: at("2026-12-24T16:00:00"),
    count: 9,
    outcome: "missed",
  })
  expect(historyRow(missed, names, NOW).when).toBe(
    "Tue 10:00 AM to Thu 4:00 PM",
  )
})

test("a run that a restart cut shows its code, or no word of what to do", () => {
  const cut = run({ outcome: "failed", reason: "runner_restart_no_session" })
  expect(historyRow(cut, names, NOW)).toMatchObject({
    detail: "The runner restarted and could not continue this turn.",
    todo: "Start the run again.",
  })
  const unknown = run({ outcome: "failed", reason: "a_new_code" })
  const { detail, todo } = historyRow(unknown, names, NOW)
  expect(`${detail} ${todo}`).not.toContain("a_new_code")
})

test("a run that waits shows the time of the waits that ended", () => {
  const waits = run({
    outcome: "waits",
    detail: "Push to fix/login?",
    startedAt: at("2026-12-25T08:00:00"),
    waitsSince: at("2026-12-25T08:18:00"),
    waitedMs: 5 * 60_000,
  })
  expect(historyRow(waits, names, NOW)).toMatchObject({
    took: "2h",
    facts: ["Waited 5m for you"],
  })
})

test("the count of today differs from the limit that the runner holds", () => {
  const automation = {
    dailyCap: 24,
    trigger: {
      kind: "time",
      rule: { type: "cron", cron: "0 * * * *", timeZone: ZONE },
    },
  } as Automation
  const settings = {
    limits: { minGapMs: 3_600_000, runsPerDay: 10, active: 20 },
  }
  const thread = "d9c1c1de-4b0f-4a71-9f0c-2f1f3a3f0a11"
  const runs = [
    run({ thread }),
    // Refused before it started, and a due time with no run.
    run({ thread, outcome: "failed", reason: "folder_missing" }),
    run({ outcome: "skipped" }),
    // 11:30 PM of the day before, which is today in UTC.
    run({ thread, dueAt: at("2026-12-24T23:30:00") }),
  ]
  expect(todayWords(automation, settings, { runs, whole: false }, NOW)).toBe(
    "1 of 10 today",
  )
  // The day goes on past the loaded page.
  const page = { runs: runs.slice(0, 2), whole: false }
  expect(todayWords(automation, settings, page, NOW)).toBeNull()
})

test("a note near its limit looks half full", () => {
  expect(noteSize("é".repeat(2048))).toBe("4 KB of 4 KB")
})

// The bug: three times at midnight showed only their days, beside a rule that
// says "every 24 hours" and never the hour.
test("the next times say the clock time unless the words of the rule do", () => {
  const chips = (times: number[], rule: string) =>
    nextChips(times, ZONE, NOW, rule).map(({ text }) => text)
  const hours = ["12", "14", "16"].map((hour) => at(`2026-12-25T${hour}:00:00`))
  expect(chips(hours, "On the hour, every 2 hours")).toEqual([
    "Today, 12:00 PM",
    "2:00 PM",
    "4:00 PM",
  ])
  const days = ["26", "27"].map((day) => at(`2026-12-${day}T00:00:00`))
  expect(chips(days, "At 12:00 AM")).toEqual(["Tomorrow", "Sun, Dec 27"])
  expect(chips(days, "On the hour, every 24 hours")).toEqual([
    "Tomorrow, 12:00 AM",
    "Sun, Dec 27, 12:00 AM",
  ])
  const nights = ["26", "27"].map((day) => at(`2026-12-${day}T02:30:00`))
  expect(chips(nights, "At 12:30 AM")[0]).toBe("Tomorrow, 2:30 AM")
})

test("Run now waits for its row, also when it joins an older one", () => {
  const skipped = run({ by: "owner", outcome: "skipped" })
  const before = ownRuns([skipped])
  expect(newOwnRun([run(), skipped], before)).toBeNull()
  const joined = { ...skipped, count: 2 }
  expect(newOwnRun([joined], before)).toBe(joined)
})

// The bugs: "Bumped `x` > 3" lost its sign, and the stars around a code span
// stayed.
test("a line of an agent keeps its words around a code span", () => {
  const shown = (line: string) =>
    lineParts(line)
      .map(({ code, text }) => (code ? `[${text}]` : text))
      .join("")
  expect(shown("Bumped `x` > 3")).toBe("Bumped [x] > 3")
  expect(shown("Updated `a.ts` - all tests pass")).toBe(
    "Updated [a.ts] - all tests pass",
  )
  expect(shown("**Run `git push`?**")).toBe("Run [git push]?")
})

// The bug: the limit of the day looks free after midnight, but the runner
// counts the 24h before the next event (shared/automations/limits.ts).
test("the runs of an event automation before midnight still count", () => {
  const automation = {
    dailyCap: 24,
    trigger: {
      kind: "event",
      source: "github",
      event: "issue.opened",
      filter: { repository: "acme/web" },
    },
  } as Automation
  const settings = {
    limits: { minGapMs: 3_600_000, runsPerDay: 24, active: 20 },
  }
  const thread = "d9c1c1de-4b0f-4a71-9f0c-2f1f3a3f0a11"
  const runs = [
    run({ thread, dueAt: NOW - 23 * 3_600_000 }),
    run({ thread, dueAt: NOW - 25 * 3_600_000 }),
  ]
  expect(todayWords(automation, settings, { runs, whole: true }, NOW)).toBe(
    "1 of 24 in the last 24h",
  )
})
