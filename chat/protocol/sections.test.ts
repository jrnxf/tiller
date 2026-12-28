import { expect, test } from "bun:test"

import { sectionOf, sectionTimeOf, type SectionInput } from "./sections"

const thread = (
  summary: Partial<SectionInput["summary"]> = {},
  more: Partial<SectionInput> = {},
): SectionInput => ({
  summary: { state: "idle", needsYou: false, seq: 9, lastAt: 100, ...summary },
  needs: false,
  ...more,
})
const task = {
  id: "t1",
  kind: "shell",
  description: "bun test",
  startedAt: 1,
}
const asks = { needs: true }
/** The time of the rule, and a snooze that ends after it. */
const NOW = 500
const snooze = { until: 900, at: 200 }

test.each<[string, string, [SectionInput, ...SectionInput[]]]>([
  [
    "A thread that asks me a question hides under Working.",
    "active",
    [thread({ state: "waiting", tasks: [task] }, asks)],
  ],
  [
    "A thread still runs a background task, and it sits in my active list as if it were done.",
    "working",
    [thread({ tasks: [task] })],
  ],
  [
    "A child thread asks me a question, and its parent hides it under Working.",
    "active",
    [thread({ state: "running" }), thread({ state: "waiting" }, asks)],
  ],
  [
    "A child thread asks me a question, and the snooze of its parent hides it.",
    "active",
    [thread({ snooze }), thread({ state: "waiting" }, asks)],
  ],
  [
    "A snoozed thread comes back because its child runs.",
    "snoozed",
    [thread({ snooze }), thread({ state: "running" })],
  ],
  [
    "I settled a thread, the agent answered my next message, and the thread stayed under Settled.",
    "active",
    [thread({ settled: { at: 100, seq: 9 }, seq: 14, newsSeq: 12 })],
  ],
  [
    "A quiet automation run pulled a settled thread back into my active list.",
    "settled",
    [thread({ settled: { at: 100, seq: 9 }, seq: 14, newsSeq: 9 })],
  ],
  [
    "I snoozed a long thread until tomorrow, and it came back each time a run completed.",
    "snoozed",
    [thread({ snooze, stateSince: 300, lastAt: 300, seq: 14, newsSeq: 14 })],
  ],
  [
    "A snoozed thread asked me a new question, and I saw it only the next morning.",
    "active",
    [
      thread(
        { snooze, state: "waiting", needsYou: true, stateSince: 300 },
        asks,
      ),
    ],
  ],
  [
    "I snoozed a question to answer it later, and it came back at once.",
    "snoozed",
    [
      thread(
        { snooze, state: "waiting", needsYou: true, stateSince: 100 },
        asks,
      ),
    ],
  ],
])("%s", (_bug, section, tree) => {
  expect(sectionOf(tree, NOW)).toBe(section as ReturnType<typeof sectionOf>)
})

test("A thread returns from Working to the middle of the list, not to the top.", () => {
  // It asked at 300, and its last entry is older than the one of another row.
  const back = thread({ state: "waiting", lastAt: 100, stateSince: 300 }, asks)
  expect(sectionTimeOf(back, NOW)).toBeGreaterThan(
    sectionTimeOf(thread({ lastAt: 200 }), NOW),
  )
})
