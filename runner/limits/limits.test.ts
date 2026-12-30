import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { claudeWindow, codexWindows, makeLimits, type Limits } from "."
import { openStore } from "../store/store"

test("a Codex window at 95% shows as allowed", () => {
  const windows = codexWindows({
    primary: { usedPercent: 95, windowDurationMins: 300, resetsAt: 1_000 },
    secondary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt: 2_000 },
  })
  expect(windows).toEqual([
    {
      window: "five_hour",
      label: "5h",
      utilization: 0.95,
      resetsAt: 1_000,
      status: "allowed_warning",
    },
    {
      window: "seven_day",
      label: "Week",
      utilization: 0.4,
      resetsAt: 2_000,
      status: "allowed",
    },
  ])
})

test("the Claude limits of the last turn are lost when a Codex turn updates its own", () => {
  const limits = makeLimits(() => 500_000)
  const claude = claudeWindow({
    window: "seven_day",
    utilization: 0.3,
    resetsAt: 3_000,
    status: "allowed",
  })
  limits.update("claude", claude === null ? [] : [claude])
  limits.update(
    "codex",
    codexWindows({
      primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1_000 },
      secondary: null,
    }),
  )
  // A sparse Codex update names one window, and the other stays.
  limits.update(
    "codex",
    codexWindows({
      primary: null,
      secondary: {
        usedPercent: 20,
        windowDurationMins: 10_080,
        resetsAt: 2_000,
      },
    }),
  )
  const byProvider = Object.fromEntries(
    limits
      .list()
      .map((one) => [one.provider, one.windows.map((w) => w.window)]),
  )
  expect(byProvider).toEqual({
    claude: ["seven_day"],
    codex: ["five_hour", "seven_day"],
  })
})

test("a Claude 5h limit that reset still shows as reached", () => {
  let nowMs = 1_000_000
  const limits = makeLimits(() => nowMs)
  const reached = claudeWindow({
    window: "five_hour",
    utilization: 1,
    resetsAt: 1_100,
    status: "rejected",
  })
  limits.update("claude", reached === null ? [] : [reached])
  expect(limits.list()).toHaveLength(1)
  nowMs = 1_100_000
  expect(limits.list()).toEqual([])
})

// The bug: "after a restart of the runner, Usage and the sidebar foot forget
// Claude until its next turn". The store of the first run is closed and opened
// again, as at a restart.
test("the last Claude limits are there after a restart, each with its own age", () => {
  const folder = mkdtempSync(join(tmpdir(), "runner-limits-"))
  let nowMs = 1_000_000
  const window = (name: string, utilization: number, resetsAt: number) => ({
    window: name,
    label: name,
    utilization,
    resetsAt,
    status: "allowed" as const,
  })
  const week = window("seven_day", 0.3, 900_000)
  const session = window("five_hour", 0.1, 10_000)
  /** One run of the runner, on the store of the folder. */
  function run<T>(work: (limits: Limits) => T): T {
    const store = openStore({ folder })
    const limits = makeLimits(() => nowMs)
    const release = limits.keepIn(store.planLimits)
    try {
      return work(limits)
    } finally {
      release()
      store.close()
    }
  }
  try {
    run((limits) => {
      limits.update("claude", [week, session])
      limits.replace("codex", [week])
      nowMs = 5_000_000
      // A turn names only the 5h window: the week keeps its older time.
      limits.update("claude", [{ ...session, utilization: 0.2 }])
      // Codex answers with no window, so its last one goes.
      limits.replace("codex", [])
    })
    expect(run((limits) => limits.list())).toEqual([
      {
        provider: "claude",
        at: 5_000,
        windows: [
          { ...week, at: 1_000 },
          { ...session, utilization: 0.2, at: 5_000 },
        ],
      },
    ])
    // The 5h window reset while the runner was off.
    nowMs = 11_000_000
    expect(run((limits) => limits.list())).toEqual([
      { provider: "claude", at: 1_000, windows: [{ ...week, at: 1_000 }] },
    ])
  } finally {
    rmSync(folder, { recursive: true })
  }
})
