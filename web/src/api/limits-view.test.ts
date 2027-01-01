import {
  codexSignInLine,
  type LimitsReading,
  limitLine,
  limitMeters,
  newestLimits,
  planLimitsReadOf,
  planUsageOf,
  quotaOfLimits,
} from "@shared/limits/limits-view"
import {
  focusManager,
  QueryClient,
  QueryObserver,
  type QueryObserverResult,
} from "@tanstack/react-query"
import { expect, test } from "bun:test"

import { planLimitsQuery, readPlanLimitsAgain } from "./limits"

import type { PlanLimits, ProviderInfo } from "@jrnxf/tiller/chat/protocol"

const now = Date.UTC(2030, 0, 1, 12, 0, 0)
const inMinutes = (minutes: number) => now / 1000 + minutes * 60

// The bug: "the composer warns about the limit of another provider" (more
// drivers issue 10, test 1). The runner keeps the windows of every provider
// of the Mac, so a Claude thread must not show the Codex 5h window, which
// does not stop it. The sentence is fixed by spec 5.8.
test("the composer warns only about the limit of the provider of the thread", () => {
  const limits: PlanLimits[] = [
    {
      provider: "codex",
      at: now / 1000,
      windows: [
        {
          window: "five_hour",
          label: "5h",
          utilization: 1,
          resetsAt: inMinutes(42),
          status: "rejected",
        },
      ],
    },
    {
      provider: "claude",
      at: now / 1000,
      windows: [
        {
          window: "five_hour",
          label: "5h",
          utilization: 0.96,
          resetsAt: inMinutes(180),
          status: "allowed_warning",
        },
      ],
    },
  ]

  // The owner asked for no line at a close window, only at a reached one.
  expect(limitLine(limits, "claude", now)).toBeNull()
  expect(limitLine(limits, "codex", now)).toEqual({
    text: "Codex: 5h limit reached. Resets in 42m.",
    reached: true,
  })
  // The bug: "the composer still warns after the 5h window reset". The app
  // holds the last answer until the next read, so a window past its reset
  // time must give no line.
  expect(limitLine(limits, "codex", now + 43 * 60_000)).toBeNull()
})

// The bug: "the app tells a user with no Codex to sign in to Codex" (more
// drivers issue 10). Usage says "Sign in to Codex to see its limits." only
// for a Codex that is installed and signed out.
test("Usage asks to sign in only to a signed-out Codex", () => {
  const codex = (notReady: ProviderInfo["notReady"]): ProviderInfo[] => [
    {
      id: "codex",
      label: "Codex",
      kind: "codex",
      ready: false,
      notReady,
      models: [],
      defaultModel: "",
      modes: [],
      defaultMode: "",
    },
  ]

  expect(codexSignInLine(codex("signed_out"), [])).toBe(true)
  expect(codexSignInLine(codex("not_installed"), [])).toBe(false)
  // A runner before `notReady` does not say why, so the app asks nothing.
  expect(codexSignInLine(codex(undefined), [])).toBe(false)
})

/** A reading of another machine, whose weekly reading of a provider is `age` minutes old. */
function mac(open: boolean, provider: string, used: number, age: number) {
  return {
    provider,
    at: inMinutes(-age),
    windows: [
      {
        window: "seven_day",
        label: "Week",
        utilization: used,
        resetsAt: inMinutes(24 * 60),
        status: "allowed" as const,
        online: open,
      },
    ],
  }
}

// The bug: "after a restart of the runner, Usage shows the last Claude number
// as a live one". The turn since then named only the 5h window, so the reading
// of the provider is new, and the one of the week is not.
test("a window of this machine says its own age once it is not live", () => {
  const home = mac(true, "claude", 0.09, 1)
  const [week] = home.windows
  const kept = [
    {
      ...home,
      windows: [
        { ...week, at: inMinutes(-180) },
        { ...week, window: "five_hour", at: inMinutes(-1) },
      ] as PlanLimits["windows"],
    },
  ]
  expect(limitMeters(kept, now).map(({ age }) => age)).toEqual(["3h ago", null])
  expect(quotaOfLimits(kept, now)?.age).toBe("3h ago")
  // The clock went back an hour after the reading, so its age is not known.
  // Two machines can also be some seconds apart, and that reading is live.
  const ahead = (minutes: number) =>
    limitMeters([mac(true, "claude", 0.09, -minutes)], now)[0]?.age
  expect(ahead(60)).toBe("15m ago")
  expect(ahead(0.5)).toBeNull()
})

// The bugs: "the phone shows the last number of a Mac that is off as a live
// one", and "it still shows it after the week reset".
test("a reading of another machine says its age once it is not live", () => {
  const live = newestLimits([mac(true, "codex", 0.41, 2)], now)
  expect(quotaOfLimits(live, now)).toMatchObject({ percent: 41, age: null })

  const off = newestLimits([mac(false, "codex", 0.41, 2)], now)
  expect(quotaOfLimits(off, now)?.age).toBe("2m ago")
  expect(limitMeters(off, now)[0]?.age).toBe("2m ago")
  // The Mac is online, but gave no new reading for hours. A phone with no
  // network also holds such an answer.
  const idle = newestLimits([mac(true, "claude", 0.41, 180)], now)
  expect(quotaOfLimits(idle, now)?.age).toBe("3h ago")

  const reset = now + 25 * 60 * 60_000
  expect(quotaOfLimits(off, reset)).toBeNull()
  expect(limitMeters(off, reset)).toEqual([])
})

// The bug: "the sidebar foot shows Codex 0% while I use Claude". An agent with
// no reading shows none: the number of another agent does not stop its thread.
test("the sidebar foot shows the week of the agent of the open thread", () => {
  const limits = [mac(true, "codex", 0.41, 1), mac(true, "claude", 0.09, 1)]
  expect(quotaOfLimits(limits, now, "claude")?.percent).toBe(9)
  expect(quotaOfLimits(limits, now, "codex")?.percent).toBe(41)
  expect(quotaOfLimits(limits, now, "gemini")).toBeNull()
  expect(quotaOfLimits(limits, now)?.percent).toBe(41)
})

// The bug: "the phone shows the plan of one account two times, or the older
// number, when two Macs use it".
test("with two Macs, the newest reading of each provider counts", () => {
  const limits = newestLimits(
    [
      mac(true, "claude", 0.3, 90),
      mac(false, "claude", 0.5, 5),
      mac(true, "codex", 0.2, 1),
    ],
    now,
  )
  expect(
    limitMeters(limits, now).map(({ key, percent, age }) => [
      key,
      percent,
      age,
    ]),
  ).toEqual([
    ["claude:seven_day", 50, "5m ago"],
    ["codex:seven_day", 20, null],
  ])
})

// The bug: machine A read its 5h window 1m ago and its week 2d ago, machine B
// read its week 30m ago, and Usage showed the week of A.
test("two machines of one account show the newest reading of each window", () => {
  const minutesAgo = (minutes: number) => inMinutes(-minutes)
  const machine = (
    account: string,
    online: boolean,
    ages: Record<string, [percent: number, minutes: number]>,
  ): LimitsReading => {
    const windows = Object.entries(ages).map(([window, [percent, age]]) => ({
      window,
      label: window,
      utilization: percent / 100,
      resetsAt: inMinutes(600),
      status: "allowed" as const,
      at: minutesAgo(age),
      online,
    }))
    const at = Math.max(...windows.map((window) => window.at))
    return { provider: "claude", account, windows, at }
  }
  const shown = (...readings: LimitsReading[]) =>
    limitMeters(newestLimits(readings, now), now).map(
      ({ key, percent, age }) => [key, percent, age],
    )
  const a = machine("one", true, { five_hour: [5, 1], seven_day: [10, 2880] })
  expect(shown(a, machine("one", false, { seven_day: [80, 30] }))).toEqual([
    ["claude:five_hour", 5, null],
    ["claude:seven_day", 80, "30m ago"],
  ])
  // The 5h window of one account beside the week of another reads as one plan.
  expect(shown(a, machine("two", true, { seven_day: [80, 30] }))).toEqual([
    ["claude:five_hour", 5, null],
    ["claude:seven_day", 10, "2d ago"],
  ])
  // The bug: a machine whose clock is 50m ahead won over a correct newer
  // reading, of the same account and of another one.
  const ahead = machine("one", true, { seven_day: [10, -50] })
  const right = [["claude:seven_day", 80, null]]
  for (const account of ["one", "two"]) {
    const correct = machine(account, true, { seven_day: [80, 5] })
    expect(shown(ahead, correct)).toEqual(right)
    expect(shown(correct, ahead)).toEqual(right)
  }
  // One window of the future does not hide that the other one is new.
  const mixed = machine("one", true, {
    five_hour: [5, 1],
    seven_day: [10, -50],
  })
  expect(shown(machine("two", true, { seven_day: [80, 5] }), mixed)).toEqual([
    ["claude:five_hour", 5, null],
    ["claude:seven_day", 10, "15m ago"],
  ])
})

// The bug: a computer slept 50m, and the page clock stood still. On wake, the
// fresh 70% of this machine looked like a reading of the future, and the 40%
// of another machine from before the sleep won and showed as a live number.
test("after a sleep, an old reading of another machine hides a fresh one", () => {
  const read = (used: number, readAt: number, answeredAt: number) => {
    const reading = mac(true, "claude", used, 0)
    return {
      data: [{ ...reading, account: "one", at: readAt / 1000 }],
      dataUpdatedAt: answeredAt,
      errorUpdatedAt: 0,
    }
  }
  const woke = now + 50 * 60_000
  const old = read(0.4, now, now)
  const fresh = read(0.7, woke, woke)
  for (const [home, other] of [
    [fresh, old],
    [old, fresh],
  ] as const) {
    const usage = planUsageOf(home, [other], now)
    const quota = quotaOfLimits(usage.limits ?? [], usage.now)
    expect(quota).toMatchObject({ percent: 70, age: null })
  }
  // No machine answers on wake: the number from before the sleep says its age.
  const off = { ...old, errorUpdatedAt: woke }
  const usage = planUsageOf(off, [off], now)
  expect(quotaOfLimits(usage.limits ?? [], usage.now)?.age).toBe("50m ago")
})

// The bug: "the limits error line turns into a skeleton every 30s" (PR 609).
// In TanStack Query 5.108 a new read of a query with no data sets its status
// back to pending, so a read that went by `isError` showed the skeleton for
// each read of the interval and of the loader.
test("a failed limits read stays failed while the app reads again", async () => {
  const client = new QueryClient()
  const observer = new QueryObserver<readonly PlanLimits[]>(client, {
    queryKey: ["protocol", "limits"],
    queryFn: () => Promise.reject(new Error("The source answered 503.")),
    retry: false,
  })
  // The observer reads the query only while it has a listener.
  const keep = observer.subscribe(() => {})
  await until(observer, (result) => result.isError)
  expect(planLimitsReadOf(observer.getCurrentResult()).failed).toBe(true)

  const again = observer.refetch()
  const during = observer.getCurrentResult()
  expect(during.fetchStatus).toBe("fetching")
  expect(planLimitsReadOf(during)).toEqual({ limits: [], failed: true })

  await again
  keep()
  client.clear()
})

/** Waits for a result of the observer that is done, then unsubscribes. */
function until<T>(
  observer: QueryObserver<T>,
  done: (result: QueryObserverResult<T>) => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    if (done(observer.getCurrentResult())) {
      resolve()
      return
    }
    const unsubscribe = observer.subscribe((result) => {
      if (!done(result)) return
      unsubscribe()
      resolve()
    })
  })
}

// The bug: "the composer limit line stays empty for 30s after the runner
// comes back" (PR 609). The first read answered 503 and does not
// retry, so only the read of the shell fills the line. A window that shows
// reads at once. A hidden window reads when it shows, not before.
test("a read again waits while the window is hidden, and reads when it shows", async () => {
  const client = new QueryClient()
  // As the app: the provider of TanStack Query mounts the client, which then
  // hears when the window shows.
  client.mount()
  const limits: PlanLimits[] = [
    { provider: "claude", at: now / 1000, windows: [] },
  ]
  const later: PlanLimits[] = [
    { provider: "codex", at: now / 1000, windows: [] },
  ]
  let reads = 0
  const observer = new QueryObserver<readonly PlanLimits[]>(client, {
    queryKey: planLimitsQuery.queryKey,
    retry: false,
    queryFn: () => {
      reads += 1
      if (reads === 1) {
        return Promise.reject(new Error("The runner answered 503."))
      }
      return Promise.resolve(reads === 2 ? limits : later)
    },
  })
  const keep = observer.subscribe(() => {})
  try {
    await until(observer, (result) => result.isError)

    focusManager.setFocused(false)
    await readPlanLimitsAgain(client)
    expect(reads).toBe(1)
    expect(planLimitsReadOf(observer.getCurrentResult()).failed).toBe(true)

    const filled = until(observer, (result) => result.data !== undefined)
    focusManager.setFocused(true)
    await filled
    expect(reads).toBe(2)
    expect(planLimitsReadOf(observer.getCurrentResult())).toEqual({
      limits,
      failed: false,
    })

    await readPlanLimitsAgain(client)
    expect(reads).toBe(3)
    expect(planLimitsReadOf(observer.getCurrentResult()).limits).toEqual(later)
  } finally {
    keep()
    focusManager.setFocused(undefined)
    client.unmount()
    client.clear()
  }
})
