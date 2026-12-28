import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

// The service worker is a plain script. The test runs it against a fake
// `self` and taps a notification.
const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8")

type Calls = string[]

type FakeWindow = {
  name: string
  navigate: (href: string) => Promise<FakeWindow | null>
  focus: () => Promise<FakeWindow>
}

/** `how` tells what navigate does: a window, null, or a rejection. */
function windowOf(
  name: string,
  how: "moves" | "null" | "rejects",
  calls: Calls,
): FakeWindow {
  const win: FakeWindow = {
    name,
    navigate: async () => {
      calls.push(`navigate ${name}`)
      if (how === "rejects") throw new TypeError("not controlled")
      return how === "null" ? null : win
    },
    focus: async () => {
      calls.push(`focus ${name}`)
      return win
    },
  }
  return win
}

async function tap(windows: FakeWindow[], calls: Calls) {
  const listeners = new Map<string, (event: unknown) => void>()
  const self = {
    location: { origin: "https://app.example.com" },
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
    clients: {
      matchAll: async () => windows,
      openWindow: async () => {
        calls.push("open")
        return null
      },
    },
  }
  new Function("self", "URL", source)(self, URL)
  let done: Promise<unknown> = Promise.resolve()
  listeners.get("notificationclick")?.({
    notification: { close: () => {}, data: { url: "/runs/1" } },
    waitUntil: (promise: Promise<unknown>) => (done = promise),
  })
  await done
}

type Shown = { title: string; body: string; data: { url: string } }

/**
 * Runs the push handler on an event and gives the shown notifications. The
 * body of each request goes to `reports`.
 */
async function receive(
  event: Record<string, unknown>,
  reports: string[] = [],
): Promise<Shown[]> {
  const listeners = new Map<string, (event: unknown) => void>()
  const shown: Shown[] = []
  const self = {
    location: { origin: "https://app.example.com" },
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
    registration: {
      showNotification: async (
        title: string,
        options: { body: string; data: { url: string } },
      ) => {
        shown.push({ title, body: options.body, data: options.data })
      },
    },
  }
  const fetch = async (path: string, init: { body: string }) => {
    reports.push(`${path} ${init.body}`)
  }
  new Function("self", "URL", "fetch", source)(self, URL, fetch)
  let done: Promise<unknown> = Promise.resolve()
  listeners.get("push")?.({
    ...event,
    waitUntil: (promise: Promise<unknown>) => (done = promise),
  })
  await done
  return shown
}

// The service sends a declarative push message, so Safari opens the page
// with no service worker. Chrome and Firefox hand that message to the push
// handler. Without this, they showed "Agents" with no text, and a tap
// opened the start page.
test("a declarative push message in the push handler shows its text and keeps its page", async () => {
  expect(
    await receive({
      data: {
        json: () => ({
          web_push: 8030,
          notification: {
            title: "Ticket #3 needs you",
            body: "acme/shop, attempt 1.",
            navigate: "https://app.example.com/runs/1",
          },
        }),
      },
    }),
  ).toEqual([
    {
      title: "Ticket #3 needs you",
      body: "acme/shop, attempt 1.",
      data: { url: "https://app.example.com/runs/1" },
    },
  ])
})

// "My iPhone shows each alert two times", or "it gets alerts, and Settings says
// that none came". Safari reads the message by itself, and its event has the
// notification and no data. No test here runs Safari.
test("a push that Safari read shows no second alert and is reported", async () => {
  const reports: string[] = []
  expect(
    await receive(
      { data: null, notification: { data: { id: "a", runner: "r" } } },
      reports,
    ),
  ).toEqual([])
  expect(reports).toEqual(['/v1/push/report {"id":"a","runner":"r"}'])
})

describe("a tap on a notification", () => {
  test("a navigate that gives null or a window went through: stop and focus it", async () => {
    const calls: Calls = []
    await tap(
      [windowOf("a", "null", calls), windowOf("b", "moves", calls)],
      calls,
    )
    expect(calls).toEqual(["navigate a", "focus a"])
    // A navigate that gives a window focuses that window too.
    const moved: Calls = []
    await tap([windowOf("a", "moves", moved)], moved)
    expect(moved).toEqual(["navigate a", "focus a"])
  })

  test("a window that rejects counts as a failure: the next one is tried", async () => {
    const calls: Calls = []
    await tap(
      [windowOf("a", "rejects", calls), windowOf("b", "moves", calls)],
      calls,
    )
    expect(calls).toEqual(["navigate a", "navigate b", "focus b"])
  })

  test("when every window rejects, a new window opens", async () => {
    const calls: Calls = []
    await tap([windowOf("a", "rejects", calls)], calls)
    expect(calls).toEqual(["navigate a", "open"])
  })
})
