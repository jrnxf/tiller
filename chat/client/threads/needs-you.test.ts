// The counts of the list (desktop shell spec 5.8).
import { expect, test } from "bun:test"

import { countsOf } from "./needs-you"
import { gapSummary, NOW } from "./summaries.fixtures"

import type { ThreadRow } from "./gaps"

const HOUR = 60 * 60_000

function counted(rows: readonly ThreadRow[]) {
  const threads = rows.map((summary) => ({
    source: "runner",
    place: "mac" as const,
    summary,
  }))
  return countsOf(threads, { needsYou: new Set(), now: NOW })
}

// Bug: "10 open" stayed at 10 after the owner settled two threads and snoozed
// one, while the list above "Snoozed" and "Settled" had 7 rows.
test("a settled or a snoozed thread counts as open", () => {
  const settled = { at: NOW, seq: 1_000 }
  const snooze = { until: NOW + HOUR, at: NOW }
  const parent = gapSummary({ state: "idle" })
  const gone = gapSummary({ state: "idle", settled })
  const rows: ThreadRow[] = [
    parent,
    gapSummary({ state: "idle", parent: parent.id }),
    // A child that is over is not open under an open parent.
    gapSummary({ state: "idle", parent: parent.id, settled }),
    gone,
    // A child goes with its parent to "Settled".
    gapSummary({ state: "idle", parent: gone.id }),
    gapSummary({ state: "idle", snooze }),
  ]
  expect(counted(rows).open).toBe(2)
})

// Bug: the count line said "2 working" over a list with one working row: the
// second one was snoozed.
test("a snoozed thread counts as working", () => {
  const snooze = { until: NOW + HOUR, at: NOW }
  const rows = [
    gapSummary({ state: "running" }),
    gapSummary({ state: "running", snooze }),
  ]
  expect(counted(rows).working).toBe(1)
})
