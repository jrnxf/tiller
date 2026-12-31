// The receipt of an automation (automations spec 5.12).
import {
  newestReceipts,
  type AutomationReceipt,
  type ThreadEntry,
} from "@jrnxf/tiller/chat/client"
import { describe, expect, test } from "bun:test"

import {
  ageWords,
  factsOf,
  foldedWords,
  isCurrent,
  nextTimes,
  oldTimes,
  oldWhen,
} from "./receipt-view"

import type { AutomationFields } from "@jrnxf/tiller/chat/protocol"

const ID = "c3e7a5b9-8fd7-43ac-852e-1b9d7e3f6a09"
const ZONE = "America/New_York"

function fields(hour: number, more: Partial<AutomationFields> = {}) {
  const clock = `${hour % 12 || 12}:00 ${hour < 12 ? "AM" : "PM"}`
  return {
    kind: "reminder",
    name: "Check the deploy",
    prompt: "Check the deploy",
    trigger: {
      kind: "time",
      rule: { type: "cron", cron: `0 ${hour} * * 1-5`, timeZone: ZONE },
    },
    words: `At ${clock}, Monday through Friday, New York time`,
    state: "active",
    next: [],
    runner: null,
    place: null,
    result: null,
    thread: null,
    provider: null,
    model: null,
    effort: null,
    permissionMode: null,
    quiet: null,
    dailyCap: null,
    ...more,
  } satisfies AutomationFields
}

function link(seq: number, event: object): ThreadEntry {
  return {
    seq,
    at: seq,
    turn: "t1",
    event: { type: "automation.link", automation: ID, ...event },
  } as ThreadEntry
}

test("a changed automation shows two cards that both look current", () => {
  const made = link(4, { act: "made", after: fields(9) })
  const changed = link(9, {
    act: "changed",
    before: fields(9),
    after: fields(19),
  })
  const newest = newestReceipts([made, changed])
  const latest = newest.get(ID)
  if (latest === undefined) throw new Error("no receipt")
  const first = newestReceipts([made]).get(ID)
  if (first === undefined) throw new Error("no receipt")
  expect([first, latest].map((one) => isCurrent(one, newest))).toEqual([
    false,
    true,
  ])
  // The folded one tells the state of now, not the one of its own entry.
  expect(foldedWords(latest.after)).toBe(
    "now runs at 7:00 PM, Monday through Friday",
  )
  expect(oldTimes(latest, latest.after)).toEqual({
    when: "9:00 AM",
    zone: null,
  })
})

test("a receipt shows the next time with no zone", () => {
  // Saturday, December 26, 2026, 10:18 AM in New York. It is a day later in
  // Tokyo, so a time in the zone of the device would read as another day.
  const now = Date.parse("2026-12-26T15:18:00Z")
  const at = (iso: string) => Date.parse(iso)
  const next = nextTimes(
    [
      at("2026-12-28T14:00:00Z"),
      at("2026-12-29T14:00:00Z"),
      at("2026-12-30T14:00:00Z"),
    ],
    ZONE,
    now,
  )
  expect(next).toMatchObject({
    time: "Mon, Dec 28, 9:00 AM",
    zone: "New York time",
    until: "in 2d",
    later: "Then Tue and Wed, 9:00 AM",
  })
  // On one day, and from one day into the next.
  expect(
    nextTimes(
      [
        at("2026-12-26T17:00:00Z"),
        at("2026-12-26T19:00:00Z"),
        at("2026-12-26T21:00:00Z"),
      ],
      ZONE,
      now,
    ),
  ).toMatchObject({
    time: "Today, 12:00 PM",
    until: "in 1h",
    later: "Then 2:00 PM and 4:00 PM",
  })
  expect(
    nextTimes(
      [
        at("2026-12-26T21:00:00Z"),
        at("2026-12-26T23:00:00Z"),
        at("2026-12-28T13:00:00Z"),
      ],
      ZONE,
      now,
    )?.later,
  ).toBe("Then 6:00 PM and Mon 8:00 AM")
  // A time that passed while the runner is away does not show as next.
  expect(nextTimes([now - 1], ZONE, now)).toBeNull()
})

describe("the old values", () => {
  test("a card strikes out a value that the act did not change", () => {
    const run = { kind: "run", result: "new_thread", permissionMode: "auto" }
    const receipt: AutomationReceipt = {
      seq: 9,
      at: 9,
      automation: ID,
      act: "changed",
      before: fields(9, run),
      after: fields(9, { ...run, result: "continue", thread: "a" }),
      toolUseId: null,
    }
    // The owner then changed the mode on the card.
    const shown = { ...receipt.after, permissionMode: "plan" }
    const facts = factsOf(receipt, shown, {
      thread: "a",
      runner: () => "This Mac",
      place: () => null,
    })
    expect(facts.map(({ key, was }) => [key, was])).toEqual([
      ["result", "A new thread for each run"],
      ["mode", null],
    ])
  })

  test("a change of the days strikes out the time too", () => {
    expect(
      oldWhen("At 9:00 AM, only on Monday", "At 9:00 AM, only on Tuesday"),
    ).toBe("only on Monday")
    expect(oldWhen("At 9:00 AM", "At 9:00 AM, only on Tuesday")).toBe(
      "At 9:00 AM",
    )
    expect(oldWhen("Every hour", "At 9:00 AM")).toBe("Every hour")
  })
})

// The bug: a reminder 9s away said "in 1m", and a run that failed 9s ago
// said "1m ago".
test("a time under a minute shows its seconds", () => {
  const until = (ms: number) => nextTimes([ms], ZONE, 0)?.until
  expect([1, 9000, 59_999, 60_000, 3_600_000].map(until)).toEqual([
    "in 1s",
    "in 9s",
    "in 59s",
    "in 1m",
    "in 1h",
  ])
  expect([0, 9000, 59_999, 60_000, 86_400_000].map(ageWords)).toEqual([
    "1s",
    "9s",
    "59s",
    "1m",
    "1d",
  ])
})
