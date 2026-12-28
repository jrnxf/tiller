// The groups of the phone home list (thread screens issue 09): each thread
// in one group, the needs-you set of the shared core, and the snooze. The
// store filters and sorts the list, so the fixtures come newest first.
import { expect, test } from "bun:test"

import { NO_MARKS, type LocalMarks } from "./marks"
import { needsYouSet } from "./needs-you"
import { phoneGroupsOf } from "./phone"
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
  const groups = phoneGroupsOf(threads, needsYou)
  const ids = (list: ListThread[]) => list.map((thread) => thread.summary.id)
  return {
    needsYou: ids(groups.needsYou),
    working: ids(groups.working),
    recent: ids(groups.recent),
  }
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
    working: [],
    recent: [seen.id],
  })
})

test("a snoozed thread with an approval shows in Working, not in Needs you", () => {
  const waits = gapSummary({ state: "waiting", lastResult: null })
  const marks: LocalMarks = {
    seen: {},
    snoozes: { [waits.id]: { until: NOW + HOUR, seq: waits.seq } },
  }
  expect(groupsOf([waits], { marks, cards: [approvalOf(waits.id)] })).toEqual({
    needsYou: [],
    working: [waits.id],
    recent: [],
  })
})

test("a thread with an open approval shows in one group only: Needs you", () => {
  const waits = gapSummary({ state: "waiting", lastResult: null })
  const runs = gapSummary({ state: "running", lastResult: null })
  expect(groupsOf([waits, runs], { cards: [approvalOf(waits.id)] })).toEqual({
    needsYou: [waits.id],
    working: [runs.id],
    recent: [],
  })
})
