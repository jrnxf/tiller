// The hidden Electron check of the scroll position of a long thread
// (decision 0013, thread screens issue 10). Value score: 70. The seen mark
// check of the place it opens at (protocol 5.16) adds 65. The owner
// scrolls up in a long thread to read, opens another thread, and comes
// back: the thread must open where they left it, not at its end, and the
// composer must not take the focus over that place (spec 5.9). Only a real
// layout proves it: the scroller of the conversation follows the end until
// a jump to a message stops it, and the cut turn line reads that mode.
//
// The fake runner serves the log of two threads of its own, as the runner
// writes it, so the window reads them through the bridge.

import {
  formatCursor,
  threadStateSchema,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { expect, test, type Page } from "@playwright/test"

import {
  fakeSummary,
  sse,
  startFakeRunner,
  type FakeRoute,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

import type { ServerResponse } from "node:http"

const LONG = "5c1e4a7b-2d3f-4e8a-9b6c-0f1a2b3c4d5e"
const SHORT = "6d2f5b8c-3e4a-4f9b-8c7d-1a2b3c4d5e6f"
const MODEL = "claude-opus-5-5"
const START = Date.UTC(2026, 11, 20, 9)

const PARAGRAPH =
  "The split timer reads the clock of the first rider, and the second rider waits for it. "

type Event = { type: string } & Record<string, unknown>
type Entry = { turn?: string; event: Event }

/**
 * The log of a thread of `turns` turns, each with a long answer. A restart
 * of the runner cut the last turn, which waits for the owner: its line gives
 * the composer the focus while the view follows the end.
 */
function log(title: string, turns: number): Entry[] {
  const entries: Entry[] = [
    {
      event: {
        type: "thread.start",
        runner: "runner-fake",
        title,
        place: { repository: "example/race-timer", branch: "main" },
        provider: "claude",
        model: MODEL,
        permissionMode: "default",
      },
    },
  ]
  for (let n = 0; n < turns; n++) {
    const turn = `t${n}`
    const last = n === turns - 1
    entries.push(
      {
        turn,
        event: {
          type: "user.message",
          text: `Question ${n}: why does the timer stop?`,
        },
      },
      {
        turn,
        event: {
          type: "run.start",
          model: MODEL,
          tools: ["Read"],
          sessionId: `session-${turn}`,
          resumed: false,
        },
      },
      { turn, event: { type: "step.start", step: 1, kind: "text" } },
      {
        turn,
        event: {
          type: "step.end",
          step: 1,
          kind: "text",
          status: "done",
          durationMs: 1000,
          text: PARAGRAPH.repeat(6),
        },
      },
      {
        turn,
        event: {
          type: "result",
          status: last ? "error" : "success",
          subtype: last ? "runner_restart_approval" : "success",
          stopReason: null,
          terminalReason: last ? "runner_restart" : null,
          totalCostUsd: null,
          costIsEstimate: true,
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            thinkingTokens: 0,
          },
          text: null,
          structuredOutput: null,
          errors: [],
        },
      },
    )
  }
  return entries
}

const LOGS = new Map([
  [LONG, log("A long thread", 24)],
  [SHORT, log("A short thread", 1)],
])

function summary(id: string, title: string, minutes: number): ThreadSummary {
  return fakeSummary({
    id,
    title,
    place: { repository: "example/race-timer", branch: "main" },
    lastAt: START + minutes * 60_000,
  })
}

/** The open event stream of each thread, for an entry that comes later. */
const streams = new Map<string, ServerResponse>()

/**
 * `GET /v1/threads/:thread/events`: the state, each entry, then `live`. The
 * stream stays open, as the runner keeps it.
 */
const threadEvents: FakeRoute = {
  method: "GET",
  path: /^\/v1\/threads\/([^/]+)\/events$/,
  handle: ({ response, match }) => {
    const id = match[1] ?? ""
    const entries = LOGS.get(id)
    if (entries === undefined) {
      response.writeHead(404, { "content-type": "application/json" })
      response.end(
        JSON.stringify({ code: "thread_unknown", message: "No such thread." }),
      )
      return
    }
    const state = threadStateSchema.parse({
      state: "idle",
      can: {
        send: { whileBusy: "queue", interrupt: true },
        cancel: false,
        approvals: true,
        attachments: false,
      },
      options: [],
      queued: [],
    })
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
    })
    response.write(sse("clock", { type: "clock", now: Date.now() }))
    response.write(sse("session", { ...state, type: "session" }))
    for (const [index, { turn, event }] of entries.entries()) {
      const seq = index + 1
      response.write(
        sse(
          event.type,
          {
            ...event,
            seq,
            loggedAt: START + seq * 1000,
            ...(turn === undefined ? {} : { turnId: turn }),
          },
          formatCursor({ log: id, seq }),
        ),
      )
    }
    response.write(sse("live", { type: "live" }))
    streams.set(id, response)
  },
}

/**
 * `POST /v1/threads/:thread/commands`: accepts each command. A sent message
 * comes back on the open stream as the `user.message` of its draft, as the
 * runner writes it.
 */
const commands: FakeRoute = {
  method: "POST",
  path: /^\/v1\/threads\/([^/]+)\/commands$/,
  handle: ({ request, response, match }) => {
    const id = match[1] ?? ""
    const body = JSON.parse(request.body) as {
      id: string
      type: string
      draft?: { id: string; text: string }
    }
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ command: body.id, state: "accepted" }))
    const entries = LOGS.get(id)
    if (
      body.type !== "message.send" ||
      body.draft === undefined ||
      entries === undefined
    ) {
      return
    }
    const turn = `t${entries.length}`
    const event = {
      type: "user.message",
      text: body.draft.text,
      draftId: body.draft.id,
    }
    entries.push({ turn, event })
    const seq = entries.length
    streams
      .get(id)
      ?.write(
        sse(
          event.type,
          { ...event, seq, loggedAt: START + seq * 1000, turnId: turn },
          formatCursor({ log: id, seq }),
        ),
      )
  },
}

let runner: FakeRunner
let hidden: HiddenApp
let page: Page

test.beforeAll(async () => {
  runner = await startFakeRunner({
    routes: [threadEvents, commands],
    script: true,
    threads: [
      summary(LONG, "A long thread", 2),
      summary(SHORT, "A short thread", 1),
    ],
  })
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  ;({ page } = hidden)
  // The details card narrows the text only in a window of about this width. A
  // wider one moves the text and keeps its lines, so the place stays by luck.
  await page.setViewportSize({ width: 1280, height: 945 })
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

/**
 * The `seq` of each seen mark of a thread that reached the runner. A write
 * with `quiet` only holds the push back, and marks nothing (protocol 5.16).
 */
function seenWrites(thread: string): number[] {
  return runner.requests
    .filter(
      ({ method, path }) =>
        method === "PUT" && path === `/v1/threads/${thread}/seen`,
    )
    .map(({ body }) => JSON.parse(body) as { seq: number; quiet?: unknown })
    .filter(({ quiet }) => quiet === undefined)
    .map(({ seq }) => seq)
}

/** The id of the first message that shows at the top of the thread view. */
function topMessage(): Promise<string | null> {
  return page.evaluate(() => {
    const view = document.querySelector<HTMLElement>(
      '[data-slot="thread-view"] [aria-label="Thread"]',
    )
    if (view === null) return null
    const top = view.getBoundingClientRect().top
    for (const item of view.querySelectorAll<HTMLElement>(
      "[data-message-id]",
    )) {
      if (item.getBoundingClientRect().bottom > top + 1) {
        return item.dataset.messageId ?? null
      }
    }
    return null
  })
}

test("a thread opens at the message the owner left at the top", async () => {
  await page.goto(`app://app/threads/${LONG}`)
  const view = page.locator('[data-slot="thread-view"] [aria-label="Thread"]')
  await expect(view.locator("[data-message-id]")).toHaveCount(24)
  // It opens at its end, and the line of the cut turn gives the composer
  // the focus.
  await expect.poll(topMessage).not.toBe("t0")
  await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused()

  // Wait for the listener to be in place before sending the wheel. The
  // whole scroll can finish while Playwright is still resolving the locator.
  await view.hover()
  await using scroll = await view.evaluateHandle((element) => ({
    ended: new Promise<void>((resolve) => {
      element.addEventListener("scrollend", () => resolve(), { once: true })
    }),
  }))
  await page.mouse.wheel(0, -2000)
  await scroll.evaluate(({ ended }) => ended)
  const left = await topMessage()
  expect(left).not.toBeNull()
  expect(left).not.toBe("t0")

  // Another thread, then back, in the window. The long thread gets new
  // entries while the owner is away.
  await page
    .getByRole("link", { name: /A short thread/ })
    .first()
    .click()
  await page.waitForURL(`app://app/threads/${SHORT}`)
  await expect(view.locator("[data-message-id]")).toHaveCount(1)
  // It opened at its end, so it marked itself as seen. That write waits up
  // to 2s (protocol 5.16).
  await expect.poll(() => seenWrites(LONG)).toEqual([12])
  const seenBefore = seenWrites(LONG)
  const long = runner.threads.find((thread) => thread.id === LONG)
  if (long !== undefined) runner.write({ ...long, seq: long.seq + 4 })
  await page
    .getByRole("link", { name: /A long thread/ })
    .first()
    .click()
  await page.waitForURL(`app://app/threads/${LONG}`)
  await expect(view.locator("[data-message-id]")).toHaveCount(24)

  // The same message is at the top, and the composer has no focus.
  await expect.poll(topMessage).toBe(left)
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  )
  expect(await topMessage()).toBe(left)
  await expect(page.getByRole("textbox", { name: "Message" })).not.toBeFocused()

  // The view is not at its end, so the new entries stay new: no seen mark
  // goes out, past the 2s of a write that waits (protocol 5.16).
  await page.waitForTimeout(2500)
  expect(seenWrites(LONG)).toEqual(seenBefore)
})

// Value 74: the owner reads up a long thread, types, then sends. Typing must
// not move the view, and the send must show the new message at the end, as
// comparable chats do. Only a real layout proves it: the scroller stops
// following the end when the owner scrolls up. The thread opens again at the
// message the owner left at the top, so the view does not follow the end. The
// jump to that message is done before the send. A send while the jump waits
// is a check of thread-pages.spec.ts.
test("a send while scrolled up must show the new message at the end", async () => {
  await page.goto(`app://app/threads/${LONG}`)
  const view = page.locator('[data-slot="thread-view"] [aria-label="Thread"]')
  const items = view.locator("[data-message-id]")
  await expect(items).toHaveCount(24)
  await view.hover()
  await using scroll = await view.evaluateHandle((element) => ({
    ended: new Promise<void>((resolve) => {
      element.addEventListener("scrollend", () => resolve(), { once: true })
    }),
  }))
  await page.mouse.wheel(0, -2000)
  await scroll.evaluate(({ ended }) => ended)
  const left = await topMessage()
  await page
    .getByRole("link", { name: /A short thread/ })
    .first()
    .click()
  await page.waitForURL(`app://app/threads/${SHORT}`)
  await page
    .getByRole("link", { name: /A long thread/ })
    .first()
    .click()
  await page.waitForURL(`app://app/threads/${LONG}`)
  await expect.poll(topMessage).toBe(left)

  const gap = () =>
    view.evaluate((element) =>
      Math.round(
        element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
  const field = page.getByRole("textbox", { name: "Message" })
  await field.click()
  await field.pressSequentially("Does the timer stop now?")
  expect(await topMessage()).toBe(left)

  await field.press("Enter")
  await expect(items).toHaveCount(25)
  await expect(items.last()).toContainText("Does the timer stop now?")
  await expect(items.last()).toBeInViewport()
  await expect.poll(gap).toBeLessThanOrEqual(8)

  // Leave the runner as the next tests expect it: no entry and no request
  // of this send.
  LOGS.get(LONG)?.pop()
  runner.requests.splice(0)
})

// Value 82: cross the real editor, picker and command boundary. Losing the
// target on send leaves the agent with just a title.
test("sending a picked chip must preserve its Markdown link", async () => {
  await page.goto(`app://app/threads/${LONG}`)
  const field = page.getByRole("textbox", { name: "Message" })
  await field.fill("Read @short")
  await page.getByRole("option", { name: "A short thread" }).click()
  await field.press("Enter")
  await expect
    .poll(() => {
      const request = runner.requests.find(
        (r) => r.path === `/v1/threads/${LONG}/commands`,
      )
      return request && JSON.parse(request.body).draft.text
    })
    .toBe(`Read [A short thread](tiller://threads/${SHORT})`)
})

// Value 75: browser selection and Backspace can leave a partial link in
// the draft. A string parser alone cannot prove how the editor deletes it.
test("Backspace must remove the whole pasted chip without leaving a partial link", async () => {
  await page.goto(`app://app/threads/${SHORT}`)
  const field = page.getByRole("textbox", { name: "Message" })
  await field.fill("Read ")
  await field.evaluate((element, link) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData("text/plain", link)
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    )
  }, `tiller://threads/${LONG}`)
  await expect(field).toContainText("A long thread")
  await field.press("Backspace")
  await expect(field).toHaveText("Read")
})
