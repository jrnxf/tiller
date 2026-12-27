// The list of the Automations page (automations spec 5.15).
import { expect, test } from "bun:test"

import { automationRows, rowOf } from "./automation-rows"

import type { Automation, AutomationRun } from "@jrnxf/tiller/chat/protocol"

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 25, 15, 18)

const run = (more: Partial<AutomationRun>): AutomationRun => ({
  id: "run",
  dueAt: NOW - 16 * HOUR,
  dueTo: null,
  count: 1,
  outcome: null,
  reason: null,
  detail: null,
  startedAt: NOW - 16 * HOUR,
  endedAt: null,
  lateMs: null,
  waitsSince: null,
  waitedMs: null,
  thread: null,
  by: "trigger",
  ...more,
})

/** A larger `age` is an older automation. */
const automation = (
  name: string,
  age: number,
  more: Partial<Automation> = {},
): Automation => ({
  id: name,
  kind: "run",
  name,
  prompt: name,
  trigger: {
    kind: "time",
    rule: { type: "cron", cron: "0 9 * * 1-5", timeZone: "UTC" },
  },
  words: "At 9:00 AM, Monday through Friday, UTC",
  state: "active",
  nextAt: NOW + HOUR,
  next: [NOW + HOUR],
  runner: "mac",
  place: null,
  result: "fresh_session",
  thread: null,
  provider: "claude",
  model: "",
  effort: null,
  permissionMode: "",
  quiet: false,
  dailyCap: null,
  note: null,
  noteAt: null,
  madeBy: { kind: "page" },
  createdAt: NOW - age * 24 * HOUR,
  updatedAt: NOW,
  deletedAt: null,
  lastRun: null,
  ...more,
})

// The bug: a row that waits on the owner sits under the fold. A paused
// automation can hold such a run too.
test("each row that waits on the owner comes first, the oldest wait on top", () => {
  const waits = (hours: number) =>
    run({ outcome: "waits", waitsSince: NOW - hours * HOUR })
  const rows = automationRows(
    [
      automation("newest", 1),
      automation("failed", 5, {
        lastRun: run({ outcome: "failed", endedAt: NOW - 16 * HOUR }),
      }),
      automation("waits 1h", 6, { lastRun: waits(1) }),
      automation("waits 2h, paused", 9, {
        state: "paused",
        nextAt: null,
        next: [],
        lastRun: waits(2),
      }),
    ],
    NOW,
  )
  expect(rows.map((row) => row.automation.name)).toEqual([
    "waits 2h, paused",
    "waits 1h",
    "failed",
    "newest",
  ])
})

// The bug: an event automation shows a next time of 1970, or "Now" for ever.
// The service sends it no next time.
test("an event automation shows no next time", () => {
  const opened = automation("reviews", 1, {
    trigger: {
      kind: "event",
      source: "github",
      event: "pull_request.opened",
      filter: { repository: "acme/web" },
    },
    words: "When a pull request opens in acme/web",
    nextAt: null,
    next: [],
  })
  expect(rowOf(opened, NOW).state).toEqual({ kind: "event" })
  expect(rowOf({ ...opened, state: "paused" }, NOW).state).toEqual({
    kind: "paused",
  })
})
