import { mergedPhoneGroups } from "@jrnxf/tiller/chat/client"
import {
  PROTOCOL_VERSION,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import { createCopies } from "./copies"
import { testPhone } from "./phone.fixtures"
import { createMachines, machineKey } from "./store"
import { appThreads } from "./threads"

import type { Fetch } from "@jrnxf/tiller/chat/client"

const THREAD = "00000000-0000-4000-8000-000000000001"
const now = Date.now()

const thread = (runner: string, more: Partial<ThreadSummary>) => ({
  id: THREAD,
  runner,
  title: `A thread of ${runner}`,
  state: "idle",
  needsYou: false,
  place: { repository: "example/games", branch: "main" },
  provider: "claude",
  model: "claude-opus-5-5",
  firstAt: now,
  lastAt: now,
  seq: 4,
  archived: false,
  ...more,
})

const approval = {
  type: "approval",
  id: "approval-1",
  toolName: "Bash",
  effect: "It pushes a branch.",
  input: { command: "git push" },
}

/** A phone with these runners. Each one has these threads, with the same ids. */
function phone(
  runners: readonly string[],
  more: Partial<ThreadSummary> = {},
  ids: readonly string[] = [THREAD],
) {
  const threads = (runner: string) =>
    ids.map((id) => thread(runner, { ...more, id }))
  const sent: string[] = []
  const send: Fetch = async (input, init) => {
    const { host, pathname } = new URL(input)
    const runner = host.split(".")[0] ?? ""
    if (init?.method === "POST") {
      sent.push(`${runner} ${pathname}`)
      const { id } = JSON.parse(String(init.body)) as { id: string }
      return Response.json({ command: id, state: "accepted" })
    }
    if (pathname === "/v1/info") {
      return Response.json({
        kind: "runner",
        id: runner,
        name: runner,
        versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
      })
    }
    if (pathname === "/v1/threads") {
      return Response.json({ threads: threads(runner), next: null })
    }
    const entries =
      pathname === "/v1/threads/events"
        ? threads(runner).map((summary) => ["thread", { summary }])
        : [["approval", approval]]
    const entry = entries
      .map(
        ([type, data]) =>
          `event: ${type}\nid: 4\ndata: ${JSON.stringify(data)}\n\n`,
      )
      .join("")
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(`${entry}event: live\ndata: {}\n\n`),
        )
        init?.signal?.addEventListener("abort", () => controller.close())
      },
    })
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    })
  }
  const items = runners.map((runner) =>
    JSON.stringify({
      runner,
      url: `https://${runner}.example.com`,
      name: runner,
      device: "phone",
      credential: "bearer",
    }),
  )
  const device = testPhone().start()
  const machines = createMachines({
    vault: { all: () => items, save() {}, remove() {} },
    forget: async () => undefined,
    send,
    copies: createCopies(device),
  })
  return { threads: appThreads(machines, device), sent }
}

type Threads = ReturnType<typeof phone>["threads"]

/** Waits until the lists of the phone are as the caller says. */
function until(threads: Threads, isSo: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const look = () => {
      if (!isSo()) return
      stop()
      resolve()
    }
    const stop = threads.subscribe(look)
    look()
  })
}

// The bug: a thread that came to a second machine (a copy of the store of the
// runner) shows one time, and its Settle goes to the wrong machine.
test("two machines with the same thread id stay apart", async () => {
  const { threads, sent } = phone(["laptop", "studio"])
  threads.follow()
  await until(threads, () =>
    threads.snapshot().every((one) => one.threads.threads.length === 1),
  )
  const groups = mergedPhoneGroups(
    threads.snapshot().map((one) => one.threads),
    now,
  )
  expect(groups.active.map(({ source }) => source).toSorted()).toEqual([
    machineKey("laptop"),
    machineKey("studio"),
  ])
  await threads.of(machineKey("studio"))?.settle(THREAD)
  expect(sent).toEqual([`studio /v1/threads/${THREAD}/commands`])
  threads.pause()
})

// The bug: each return to the app took the command and Approve off a card
// until its stream was there again, and the list jumped two times.
test("a card keeps its request while the app is in the background", async () => {
  const { threads } = phone(["studio"], { state: "waiting", needsYou: true })
  const card = () => threads.snapshot()[0]?.threads.openCards.get(THREAD)
  threads.follow()
  await until(threads, () => card() !== undefined)
  threads.pause()
  expect(card()?.id).toBe("approval-1")
})

// The bug: a machine gives two card streams at a time, so the third thread
// that waited showed "Waits" with no Approve until the owner scrolled.
test("each thread that waits gets its card", async () => {
  const ids = [1, 2, 3, 4, 5].map((n) => THREAD.replace(/1$/, String(n)))
  const { threads } = phone(["studio"], { state: "waiting" }, ids)
  threads.follow()
  await until(
    threads,
    () => threads.snapshot()[0]?.threads.openCards.size === ids.length,
  )
  threads.pause()
})

// The bug: a thread that began to wait came first as a card with only Open,
// and changed to its request some ms later.
test("a thread is no card before its request is here", async () => {
  const { threads } = phone(["studio"], { state: "waiting", needsYou: true })
  const cards: boolean[] = []
  const stop = threads.subscribe(() => {
    for (const { threads: list } of threads.snapshot()) {
      if (list.needsYou.has(THREAD)) cards.push(list.openCards.has(THREAD))
    }
  })
  threads.follow()
  await until(threads, () => cards.includes(true))
  stop()
  threads.pause()
  expect(cards).not.toContain(false)
})
