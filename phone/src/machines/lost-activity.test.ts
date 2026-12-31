import { expect, test } from "bun:test"

import { activityFate, type ActivityTrace } from "./lost-activity"

const BOOT = 1_000_000
const before = BOOT - 1
const after = BOOT + 1

// Bugs: I swipe the counts away, and they come back for the same work. Or I
// install or update the app or restart the phone, and the Lock Screen stays empty
// for hours. Or iOS shows no activity, and each open of the app asks for one.
test("a swipe stays a swipe, and only what a restart or an install took is lost", () => {
  const cases: [string, Partial<ActivityTrace>, string][] = [
    ["it is here", { isHere: true, seenAt: before }, "here"],
    ["the app saw the swipe", { seenAt: after, isSwiped: true }, "swiped"],
    ["a swipe before a restart", { seenAt: before, isSwiped: true }, "swiped"],
    ["a swipe while the app was closed", { seenAt: after }, "swiped"],
    ["a new install", {}, "lost"],
    ["a restart of the phone", { seenAt: before }, "lost"],
    ["an update of the app", { seenAt: after, isUpdated: true }, "lost"],
    [
      "a swipe before an update",
      { seenAt: after, isSwiped: true, isUpdated: true },
      "swiped",
    ],
    [
      "a second restart, after the machine heard of the first one",
      { seenAt: before, saidLostAt: before },
      "lost",
    ],
    ["it never comes, also after a lost one", { saidLostAt: after }, "unknown"],
    [
      "a restart that nobody can tell from a swipe",
      { seenAt: before, bootedAt: null },
      "swiped",
    ],
  ]
  const none: ActivityTrace = {
    isHere: false,
    seenAt: null,
    isSwiped: false,
    isUpdated: false,
    saidLostAt: null,
    bootedAt: BOOT,
  }
  for (const [what, trace, fate] of cases) {
    expect([what, activityFate({ ...none, ...trace })]).toEqual([what, fate])
  }
})
