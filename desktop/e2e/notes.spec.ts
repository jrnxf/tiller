// The hidden Electron check of an edited note (notes issue 04). Value
// score: 65. The owner edits the comment of a note from its chip, then
// sends: the agent must get the edited comment. Two bugs sent the old one.
// The popover of a chip is portaled, but it sits inside the composer form
// in the React tree, so its "Save" sent the whole message. And Cmd+Enter
// sent before the edit reached the composer. Only the real composer, the
// real popover and the real send prove it.
//
// The fake runner serves one ended thread, as the runner writes it, and
// keeps each command in its log.

import { formatCursor, threadStateSchema } from "@jrnxf/tiller/chat/protocol"
import { expect, test, type Page } from "@playwright/test"

import {
  fakeSummary,
  sse,
  startFakeRunner,
  type FakeRoute,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

const THREAD = "7e3a6c9d-4f5b-4a1c-8d2e-2b3c4d5e6f70"
const MODEL = "claude-opus-5-5"
const START = Date.UTC(2026, 11, 20, 9)
const ANSWER = "The split timer waits for the first rider, then it stops."

type Entry = { turn?: string; event: { type: string; [key: string]: unknown } }

const entries: Entry[] = [
  {
    event: {
      type: "thread.start",
      runner: "runner-fake",
      title: "Why the timer stops",
      place: { repository: "example/race-timer", branch: "main" },
      provider: "claude",
      model: MODEL,
      permissionMode: "default",
    },
  },
  {
    turn: "t0",
    event: { type: "user.message", text: "Why does the timer stop?" },
  },
  {
    turn: "t0",
    event: {
      type: "run.start",
      model: MODEL,
      tools: ["Read"],
      sessionId: "session-t0",
      resumed: false,
    },
  },
  { turn: "t0", event: { type: "step.start", step: 1, kind: "text" } },
  {
    turn: "t0",
    event: {
      type: "step.end",
      step: 1,
      kind: "text",
      status: "done",
      durationMs: 1000,
      text: ANSWER,
    },
  },
  {
    turn: "t0",
    event: {
      type: "result",
      status: "success",
      subtype: "success",
      stopReason: null,
      terminalReason: null,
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
]

// A second thread: a long answer, then a sent message with three notes (notes
// issue 08). Note 1 is on the start of the answer, note 2 on an entry out of
// the loaded range, and note 3 has a kind that the app does not know.
const NOTED = "8f4b7d0e-5a6c-4b2d-9e3f-3c4d5e6f7081"
const LONG = [
  "The split timer waits for the first rider.",
  ...Array.from({ length: 40 }, (_, n) => `Lap ${n + 1} of the race log.`),
].join("\n\n")
const notedEntries: Entry[] = [
  ...entries.map((entry) =>
    entry.event.type === "step.end"
      ? { ...entry, event: { ...entry.event, text: LONG } }
      : entry,
  ),
  {
    turn: "t1",
    event: {
      type: "user.message",
      text: "See the notes.",
      notes: [
        {
          id: "n1",
          text: "Which rider?",
          on: {
            kind: "text",
            seq: 5,
            start: 0,
            end: 15,
            quote: "The split timer",
            prefix: "",
            suffix: " waits for the first",
          },
        },
        {
          id: "n2",
          text: "",
          on: {
            kind: "text",
            seq: 999,
            start: 0,
            end: 22,
            quote: "an answer of long ago",
            prefix: "",
            suffix: "",
          },
        },
        {
          id: "n3",
          text: "Round this corner",
          on: { kind: "shape", quote: "the red box" },
        },
      ],
    },
  },
]
const logs: Record<string, Entry[]> = {
  [THREAD]: entries,
  [NOTED]: notedEntries,
}

/** `GET /v1/threads/:thread/events`: the state, each entry, then `live`. */
const threadEvents: FakeRoute = {
  method: "GET",
  path: /^\/v1\/threads\/([^/]+)\/events$/,
  handle: ({ response, match }) => {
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
    for (const [index, { turn, event }] of (
      logs[match[1] ?? ""] ?? []
    ).entries()) {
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
          formatCursor({ log: THREAD, seq }),
        ),
      )
    }
    response.write(sse("live", { type: "live" }))
  },
}

let runner: FakeRunner
let hidden: HiddenApp
let page: Page

test.beforeAll(async () => {
  runner = await startFakeRunner({
    routes: [threadEvents],
    script: true,
    threads: [
      fakeSummary({
        id: THREAD,
        title: "Why the timer stops",
        place: { repository: "example/race-timer", branch: "main" },
        lastAt: START,
      }),
      fakeSummary({
        id: NOTED,
        title: "The notes of the timer",
        place: { repository: "example/race-timer", branch: "main" },
        lastAt: START,
      }),
    ],
  })
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  ;({ page } = hidden)
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

/** The comment of each note of each message that the window sent. */
function sentComments(): string[][] {
  return runner.requests
    .filter((r) => r.path === `/v1/threads/${THREAD}/commands`)
    .map(
      (r) => JSON.parse(r.body) as { draft?: { notes?: { text: string }[] } },
    )
    .filter((body) => body.draft !== undefined)
    .map((body) => (body.draft?.notes ?? []).map((note) => note.text))
}

/** Selects `words` in the answer, as a drag of the owner does. */
async function selectInAnswer(words: string): Promise<void> {
  await page.locator("[data-slot=thread-answer]").evaluate((answer, words) => {
    const walker = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(words) ?? -1
      if (at === -1) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + words.length)
      document.getSelection()?.removeAllRanges()
      document.getSelection()?.addRange(range)
      return
    }
    throw new Error(`The answer has no "${words}".`)
  }, words)
}

/** Adds a note on `words` with `comment` to the tray. */
async function addNote(words: string, comment: string): Promise<void> {
  await selectInAnswer(words)
  await page.locator("[data-slot=add-note]").click()
  const field = page.getByRole("textbox", { name: "Comment" })
  await field.fill(comment)
  await field.press("Enter")
  await expect(field).toHaveCount(0)
}

/** Opens the popover of the first chip and writes `comment` in its field. */
async function editFirstChip(comment: string) {
  await page
    .locator("[data-slot=note-chip]")
    .first()
    .getByRole("button", { name: /Edit the note/ })
    .click()
  const field = page.getByRole("textbox", { name: "Comment" })
  await field.fill(comment)
  return field
}

test("an edited note sends with its edited comment", async () => {
  await page.goto(`app://app/threads/${THREAD}`)
  await expect(page.locator("[data-slot=thread-answer]")).toContainText(
    "first rider",
  )

  // "Save" changes the note in the tray, and sends nothing.
  await addNote("split timer", "bold")
  await editFirstChip("bold-saved")
  await page.getByRole("button", { name: "Save" }).click()
  await expect(page.getByRole("textbox", { name: "Comment" })).toHaveCount(0)
  await expect(page.locator("[data-slot=note-chip]")).toHaveCount(1)
  expect(sentComments()).toEqual([])

  // The button by a selection counted as an open dialog, so the letters of
  // the owner got lost.
  const message = page.getByRole("textbox", { name: "Message" })
  await message.blur()
  await selectInAnswer("first rider")
  await expect(page.locator("[data-slot=add-note]")).toBeVisible()
  await page.keyboard.type("See the note.")
  await expect(message).toHaveText("See the note.")
  await message.press("Enter")
  await expect.poll(sentComments).toEqual([["bold-saved"]])
  await expect(page.locator("[data-slot=note-chip]")).toHaveCount(0)

  // Cmd+Enter in the field saves the note and sends the message with it.
  await addNote("first rider", "rider")
  const field = await editFirstChip("rider-sent")
  await field.press("ControlOrMeta+Enter")
  await expect.poll(sentComments).toEqual([["bold-saved"], ["rider-sent"]])
})

// Value score: 62. The click is the only way from a note to its target. It
// needs the real layout and scroll of the thread and the real registry of
// note targets, which no unit test reaches.
test("a click on a note of a sent message marks its target for 2s", async () => {
  await page.goto(`app://app/threads/${NOTED}`)
  const rows = page.locator("[data-slot=note-row]")
  await expect(rows).toHaveCount(3)

  /** The marked text, and whether it shows in the window. */
  const mark = () =>
    page.evaluate(() => {
      const range = [...(CSS.highlights.get("tiller-note-pending") ?? [])][0]
      if (!(range instanceof Range)) return null
      const box = range.getBoundingClientRect()
      return {
        text: range.toString(),
        shown: box.top >= 0 && box.bottom <= window.innerHeight,
      }
    })
  expect(await mark()).toBeNull()
  // The thread grows in the frame after the click, as a late font or image
  // does. The view, which follows the end, must not go back to the end.
  // The window of the check never shows, so it gets no frames on Linux, and
  // a smooth scroll there never moves. So on Linux the jump is instant. On a
  // Mac the scroll stays smooth: there the old code failed 3 runs of 3, and
  // with an instant jump only 1 run of 3.
  if (process.platform === "linux") {
    await page.emulateMedia({ reducedMotion: "reduce" })
  }
  await page.evaluate(() => {
    document.addEventListener(
      "click",
      () =>
        requestAnimationFrame(() =>
          document.querySelector("[data-slot=note-list]")?.append(
            Object.assign(document.createElement("div"), {
              style: "height:1px",
            }),
          ),
        ),
      { capture: true, once: true },
    )
  })
  await rows.nth(0).getByRole("button").click()
  await expect.poll(mark).toEqual({ text: "The split timer", shown: true })
  await expect.poll(mark, { timeout: 4000 }).toBeNull()
})
