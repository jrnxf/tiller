import { Database } from "bun:sqlite"
import { expect, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { claudeWindow, codexWindows, makeLimits, type Limits } from "."
import { openStore, STORE_FILE } from "../store/store"

import type { PlanLimitStatus } from "@jrnxf/tiller/chat/protocol"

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
  limits.update("claude", claude === null ? [] : [claude], undefined)
  limits.update(
    "codex",
    codexWindows({
      primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1_000 },
      secondary: null,
    }),
    undefined,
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
    undefined,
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
  limits.update("claude", reached === null ? [] : [reached], undefined)
  expect(limits.list()).toHaveLength(1)
  nowMs = 1_100_000
  expect(limits.list()).toEqual([])
})

/** One run of the runner, on the store of the folder. */
function runOn<T>(
  folder: string,
  now: () => number,
  work: (limits: Limits) => T,
): T {
  const store = openStore({ folder })
  const limits = makeLimits(now)
  const release = limits.keepIn(store.planLimits)
  try {
    return work(limits)
  } finally {
    release()
    store.close()
  }
}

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
  const run = <T>(work: (limits: Limits) => T) =>
    runOn(folder, () => nowMs, work)
  try {
    run((limits) => {
      limits.update("claude", [week, session], "A")
      limits.replace("codex", [week], "A")
      nowMs = 5_000_000
      // A turn names only the 5h window: the week keeps its older time.
      limits.update("claude", [{ ...session, utilization: 0.2 }], "A")
      // Codex answers with no window, so its last one goes.
      limits.replace("codex", [], "A")
    })
    expect(run((limits) => limits.list())).toEqual([
      {
        provider: "claude",
        account: "A",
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
      {
        provider: "claude",
        account: "A",
        at: 1_000,
        windows: [{ ...week, at: 1_000 }],
      },
    ])
    // The clock went back before the first reading, so its age is not known.
    nowMs = 990_000
    expect(run((limits) => limits.list()[0]?.at)).toBe(90)
  } finally {
    rmSync(folder, { recursive: true })
  }
})

// The bug: account A was at its weekly limit, the runner restarted, a turn of
// account B named only the 5h window, and the composer said "Claude: weekly
// limit reached".
test("a stored limit stops no turn of another account", () => {
  const folder = mkdtempSync(join(tmpdir(), "runner-limits-"))
  const window = (name: string, status: PlanLimitStatus) => ({
    window: name,
    label: name,
    utilization: status === "rejected" ? 1 : 0.1,
    resetsAt: 900_000,
    status,
  })
  const run = <T>(work: (limits: Limits) => T) =>
    runOn(folder, () => 1_000_000, work)
  const statuses = (limits: Limits) =>
    limits
      .list()
      .flatMap((one) => one.windows.map((w) => `${w.window} ${w.status}`))
  try {
    run((limits) =>
      limits.update("claude", [window("seven_day", "rejected")], "A"),
    )
    run((limits) => {
      // No agent named its account yet, so the number is no claim.
      expect(statuses(limits)).toEqual(["seven_day allowed_warning"])
      limits.signedIn("claude", "A")
      expect(statuses(limits)).toEqual(["seven_day rejected"])
    })
    run((limits) => {
      limits.update("claude", [window("five_hour", "allowed")], "B")
      expect(statuses(limits)).toEqual(["five_hour allowed"])
    })
    expect(run(statuses)).toEqual(["five_hour allowed"])
  } finally {
    rmSync(folder, { recursive: true })
  }
})

// The bug: with a full disk, the save threw into the turn. A Claude turn ended
// as failed, and a Codex turn never ended.
test("a store that takes no write keeps the limits of the turn in memory", () => {
  const limits = makeLimits(() => 1_000_000)
  limits.keepIn({
    list: () => [],
    save: () => {
      throw new Error("database or disk is full")
    },
  })
  const logged = spyOn(console, "error").mockImplementation(() => {})
  try {
    const week = {
      window: "seven_day",
      label: "Week",
      utilization: 0.3,
      resetsAt: 900_000,
      status: "allowed" as const,
    }
    limits.update("claude", [week], "A")
    limits.update("claude", [week], "A")
    expect(limits.list()).toHaveLength(1)
    // One line, and it holds no window: the windows describe the account.
    expect(logged.mock.calls.map(String)).toEqual([
      "The plan limits could not go to the store.,Error: database or disk is full",
    ])
  } finally {
    logged.mockRestore()
  }
})

// The bug: one damaged row of the plan limits stopped the start of the runner.
test("a damaged row stops neither the start nor the limits of another provider", () => {
  const folder = mkdtempSync(join(tmpdir(), "runner-limits-"))
  const week = {
    window: "seven_day",
    label: "Week",
    utilization: 0.3,
    resetsAt: 900_000,
    status: "allowed" as const,
  }
  const logged = spyOn(console, "error").mockImplementation(() => {})
  try {
    runOn(
      folder,
      () => 1_000_000,
      (limits) => {
        limits.update("claude", [week], "A")
        limits.update("codex", [week], "A")
      },
    )
    for (const damaged of ["not-json", '[{"window":"seven_day"}]']) {
      const side = new Database(join(folder, STORE_FILE))
      side.run("UPDATE plan_limits SET windows = ? WHERE provider = 'codex'", [
        damaged,
      ])
      side.close()
      const kept = runOn(
        folder,
        () => 1_000_000,
        (limits) => limits.list(),
      )
      expect(kept.map(({ provider }) => provider)).toEqual(["claude"])
    }
    // The error of a JSON parse holds a part of the row, so it stays out.
    expect(logged.mock.calls).toEqual([
      ["A row of the plan limits is damaged. The runner starts without it."],
      ["A row of the plan limits is damaged. The runner starts without it."],
    ])
  } finally {
    logged.mockRestore()
    rmSync(folder, { recursive: true })
  }
})
