// The groups of the phone home list (thread sections issue 05): each thread
// in one group, by the needs-you set and the sections of the shared core.
import { expect, test } from "bun:test"

import { restOf } from "../owner-label"
import { summaryStatus } from "../thread-turns"
import { bandOf, shownState } from "./band"
import { NO_MARKS, type LocalMarks } from "./marks"
import { needsYouSet } from "./needs-you"
import { phoneCardKind, phoneGroupsOf } from "./phone"
import { gapSummary, lastResult, NOW } from "./summaries.fixtures"

import type { OpenCard } from "../open-card"
import type { ThreadRow } from "./gaps"
import type { ListThread } from "./join"

const HOUR = 60 * 60_000

function mac(summary: ThreadRow): ListThread {
  return { source: "runner", place: "mac", summary }
}

function approvalOf(id: string): OpenCard {
  return {
    kind: "approval",
    id: `approval-${id}`,
    seq: 12,
    turn: "t1",
    toolName: "pr.open",
    question: "Open a pull request",
    effect: "",
  }
}

/** The groups as ids, from threads, local marks and the open cards. */
function groupsOf(
  rows: ThreadRow[],
  more: { marks?: LocalMarks; cards?: OpenCard[] } = {},
) {
  const threads = rows.map(mac)
  const openCards = new Map(
    (more.cards ?? []).map((card) => [card.id.replace("approval-", ""), card]),
  )
  const needsYou = needsYouSet(threads, {
    marks: more.marks ?? NO_MARKS,
    openCards,
    now: NOW,
  })
  const groups = phoneGroupsOf(threads, needsYou, NOW)
  const ids = (list: ListThread[]) => list.map((thread) => thread.summary.id)
  // Only the groups with a thread, so a test names what it means.
  return Object.fromEntries(
    Object.entries(groups)
      .filter(([, list]) => list.length > 0)
      .map(([group, list]) => [group, ids(list)]),
  )
}

const failedRun = {
  state: "idle",
  lastResult: lastResult("error", "error_during_execution"),
} as const

test("a failed run that the owner saw, with no pull request, has no card in Needs you", () => {
  const seen = gapSummary({ ...failedRun, seq: 12, seenSeq: 12 })
  const unseen = gapSummary({ ...failedRun, seq: 14, seenSeq: 12 })
  expect(groupsOf([seen, unseen])).toEqual({
    needsYou: [unseen.id],
    active: [seen.id],
  })
})

test("a snoozed thread with an approval shows in Snoozed, not in Needs you", () => {
  const waits = gapSummary({
    state: "waiting",
    lastResult: null,
    snooze: { until: NOW + HOUR, at: NOW },
  })
  expect(groupsOf([waits], { cards: [approvalOf(waits.id)] })).toEqual({
    snoozed: [waits.id],
  })
})

test("a thread with an open approval shows in one group only: Needs you", () => {
  const waits = gapSummary({ state: "waiting", lastResult: null })
  const runs = gapSummary({ state: "running", lastResult: null })
  expect(groupsOf([waits, runs], { cards: [approvalOf(waits.id)] })).toEqual({
    needsYou: [waits.id],
    working: [runs.id],
  })
})

// Bug: an approval card waited and the runner restarted. The card of the phone
// said "Waits", while the full list and the header said "Cut".
test("the phone card of a turn that a restart cut has the word of the full list", () => {
  const summary = gapSummary({
    state: "idle",
    lastResult: lastResult("error", "runner_restart_approval"),
  })
  const { label, owner } = bandOf({ summary, seenSeq: 0, now: NOW })
  expect({ card: phoneCardKind(owner), list: label.word }).toEqual({
    card: "Cut",
    list: "Cut",
  })
})

// Bug: a usage limit stopped a turn. The card of the phone said "Waits", the
// full list "Done" and "Failed", and the header "Done".
test("a thread at a usage limit has one word on each screen until the reset", () => {
  const summary = gapSummary({
    state: "idle",
    latestEvent: {
      kind: "result",
      status: "error",
      subtype: "error_during_execution",
    },
    lastResult: lastResult("error", "error_during_execution"),
    limit: { window: "five_hour", resetsAt: (NOW + HOUR) / 1000 },
  })
  const at = (now: number) => {
    const { label, latest, owner } = bandOf({ summary, seenSeq: 0, now })
    const state = shownState(summary, now)
    return {
      card: phoneCardKind(owner),
      list: label.word,
      latest: latest.text,
      header: summaryStatus(state, null, restOf(summary, now)),
    }
  }
  expect(at(NOW)).toEqual({
    card: "Limit",
    list: "Limit",
    latest: "You hit the 5h limit.",
    header: { kind: "limit" },
  })
  expect(at(NOW + HOUR)).toEqual({
    card: "Failed",
    list: "Failed",
    latest: "Failed",
    header: { kind: "failed" },
  })
})

// "I settled a thread on the Mac, and the phone still listed it under Recent."
test("a settled thread and its child show in Settled", () => {
  const settled = gapSummary({ seq: 12, settled: { seq: 12, at: NOW } })
  const child = gapSummary({ seq: 12, seenSeq: 12, parent: settled.id })
  expect(groupsOf([settled, child])).toEqual({
    settled: [settled.id, child.id],
  })
})

// Bug: a settled and a snoozed child of an open thread stood among the open
// rows of the phone, while "open" on the Mac did not count them.
test("a child that is over shows as an open row under its open parent", () => {
  const parent = gapSummary({ seq: 12, seenSeq: 12 })
  const child = { seq: 12, seenSeq: 12, parent: parent.id }
  const open = gapSummary(child)
  const settled = gapSummary({ ...child, settled: { seq: 12, at: NOW } })
  const snoozed = gapSummary({
    ...child,
    snooze: { until: NOW + HOUR, at: NOW },
  })
  const later = gapSummary({ snooze: { until: NOW + 2 * HOUR, at: NOW } })
  expect(groupsOf([parent, open, settled, later, snoozed])).toEqual({
    active: [parent.id, open.id],
    snoozed: [snoozed.id, later.id],
    settled: [settled.id],
  })
})
