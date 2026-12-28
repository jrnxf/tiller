// Fixture summaries for the unit tests of the shared thread list (desktop
// shell issue 04, item 11), with each gap field of spec 5.24 filled. They
// are no fake source: the screens use the fake source of the thread screens.
// Test data only: no screen imports it.
import { needsYouOf, type LastResult } from "../../protocol"

import type { ThreadRow } from "./gaps"

export const RUNNER_ID = "runner-mac"
export const OTHER_RUNNER_ID = "runner-other-mac"

/** 12:00 UTC on 2026-12-20. */
export const NOW = Date.UTC(2026, 11, 20, 12)
const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** The last result of a turn that ended an hour ago. */
export function lastResult(
  status: LastResult["status"],
  subtype: string,
): LastResult {
  return { turn: "turn-1", status, subtype, at: NOW - HOUR }
}

let next = 0
/** A uuid that is new for each call. */
export function threadId(): string {
  next += 1
  return `00000000-0000-4000-8000-${String(next).padStart(12, "0")}`
}

/** A summary of the runner of this Mac, with no gap field. */
export function summary(more: Partial<ThreadRow> = {}): ThreadRow {
  const row: ThreadRow = {
    id: threadId(),
    runner: RUNNER_ID,
    title: "Fix the login form",
    state: "idle",
    needsYou: false,
    place: { repository: "acme/web", branch: "fix/login" },
    provider: "claude",
    model: "claude-opus-5-5",
    firstAt: NOW - 3 * HOUR,
    lastAt: NOW - HOUR,
    seq: 12,
    archived: false,
    ...more,
  }
  // The mark of the wire, as a runner sets it at NOW (protocol 5.18).
  return "needsYou" in more
    ? row
    : {
        ...row,
        needsYou: needsYouOf(row, { seenSeq: row.seenSeq ?? 0, now: NOW }),
      }
}

/** A summary with each gap field filled, on top of `more`. */
export function gapSummary(more: Partial<ThreadRow> = {}): ThreadRow {
  return summary({
    seenSeq: 12,
    latestEvent: { kind: "text", text: "Ran bun test: 41 passed" },
    stateSince: NOW - HOUR,
    lastResult: lastResult("success", "success"),
    lastCardAnswer: null,
    limit: null,
    pullRequests: [],
    uncommitted: null,
    toPush: null,
    ...more,
  })
}

/**
 * One thread of each kind the list shows, each gap field filled. Four of
 * them need you: the approval, the unseen failed turn, the cut turn and the
 * limit. The failed turn that the owner saw does not.
 */
export function fixtureThreads(): ThreadRow[] {
  return [
    gapSummary({
      title: "Add the export button",
      state: "waiting",
      stateSince: NOW - 22 * MINUTE,
      lastAt: NOW - 22 * MINUTE,
      latestEvent: { kind: "approval", tool: "pr.open", arg: null },
      lastResult: null,
      toPush: { commits: 2, branch: "feat/export" },
    }),
    gapSummary({
      title: "Run the nightly import",
      state: "running",
      stateSince: NOW - 4 * MINUTE,
      lastAt: NOW - 10_000,
      lastResult: null,
      uncommitted: { files: 3, added: 42, removed: 8 },
    }),
    gapSummary({
      title: "Bump the parser",
      state: "idle",
      seq: 20,
      seenSeq: 14,
      lastResult: lastResult("error", "error_during_execution"),
    }),
    gapSummary({
      title: "Pin the lockfile",
      state: "failed",
      seq: 16,
      seenSeq: 16,
      lastResult: lastResult("error", "error_during_execution"),
    }),
    gapSummary({
      title: "Move the cron to UTC",
      state: "idle",
      lastResult: lastResult("error", "runner_restart_approval"),
    }),
    gapSummary({
      title: "Rewrite the docs index",
      state: "idle",
      lastResult: lastResult("error", "error_during_execution"),
      limit: { window: "five_hour", resetsAt: NOW / 1000 + 6 * 3600 },
    }),
    gapSummary({
      title: "Tidy the README",
      state: "idle",
      place: { folder: "/home/user/notes" },
    }),
    gapSummary({
      title: "Old experiment",
      state: "idle",
      archived: true,
    }),
  ]
}
