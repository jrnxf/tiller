import { expect, test } from "bun:test"

import { makeAlertWatch } from "./alerts"
import { NO_MARKS } from "./marks"

import type { ThreadListSnapshot } from "./store"

const snapshot = (state: string, end?: "quiet" | "silent") =>
  ({
    threads: [
      {
        source: "mac",
        summary: {
          id: "t1",
          title: "Watch the deploy",
          state,
          seq: 4,
          lastResult: {
            turn: "1",
            status: "success",
            subtype: "",
            at: 0,
            ...(end === undefined ? {} : { [end]: true }),
          },
        },
      },
    ],
    needsYou: new Set(),
    openCards: new Map(),
    marks: NO_MARKS,
    sources: [{ loaded: true, config: { key: "mac" } }],
    now: 0,
  }) as unknown as ThreadListSnapshot

// Bug: a quiet run, and each card of a sub-agent of Codex, alerts the Mac with
// "Done".
test("an end that is no news alerts the Mac with Done", () => {
  for (const [end, alerts] of [
    ["quiet", 0],
    ["silent", 0],
    [undefined, 1],
  ] as const) {
    const watch = makeAlertWatch()
    watch(snapshot("running"))
    watch(snapshot("running"))
    expect(watch(snapshot("idle", end))).toHaveLength(alerts)
  }
})
