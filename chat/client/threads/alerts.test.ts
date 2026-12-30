import { expect, test } from "bun:test"

import { makeAlertWatch } from "./alerts"
import { NO_MARKS } from "./marks"

import type { ThreadListSnapshot } from "./store"

const snapshot = (state: string, quiet?: boolean) =>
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
            quiet,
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

test("a quiet run alerts the Mac with Done", () => {
  for (const [quiet, alerts] of [
    [true, 0],
    [undefined, 1],
  ] as const) {
    const watch = makeAlertWatch()
    watch(snapshot("running"))
    watch(snapshot("running"))
    expect(watch(snapshot("idle", quiet))).toHaveLength(alerts)
  }
})
