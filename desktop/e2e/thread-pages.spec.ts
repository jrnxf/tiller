// The hidden Electron check of a history page that lands above the turns
// the owner reads (thread protocol 5.13 and 5.14, issue 07). Value score:
// 65. The view opens with the last 2 turns and loads the earlier turns one
// page at a time when the owner scrolls up. When a page lands, the turn at
// the top must stay where it was: a view that jumps loses the place of the
// reader. Only a real layout proves it, because the scroller keeps the
// place from the heights that the browser measures.
//
// The second check: the view opens again at the message the owner left at
// the top (decision 0013) when that message is in a turn before the tail.
// Value score: 62. The view must load the pages up to that turn, and a
// view that opens at the end loses the place on each long thread. A page
// that lands just after the jump must not take the view back (a race that
// the Linux CI found), so the check forces that order.
//
// The third check: a press in the side margin of the view while the first
// page lands keeps the restore. Value score: 62. A click on the view while
// it opens dropped the jump, and the view opened at the wrong turn (10 of 10
// runs before the fix). Only a real pointer, layout and scroll prove it.
//
// The fourth check: a drag of the scrollbar thumb while the first page
// waits cancels the restore. Value score: 60. A drag is a scroll of the
// owner, as in Chromium, so the jump must not come. It guards the press
// rule of the third check, which lets the scroll of a page through.
//
// The fifth check: a restore into an older turn shows only the skeleton of
// the turns until the jump (thread protocol issue 17). Value score: 60. The
// view showed the tail, then each page that landed, then the kept turn: two
// moves of turns that are not the owner's place. Only painted frames of a
// real layout prove it.
//
// The fake runner serves the tail and the pages of a log of its own, cut by
// the same functions as the runner, and holds the first page until the
// check lets it go.

import {
  entryFrame,
  formatCursor,
  pageOf,
  parseCursor,
  readPageTurns,
  readTail,
  tailOf,
  threadStateSchema,
  type Entry,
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

const ID = "8a4c2e6f-1b3d-4f5a-9c7e-2d4f6a8b0c1e"
const MODEL = "claude-opus-5-5"
const START = Date.UTC(2026, 11, 20, 9)
// Each page takes about 3s on the Linux CI, where frames come about 1s
// apart. With 30 turns the restore check took 26s of its 30s there. A restore
// reads 20 turns at a time: 2 turns are the tail, 20 are the read back to
// turn 1, and turn 0 is the page that lands after the jump.
const TURNS = 23

const PARAGRAPH =
  "The split timer reads the clock of the first rider, and the second rider waits for it. "

const USAGE = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

/** A log of `TURNS` turns, each with a long answer, as the runner writes it. */
function entries(): Entry[] {
  type Line = {
    turn?: string
    event: { type: string } & Record<string, unknown>
  }
  const lines: Line[] = [
    {
      event: {
        type: "thread.start",
        runner: "runner-fake",
        title: "A long thread",
        place: { repository: "example/race-timer", branch: "main" },
        provider: "claude",
        model: MODEL,
        permissionMode: "default",
      },
    },
  ]
  for (let n = 0; n < TURNS; n++) {
    const turn = `t${n}`
    lines.push(
      { turn, event: { type: "user.message", text: `Question ${n}: why?` } },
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
          text: PARAGRAPH.repeat(30),
        },
      },
      {
        turn,
        event: {
          type: "result",
          status: "success",
          subtype: "success",
          stopReason: null,
          terminalReason: null,
          totalCostUsd: null,
          costIsEstimate: true,
          usage: USAGE,
          text: null,
          structuredOutput: null,
          errors: [],
        },
      },
    )
  }
  return lines.map(({ turn, event }, index) => ({
    seq: index + 1,
    at: START + (index + 1) * 1000,
    event,
    ...(turn === undefined ? {} : { turn }),
  }))
}

const LOG = { id: "log-1", entries: entries() }

function fail(
  call: Parameters<FakeRoute["handle"]>[0],
  status: number,
  code: string,
) {
  call.response.writeHead(status, { "content-type": "application/json" })
  call.response.end(JSON.stringify({ code, message: code }))
}

/** `GET /v1/threads/:thread/events?tail=<n>`: the gap, the tail, `live`. */
const threadEvents: FakeRoute = {
  method: "GET",
  path: /^\/v1\/threads\/([^/]+)\/events$/,
  handle: (call) => {
    const { request, response, match } = call
    if (match[1] !== ID) return fail(call, 404, "thread_unknown")
    const tail = readTail(
      new URL(request.path, "http://runner").searchParams.get("tail"),
    )
    if (!tail.ok || tail.value === null) return fail(call, 400, "query_invalid")
    const { entries: shown, gap } = tailOf(LOG, tail.value)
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
    if (gap !== null) {
      response.write(
        sse("gap", {
          type: "gap",
          before: formatCursor(gap.before),
          turns: gap.turns,
        }),
      )
    }
    response.write(sse("session", { ...state, type: "session" }))
    for (const entry of shown) {
      response.write(
        sse(
          entry.event.type,
          entryFrame(entry),
          formatCursor({ log: LOG.id, seq: entry.seq }),
        ),
      )
    }
    response.write(sse("live", { type: "live" }))
  },
}

let release: () => void = () => {}
const released = new Promise<void>((resolve) => {
  release = resolve
})

let pages = 0
/** True: each page gets its answer at once. */
let answerAll = false
/**
 * With `answerAll`: the pages from the `from`-th request on (counted from
 * when the hold was set) wait for `open`.
 */
let hold: { from: number; count: number; open: Promise<void> } | null = null
let openHold: () => void = () => {}
/** With `answerAll`: true refuses the next page, once. */
let refuseNext = false

/** Holds the pages from the `from`-th request on, until `openHold`. */
function holdPages(from: number) {
  hold = {
    from,
    count: 0,
    open: new Promise<void>((resolve) => {
      openHold = resolve
    }),
  }
}

/**
 * `GET /v1/threads/:thread/history`: the first page waits for `release`, and
 * a later page gets no answer, so the check sees one page land. With
 * `answerAll`, each page gets its answer at once, or when `hold` opens.
 */
const threadHistory: FakeRoute = {
  method: "GET",
  path: /^\/v1\/threads\/([^/]+)\/history$/,
  handle: (call) => {
    const { request, response, match } = call
    if (match[1] !== ID) return fail(call, 404, "thread_unknown")
    const query = new URL(request.path, "http://runner").searchParams
    const turns = readPageTurns(query.get("turns"))
    const before = parseCursor(query.get("before") ?? "")
    if (!turns.ok) return fail(call, 400, "query_invalid")
    if (before === null || before.log !== LOG.id)
      return fail(call, 400, "cursor_invalid")
    const answer = () => {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify(pageOf(LOG, before.seq, turns.value)))
    }
    if (answerAll) {
      if (refuseNext) {
        refuseNext = false
        return fail(call, 500, "internal")
      }
      if (hold === null) return answer()
      hold.count += 1
      if (hold.count < hold.from) return answer()
      void hold.open.then(answer)
      return
    }
    pages += 1
    if (pages > 1) return
    void released.then(answer)
  },
}

let runner: FakeRunner
let hidden: HiddenApp
let page: Page

test.beforeAll(async () => {
  runner = await startFakeRunner({
    routes: [threadEvents, threadHistory],
    script: true,
    threads: [
      fakeSummary({
        id: ID,
        title: "A long thread",
        place: { repository: "example/race-timer", branch: "main" },
        lastAt: START + 60_000,
      }),
    ],
  })
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  ;({ page } = hidden)
})

test.afterAll(async () => {
  release()
  await hidden?.close()
  await runner?.stop()
})

/**
 * Waits until the thread page is gone. The URL changes at once, but the
 * thread view stays while the Automations page loads (about 1s). A click
 * back in that time keeps the view and its pages, so no restore runs.
 */
async function leftThread(): Promise<void> {
  await page.waitForURL("app://app/automations")
  await expect(page.locator('[data-slot="thread-view"]')).toHaveCount(0)
}

/**
 * Leaves the thread for the Automations page through the Go menu, then opens
 * the thread again from its row in the sidebar, in the window.
 */
async function awayAndBack(): Promise<void> {
  await hidden.app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("automations")?.click()
  })
  await leftThread()
  await page.locator(`[data-slot="thin-row"][data-thread="${ID}"]`).click()
  await page.waitForURL(`app://app/threads/${ID}`)
}

/** The top of a message, from the top of the view, in CSS pixels. */
function messageTop(id: string): Promise<number | null> {
  return page.evaluate((id) => {
    const view = document.querySelector<HTMLElement>(
      '[data-slot="thread-view"] [aria-label="Thread"]',
    )
    const item = view?.querySelector<HTMLElement>(`[data-message-id="${id}"]`)
    if (
      view === null ||
      view === undefined ||
      item === null ||
      item === undefined
    ) {
      return null
    }
    return item.getBoundingClientRect().top - view.getBoundingClientRect().top
  }, id)
}

test("a page that lands above the view keeps the turn at the top in place", async () => {
  await page.goto(`app://app/threads/${ID}`)
  const view = page.locator('[data-slot="thread-view"] [aria-label="Thread"]')
  await expect(view.locator("[data-message-id]")).toHaveCount(2)
  const earlier = view.locator('[data-slot="earlier-turns"]')
  await expect(earlier).toHaveAttribute(
    "aria-label",
    `${TURNS - 2} earlier turns`,
  )

  // Scroll to the top, where the skeleton of the earlier turns shows. The
  // 2 turns of the tail are taller than the view, so the view scrolls.
  await expect
    .poll(() => view.evaluate((e) => e.scrollHeight - e.clientHeight))
    .toBeGreaterThan(0)
  await view.hover()
  await using scroll = await view.evaluateHandle((element) => ({
    ended: new Promise<void>((resolve) => {
      element.addEventListener("scrollend", () => resolve(), { once: true })
    }),
  }))
  await page.mouse.wheel(0, -20_000)
  await scroll.evaluate(({ ended }) => ended)
  await expect(earlier).toBeInViewport()
  await expect
    .poll(() => runner.requests.some((r) => r.path.includes("/history")))
    .toBe(true)
  const first = `t${TURNS - 2}`
  const top = await messageTop(first)
  expect(top).not.toBeNull()

  release()
  await expect(view.locator("[data-message-id]")).toHaveCount(7)
  await expect(earlier).toHaveAttribute(
    "aria-label",
    `${TURNS - 7} earlier turns`,
  )
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  )
  // The turn that was at the top stays there, to the pixel.
  const after = await messageTop(first)
  expect(after).not.toBeNull()
  expect(Math.abs((after ?? 0) - (top ?? 0))).toBeLessThanOrEqual(1)
})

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

test("a thread opens at the older turn the owner left it at", async () => {
  answerAll = true
  await page.goto(`app://app/threads/${ID}`)
  const view = page.locator('[data-slot="thread-view"] [aria-label="Thread"]')
  const messages = view.locator("[data-message-id]")
  await expect(messages.first()).toBeVisible()
  // Scroll to the top until each page has landed. A set of scrollTop, not
  // a wheel: the browser moves the view for a wheel a frame later (about 1s
  // on the Linux CI), so a wheel still in flight would move the view again
  // after the scroll to turn 1 below. The first check scrolls with the wheel.
  await expect(async () => {
    await view.evaluate((element) => {
      element.scrollTop = 0
    })
    await expect(messages).toHaveCount(TURNS, { timeout: 500 })
  }).toPass()
  await expect(view.locator('[data-slot="earlier-turns"]')).toHaveCount(0)

  // The owner reads turn 1, far before the tail. It is the first turn of
  // its page, so after the jump back the skeleton of the earlier turns is
  // right above it, in reach of a load on any screen.
  // Wait for the scroll event too: the view keeps the place from it.
  await view.evaluate(async (element) => {
    const item = element.querySelector<HTMLElement>('[data-message-id="t1"]')
    if (item === null) return
    const scrolled = new Promise((resolve) => {
      element.addEventListener("scroll", resolve, { once: true })
    })
    element.scrollTop +=
      item.getBoundingClientRect().top - element.getBoundingClientRect().top
    await scrolled
  })
  await expect.poll(topMessage).toBe("t1")

  // A slow frame (as on the Linux CI) sends the scroll event of the jump
  // late, and a page can land before it. Force that order: hold each scroll
  // event of the view for 300ms.
  const slow = await page.evaluateHandle(() => {
    const off = new AbortController()
    window.addEventListener(
      "scroll",
      (event) => {
        const target = event.target
        if (
          !event.isTrusted ||
          !(target instanceof HTMLElement) ||
          target.getAttribute("aria-label") !== "Thread"
        ) {
          return
        }
        event.stopImmediatePropagation()
        setTimeout(() => target.dispatchEvent(new Event("scroll")), 300)
      },
      { capture: true, signal: off.signal },
    )
    return off
  })

  try {
    // Another screen, then back, in the window.
    await awayAndBack()
    await expect(view.locator('[data-message-id="t1"]')).toBeVisible()
    // The next page lands after the jump: the view stays at turn 1.
    await expect(view.locator('[data-message-id="t0"]')).toBeAttached()
    await expect.poll(topMessage).toBe("t1")

    // The owner leaves while the view reads back to turn 1: the place to
    // keep is still turn 1, not the turn of the tail at the top (a guard of
    // round 4 of the review). The view draws once, when it has turn 1, so
    // only the tail is there while the read waits.
    holdPages(1)
    await awayAndBack()
    await expect.poll(() => hold?.count ?? 0).toBeGreaterThanOrEqual(1)
    await expect(messages).toHaveCount(2)
    // The view moves during the restore, as the scroller moves it in a dev
    // build (React StrictMode). A view at the top does not move by itself
    // when a page lands above it, so move it by script: that is not a
    // scroll of the owner, and the restore goes on.
    await view.evaluate(async (element) => {
      const scrolled = new Promise((resolve) => {
        element.addEventListener("scroll", resolve, { once: true })
      })
      element.scrollTop += 200
      await scrolled
    })
    await awayAndBack()
    openHold()
    await expect(view.locator('[data-message-id="t1"]')).toBeVisible()
    await expect.poll(topMessage).toBe("t1")
    hold = null
  } finally {
    // The next checks need each scroll event on time.
    await slow.evaluate((off) => off.abort())
  }
})

test("a restore into an older turn shows no tail turn before the jump", async () => {
  answerAll = true
  await page.goto(`app://app/threads/${ID}`)
  const view = page.locator('[data-slot="thread-view"] [aria-label="Thread"]')
  const messages = view.locator("[data-message-id]")
  // The owner reads turn 8, far before the tail.
  await expect(async () => {
    await view.evaluate((element) => {
      element.scrollTop = 0
    })
    await expect(messages).toHaveCount(TURNS, { timeout: 500 })
  }).toPass()
  await view.evaluate(async (element) => {
    const item = element.querySelector<HTMLElement>('[data-message-id="t8"]')
    if (item === null) return
    const scrolled = new Promise((resolve) => {
      element.addEventListener("scroll", resolve, { once: true })
    })
    element.scrollTop +=
      item.getBoundingClientRect().top - element.getBoundingClientRect().top
    await scrolled
  })
  await expect.poll(topMessage).toBe("t8")

  holdPages(1)
  await hidden.app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("automations")?.click()
  })
  await leftThread()
  // The turns that show in the view, from the top, after each change of the
  // page and each scroll: a change that could paint. Not each frame: the
  // hidden window paints about one frame a second.
  await using frames = await page.evaluateHandle(() => {
    const shown: string[][] = []
    const sample = () => {
      const view = document.querySelector<HTMLElement>(
        '[data-slot="thread-view"] [aria-label="Thread"]',
      )
      if (view === null) return
      const box = view.getBoundingClientRect()
      const ids: string[] = []
      for (const item of view.querySelectorAll<HTMLElement>(
        "[data-message-id]",
      )) {
        const at = item.getBoundingClientRect()
        if (
          at.bottom > box.top + 1 &&
          at.top < box.bottom - 1 &&
          getComputedStyle(item).visibility === "visible"
        ) {
          ids.push(item.dataset.messageId ?? "")
        }
      }
      shown.push(ids)
    }
    const changes = new MutationObserver(sample)
    changes.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
    })
    window.addEventListener("scroll", sample, { capture: true })
    return {
      shown,
      stop: () => {
        changes.disconnect()
        window.removeEventListener("scroll", sample, { capture: true })
      },
    }
  })
  await page.locator(`[data-slot="thin-row"][data-thread="${ID}"]`).click()
  await page.waitForURL(`app://app/threads/${ID}`)
  // The tail is in place, and the first page waits: only the skeleton shows.
  await expect.poll(() => hold?.count ?? 0).toBeGreaterThanOrEqual(1)
  await expect(messages).toHaveCount(2)
  await expect(
    page.locator('[data-slot="thread-restore-skeleton"]'),
  ).toBeVisible()
  openHold()
  await expect(view.locator('[data-message-id="t8"]')).toBeVisible()
  await expect.poll(topMessage).toBe("t8")
  hold = null
  const shown = await frames.evaluate(({ shown, stop }) => {
    stop()
    return shown
  })
  const first = shown.findIndex((ids) => ids.length > 0)
  expect(first, "a frame with turns").toBeGreaterThan(0)
  // The first frame with turns is the jump: turn 8 at the top.
  expect(shown[first]?.[0]).toBe("t8")
  await expect(
    page.locator('[data-slot="thread-restore-skeleton"]'),
  ).toHaveCount(0)
})

test("a margin press while the first page lands keeps the restore", async () => {
  answerAll = true
  await page.goto(`app://app/threads/${ID}`)
  const view = page.locator('[data-slot="thread-view"] [aria-label="Thread"]')
  const messages = view.locator("[data-message-id]")
  // The owner reads turn 3, far before the tail.
  await expect(async () => {
    await view.evaluate((element) => {
      element.scrollTop = 0
    })
    await expect(messages).toHaveCount(TURNS, { timeout: 500 })
  }).toPass()
  await view.evaluate(async (element) => {
    const item = element.querySelector<HTMLElement>('[data-message-id="t3"]')
    if (item === null) return
    const scrolled = new Promise((resolve) => {
      element.addEventListener("scroll", resolve, { once: true })
    })
    element.scrollTop +=
      item.getBoundingClientRect().top - element.getBoundingClientRect().top
    await scrolled
  })
  await expect.poll(topMessage).toBe("t3")

  // The view opens again at turn 3, and the first page waits: the skeleton
  // of the earlier turns shows at the top, above the 2 turns of the tail.
  holdPages(1)
  await awayAndBack()
  await expect.poll(() => hold?.count ?? 0).toBeGreaterThanOrEqual(1)
  await expect(messages).toHaveCount(2)

  // The owner presses the side margin of the view, on the view itself, and
  // holds the press while the content moves and the turns land. That is no
  // scroll of the owner, so the jump to turn 3 still comes.
  const at = await view.evaluate((element) => {
    const box = element.getBoundingClientRect()
    for (let x = box.left + 2; x < box.left + 16; x += 2) {
      for (let y = box.top + box.height / 2; y < box.bottom - 10; y += 20) {
        if (document.elementFromPoint(x, y) === element) return { x, y }
      }
    }
    return null
  })
  expect(at, "a point of the margin").not.toBeNull()
  await page.mouse.move(at?.x ?? 0, at?.y ?? 0)
  await page.mouse.down()
  try {
    // The content above the view grows, and the view scrolls by the same
    // amount to keep its place, as for an image that loads. By script: the
    // turns land in one step, and the jump can come before their scroll.
    await messages.first().evaluate(async (item) => {
      const view = item.closest('[aria-label="Thread"]')
      if (view === null || !(item instanceof HTMLElement)) return
      const scrolled = new Promise((resolve) => {
        view.addEventListener("scroll", resolve, { once: true })
      })
      item.style.marginTop = "200px"
      view.scrollTop += 200
      await scrolled
    })
    openHold()
    await expect(view.locator('[data-message-id="t3"]')).toBeVisible()
    await expect.poll(topMessage).toBe("t3")
  } finally {
    await page.mouse.up()
    hold = null
  }
})

test("a thumb drag while the first page waits cancels the restore", async () => {
  answerAll = true
  await page.goto(`app://app/threads/${ID}`)
  const selector = '[data-slot="thread-view"] [aria-label="Thread"]'
  const view = page.locator(selector)
  // A classic scrollbar with a thumb to drag: the hidden window draws
  // overlay scrollbars, and the thin scrollbar of the view hides the thumb.
  await page.addStyleTag({
    content: `${selector}{scrollbar-width:auto!important;scrollbar-color:auto!important}${selector}::-webkit-scrollbar{width:14px}${selector}::-webkit-scrollbar-thumb{background:#888}`,
  })
  // The owner reads turn 18, in the first page before the tail.
  await expect(async () => {
    await view.evaluate((element) => {
      element.scrollTop = 0
    })
    await expect(view.locator("[data-message-id]")).toHaveCount(TURNS, {
      timeout: 500,
    })
  }).toPass()
  await view.evaluate(async (element) => {
    const item = element.querySelector<HTMLElement>('[data-message-id="t18"]')
    if (item === null) return
    const scrolled = new Promise((resolve) => {
      element.addEventListener("scroll", resolve, { once: true })
    })
    element.scrollTop +=
      item.getBoundingClientRect().top - element.getBoundingClientRect().top
    await scrolled
  })
  await expect.poll(topMessage).toBe("t18")

  // The view opens again at turn 18, and the first page waits.
  holdPages(1)
  await awayAndBack()
  await expect.poll(() => hold?.count ?? 0).toBeGreaterThanOrEqual(1)
  await expect(view.locator("[data-message-id]")).toHaveCount(2)

  // The owner drags the thumb of the scrollbar down: a scroll of the owner,
  // as in Chromium, so the jump does not come.
  const thumb = await view.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const height =
      (element.clientHeight * element.clientHeight) / element.scrollHeight
    const top =
      box.top +
      (element.scrollTop / element.scrollHeight) * element.clientHeight
    return { x: box.right - 7, y: top + height / 2 }
  })
  // Mark whether the press hits the view itself. Set the mark before the
  // press, so the press cannot come first.
  await view.evaluate((element) => {
    const mark = window as unknown as { hit?: boolean }
    window.addEventListener(
      "pointerdown",
      (event) => {
        mark.hit = event.target === element
      },
      { capture: true, once: true },
    )
  })
  await page.mouse.move(thumb.x, thumb.y)
  await page.mouse.down()
  try {
    await expect
      .poll(
        () => page.evaluate(() => (window as unknown as { hit?: boolean }).hit),
        { message: "the press hit the view" },
      )
      .toBe(true)
    const before = await view.evaluate((element) => element.scrollTop)
    await page.mouse.move(thumb.x, thumb.y + 80, { steps: 5 })
    await expect
      .poll(() => view.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(before)
  } finally {
    await page.mouse.up()
  }

  // The first page lands with turn 18 in it. With no cancel, the jump to
  // turn 18 comes in the frame of that page. The long read back to turn 18
  // stops too, so a page of the scroll lands: 5 turns, and not 20. A read
  // that goes on draws all of a long thread, and freezes the scroll.
  openHold()
  await expect(view.locator("[data-message-id]")).toHaveCount(7)
  await expect(view.locator('[data-message-id="t18"]')).toBeAttached()
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  )
  expect(await topMessage()).not.toBe("t18")
  hold = null
})

// Value 64: the retry of a page that failed opens the view at the kept turn.
// It loaded one page of 5 turns and left the view where it was, so a hit of
// the search or a kept place was lost after one bad answer. The failure, the
// retry and the jump cross the log, the view and the scroller, so only the
// whole view proves it.
test("the retry of a failed page opens the thread at the kept turn", async () => {
  answerAll = true
  await page.goto(`app://app/threads/${ID}`)
  const view = page.locator('[data-slot="thread-view"] [aria-label="Thread"]')
  const messages = view.locator("[data-message-id]")
  // The owner reads turn 3, more than one page of 5 turns before the tail.
  await expect(async () => {
    await view.evaluate((element) => {
      element.scrollTop = 0
    })
    await expect(messages).toHaveCount(TURNS, { timeout: 500 })
  }).toPass()
  await view.evaluate(async (element) => {
    const item = element.querySelector<HTMLElement>('[data-message-id="t3"]')
    if (item === null) return
    const scrolled = new Promise((resolve) => {
      element.addEventListener("scroll", resolve, { once: true })
    })
    element.scrollTop +=
      item.getBoundingClientRect().top - element.getBoundingClientRect().top
    await scrolled
  })
  await expect.poll(topMessage).toBe("t3")

  refuseNext = true
  await awayAndBack()
  await view.getByRole("button", { name: "Try again" }).click()
  await expect(view.locator('[data-message-id="t3"]')).toBeVisible()
  await expect.poll(topMessage).toBe("t3")
})

// Value 66: a send while the first page waits ends the restore. The owner
// sends from the composer before the jump to the kept message comes. With
// no end of the restore, the page lands and the jump takes the view back to
// turn 18, more than 2000px above the new message (the review measured it).
// Only a real layout, a held page and a send prove it. It runs last: its
// send stays in the composer, because this runner writes no entry for it.
test("a send while the first page waits keeps the view at the end", async () => {
  answerAll = true
  await page.goto(`app://app/threads/${ID}`)
  const view = page.locator('[data-slot="thread-view"] [aria-label="Thread"]')
  const messages = view.locator("[data-message-id]")
  // The owner reads turn 18, in the first page before the tail.
  await expect(async () => {
    await view.evaluate((element) => {
      element.scrollTop = 0
    })
    await expect(messages).toHaveCount(TURNS, { timeout: 500 })
  }).toPass()
  await view.evaluate(async (element) => {
    const item = element.querySelector<HTMLElement>('[data-message-id="t18"]')
    if (item === null) return
    const scrolled = new Promise((resolve) => {
      element.addEventListener("scroll", resolve, { once: true })
    })
    element.scrollTop +=
      item.getBoundingClientRect().top - element.getBoundingClientRect().top
    await scrolled
  })
  await expect.poll(topMessage).toBe("t18")

  // The view opens again at turn 18, and the first page waits.
  holdPages(1)
  await awayAndBack()
  await expect.poll(() => hold?.count ?? 0).toBeGreaterThanOrEqual(1)
  await expect(messages).toHaveCount(2)

  // The owner sends before the jump.
  const sent = runner.requests.length
  const field = page.getByRole("textbox", { name: "Message" })
  await field.click()
  await field.pressSequentially("Does the timer stop now?")
  await field.press("Enter")
  await expect
    .poll(() =>
      runner.requests
        .slice(sent)
        .some((r) => r.path === `/v1/threads/${ID}/commands`),
    )
    .toBe(true)

  // The first page lands with turn 18 in it. With the restore still on, the
  // jump to turn 18 comes in the frame of that page.
  const gap = () =>
    view.evaluate((element) =>
      Math.round(
        element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
  openHold()
  await expect(view.locator('[data-message-id="t18"]')).toBeAttached()
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  )
  expect(await gap()).toBeLessThanOrEqual(8)
  hold = null
})
