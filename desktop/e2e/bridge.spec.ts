// The hidden Electron check of the bridge to the runner (desktop shell spec,
// section 5.3, and issue 02), on the fake runner. Value score: 92. The
// origin check is the security boundary of the Mac: a command of the runner
// can run code, and only the page of the app may send one. The stream and
// the abort are the core promise of a live thread.

import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { expect, test, type Frame, type Page } from "@playwright/test"

import { AGENT_FRAME_SANDBOX, APP_ORIGIN } from "../contract"
import {
  FAKE_THREAD,
  FRAME_GAP_MS,
  fromThreadList,
  HTML_ATTACHMENT,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

const headers = { "Protocol-Version": String(PROTOCOL_VERSION) }
const RUNNER = "app://app/runner"
const ATTACHMENT = `${RUNNER}/v1/attachments/${HTML_ATTACHMENT}`
const COMMANDS = `${RUNNER}/v1/threads/${FAKE_THREAD}/commands`

let runner: FakeRunner
let hidden: HiddenApp
let page: Page
/** The console lines of the window and its frames. */
const consoleLines: string[] = []

test.describe.configure({ mode: "serial" })

test.beforeAll(async () => {
  runner = await startFakeRunner()
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  page = hidden.page
  page.on("console", (message) => consoleLines.push(message.text()))
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

test.beforeEach(async () => {
  await page.goto("app://app/?settings=machines/this-mac")
  await page.waitForLoadState("load")
  // The This Mac detail reads the settings path of the runner once the runner
  // answers. Its switch shows when that read ends, so it is not one of the
  // check's own.
  await page.locator('[data-slot="auto-fix"] [role="switch"]').waitFor()
  runner.requests.length = 0
  runner.closed.length = 0
  consoleLines.length = 0
})

/**
 * The requests of the check that reached the fake runner, as `METHOD path`.
 * The thread list of the window, the devices of the Machines page and the
 * icons of the repositories read the runner too, at a time of their own: their
 * requests are left out.
 */
function reached(): string[] {
  return runner.requests
    .filter(
      (request) =>
        !fromThreadList(request) &&
        request.path !== "/v1/devices/events" &&
        !request.path.startsWith("/v1/repository-icon?"),
    )
    .map(({ method, path }) => `${method} ${path}`)
}

/** The closed connection of the check's own stream, if one closed. */
function streamClosed() {
  return runner.closed.find(
    (close) => close.path === "/v1/threads/events" && !fromThreadList(close),
  )
}

/** Waits for a line of the main process log. */
async function logged(text: string): Promise<void> {
  await expect
    .poll(() => hidden.logs.some((line) => line.includes(text)))
    .toBe(true)
}

/** Adds a frame with a `srcdoc` to the window, and gives it once it loads. */
async function addFrame(sandbox: string, srcdoc: string): Promise<Frame> {
  const before = page.frames().length
  await page.evaluate(
    ([sandbox, srcdoc]) => {
      const frame = document.createElement("iframe")
      frame.setAttribute("sandbox", sandbox)
      frame.srcdoc = srcdoc
      document.body.append(frame)
    },
    [sandbox, srcdoc] as const,
  )
  await expect.poll(() => page.frames().length).toBe(before + 1)
  const frame = page.frames()[before]
  if (frame === undefined) throw new Error("The frame did not load.")
  await frame.waitForLoadState("load")
  return frame
}

/** A GET in some context: its status, or the name of its failure. */
function fetchStatus(
  context: Page | Frame,
  url: string,
): Promise<number | string> {
  return context.evaluate(
    (url) =>
      fetch(url).then(
        (answer) => answer.status,
        (error: Error) => error.name,
      ),
    url,
  )
}

test("a command body is cut or lost on the way", async () => {
  // The window reads the runner through the bridge, with no CORS error.
  const read = await page.evaluate(
    async ({ base, headers }) => {
      const info = await fetch(`${base}/v1/info`, { headers })
      const list = await fetch(`${base}/v1/threads`, { headers })
      return {
        info: [info.status, await info.json()],
        list: [list.status, await list.json()],
      }
    },
    { base: RUNNER, headers },
  )
  expect(read.info).toMatchObject([200, { kind: "runner", id: "runner-fake" }])
  expect(read.list).toMatchObject([200, { threads: [{ id: FAKE_THREAD }] }])

  // 300 kB, so the body crosses the socket in more than one chunk.
  const body = JSON.stringify({
    id: "00000000-0000-4000-8000-0000000000aa",
    thread: FAKE_THREAD,
    type: "message.send",
    how: "auto",
    draft: { text: "é".repeat(150_000) },
  })
  const sent = await page.evaluate(
    async ([url, body, headers]) => {
      const answer = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...headers,
        },
        body,
      })
      return [answer.status, await answer.json()]
    },
    [COMMANDS, body, headers] as const,
  )
  expect(sent).toEqual([
    200,
    { command: "00000000-0000-4000-8000-0000000000aa", state: "accepted" },
  ])
  const command = runner.requests.find(({ method }) => method === "POST")
  expect(command?.body).toBe(body)
  expect(command?.headers["content-type"]).toBe("application/json")
  expect(reached()).toEqual([
    "GET /v1/info",
    "GET /v1/threads",
    `POST /v1/threads/${FAKE_THREAD}/commands`,
  ])
  expect(
    consoleLines.filter((line) => /CORS|Access-Control/i.test(line)),
  ).toEqual([])
  // Chromium sends no Sec-Fetch-Dest on the `app` scheme (issue 02, item
  // 3), so the load lock of runner-loads.ts reads the resource type instead.
  expect(command?.headers["sec-fetch-dest"]).toBeUndefined()
})

test("a pasted image reaches the runner with its Content-Length", async () => {
  // Chromium sends the body of an `app:` request in chunks, with no length,
  // and the upload of the runner answers 411 to a body with none.
  await page.evaluate(
    async ([url, headers]) => {
      const file = new File([new Uint8Array(300_000)], "image.png", {
        type: "image/png",
      })
      await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "image/png", ...headers },
        body: file,
      })
    },
    [`${RUNNER}/v1/attachments?name=image.png`, headers] as const,
  )
  const upload = runner.requests.find(({ method }) => method === "POST")
  expect(upload?.headers["content-length"]).toBe("300000")
  expect(upload?.headers["transfer-encoding"]).toBeUndefined()
})

test("a sandboxed frame sends a command to the runner", async () => {
  const frame = await addFrame("allow-scripts", "<p>agent html</p>")
  expect(await fetchStatus(frame, `${RUNNER}/v1/info`)).not.toBe(200)
  // A `no-cors` POST gets an opaque answer, so the frame cannot read the
  // status: only the log of the runner shows whether it went through.
  await frame.evaluate((url) => {
    return fetch(url, {
      method: "POST",
      mode: "no-cors",
      headers: { "Content-Type": "text/plain" },
      body: "{}",
    }).then(
      () => undefined,
      () => undefined,
    )
  }, COMMANDS)
  await logged("[bridge] refused POST: the initiator is null")
  expect(reached()).toEqual([])
})

test("a request with no initiator reaches the runner", async () => {
  // A fetch of the main process has no initiator, as a request that the
  // browser starts itself. Its type is `other`, so the load lock cancels it
  // before the bridge. The unit test of the bridge covers its own check.
  const result = await hidden.app.evaluate(({ net }, url) => {
    return net.fetch(url).then(
      (answer) => String(answer.status),
      (error: Error) => error.message,
    )
  }, `${RUNNER}/v1/info`)
  expect(result).toContain("ERR_BLOCKED_BY_CLIENT")
  await logged("[bridge] refused a load of type other on a runner path")
  expect(reached()).toEqual([])
})

test("an HTML answer of the runner opens as a page of the app", async () => {
  // A link in the text of an agent, clicked by the owner.
  await page.evaluate((href) => {
    const link = document.createElement("a")
    link.href = href
    link.textContent = "the attachment"
    link.id = "runner-link"
    document.body.append(link)
  }, ATTACHMENT)
  // A click of the element: a click of Playwright waits for a navigation
  // that the shell ends before it starts.
  await page.evaluate(() => document.getElementById("runner-link")?.click())
  await logged("[links] refused a navigation of the window to a runner path")
  expect(page.url()).toBe("app://app/?settings=machines/this-mac")

  await page.evaluate((href) => {
    location.href = href
  }, ATTACHMENT)
  await expect
    .poll(
      () =>
        hidden.logs.filter((line) =>
          line.includes("refused a navigation of the window to a runner"),
        ).length,
    )
    .toBe(2)
  expect(page.url()).toBe("app://app/?settings=machines/this-mac")

  // A frame that loads a runner path by URL. The CSP of the page
  // (`frame-src 'none'`) refuses it in the renderer, before the navigation
  // lock of the main process sees it.
  await page.evaluate((src) => {
    const frame = document.createElement("iframe")
    frame.src = src
    document.body.append(frame)
  }, ATTACHMENT)
  await expect
    .poll(() =>
      consoleLines.some(
        (line) =>
          line.includes(`Framing '${ATTACHMENT}'`) &&
          line.includes("frame-src"),
      ),
    )
    .toBe(true)

  // A script and a style that the test adds through the DevTools protocol,
  // as a bad dependency could add them.
  const loads = await page.evaluate(
    (url) =>
      Promise.all(
        [
          Object.assign(document.createElement("script"), { src: url }),
          Object.assign(document.createElement("link"), {
            rel: "stylesheet",
            href: url,
          }),
        ].map(
          (element) =>
            new Promise<string>((done) => {
              element.addEventListener("load", () => done("load"))
              element.addEventListener("error", () => done("error"))
              document.head.append(element)
            }),
        ),
      ),
    ATTACHMENT,
  )
  expect(loads).toEqual(["error", "error"])
  await logged("[bridge] refused a load of type script on a runner path")
  await logged("[bridge] refused a load of type stylesheet on a runner path")

  expect(await page.title()).not.toBe("attachment ran")
  expect(reached()).toEqual([])

  // A fetch of the page gets the answer, with the two headers.
  const responseHeaders = await page.evaluate(
    async ({ url, headers }) => {
      const answer = await fetch(url, { headers })
      return [
        answer.status,
        answer.headers.get("Content-Security-Policy"),
        answer.headers.get("X-Content-Type-Options"),
      ]
    },
    { url: ATTACHMENT, headers },
  )
  expect(responseHeaders).toEqual([200, "sandbox", "nosniff"])
})

test("agent HTML in its frame runs a script or reaches the runner", async () => {
  // The page frame of the web UI: the HTML comes through the bridge, and
  // goes to a sandboxed frame as `srcdoc`, never as `src`. Only the page
  // layer runs in it (notes spec 5.5). The page adds a script file of the
  // app origin with no nonce: the layer file itself, so a run of it shows
  // as a second message.
  const html = await page.evaluate(
    ({ url, headers }) =>
      fetch(url, { headers }).then((answer) => answer.text()),
    { url: ATTACHMENT, headers },
  )
  // The document of the page frame, as web/src/components/notes/
  // page-document.ts builds it. The `tiller/desktop-wall` lint rule keeps
  // desktop/ from importing the web app, and the browser test of the page
  // frame proves that builder (e2e/page-frame.spec.ts).
  const layer = `${APP_ORIGIN}/page-layer.js`
  const nonce = "bm9uY2Ugb2YgdGhlIGNoZWNr"
  const pageDocument = (page: string): string =>
    [
      "<!doctype html>",
      `<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-${nonce}'">`,
      `<script nonce="${nonce}" src="${layer}"></script>`,
      page,
    ].join("")
  await page.evaluate(() => {
    const messages: string[] = []
    Object.assign(window, { frameMessages: messages })
    addEventListener("message", (event: MessageEvent<{ type: string }>) => {
      messages.push(event.data.type)
    })
  })
  const frame = await addFrame(
    AGENT_FRAME_SANDBOX,
    pageDocument(`${html}<script src="${layer}"></script>`),
  )
  await expect
    .poll(() => frame.locator("#agent").textContent())
    .toBe("agent html")
  expect(await frame.title()).toBe("attachment")
  await expect
    .poll(() =>
      consoleLines.some((line) =>
        line.includes("violates the following Content Security Policy"),
      ),
    )
    .toBe(true)

  // Each script of the page has run or failed by the load of the frame. A
  // last message from the frame comes after each earlier one.
  await frame.evaluate(() => parent.postMessage({ type: "done" }, "*"))
  const messages = () =>
    page.evaluate(
      () => (window as unknown as { frameMessages: string[] }).frameMessages,
    )
  await expect.poll(async () => (await messages()).includes("done")).toBe(true)
  expect(await messages()).toEqual(["ready", "done"])

  const inside = await frame.evaluate(() => {
    let parentRead = "read"
    try {
      parentRead = parent.document.title
    } catch (error) {
      parentRead = error instanceof Error ? error.name : "threw"
    }
    return { domain: document.domain, origin: location.origin, parentRead }
  })
  expect(inside).toEqual({
    domain: "",
    origin: "null",
    parentRead: "SecurityError",
  })
  expect(await fetchStatus(frame, `${RUNNER}/v1/info`)).not.toBe(200)
  expect(
    await page.evaluate(() =>
      document.querySelector("iframe")?.hasAttribute("src"),
    ),
  ).toBe(false)
  // Only the fetch of the page reached the runner: no script of the
  // attachment ran anywhere.
  expect(reached()).toEqual([`GET /v1/attachments/${HTML_ATTACHMENT}`])
})

test("the stream reaches the window in one batch", async () => {
  const times = await page.evaluate(
    async ({ url, headers }) => {
      const answer = await fetch(url, { headers })
      const reader = answer.body
        ?.pipeThrough(new TextDecoderStream())
        .getReader()
      if (reader === undefined) throw new Error("The stream has no body.")
      const seen: number[] = []
      while (seen.length < 6) {
        const chunk = await reader.read()
        if (chunk.done) break
        const frames = chunk.value.split("event: thread").length - 1
        for (let n = 0; n < frames; n += 1) seen.push(performance.now())
      }
      await reader.cancel()
      return seen
    },
    { url: `${RUNNER}/v1/threads/events`, headers },
  )
  expect(times).toHaveLength(6)
  // Each frame comes on its own, about FRAME_GAP_MS after the last one. A
  // bridge that held the body would give them all at once, or never.
  const gaps = times.slice(1).map((time, n) => time - (times[n] ?? time))
  const spread = (times.at(-1) ?? 0) - (times[0] ?? 0)
  expect(spread).toBeGreaterThan(FRAME_GAP_MS * 3)
  expect(gaps.filter((gap) => gap > FRAME_GAP_MS / 2).length).toBeGreaterThan(2)
})

test("an aborted fetch leaves the runner stream open", async () => {
  const abortedAt = await page.evaluate(
    async ({ url, headers }) => {
      const control = new AbortController()
      const answer = await fetch(url, {
        headers,
        signal: control.signal,
      })
      const reader = answer.body?.getReader()
      await reader?.read()
      control.abort()
      return Date.now()
    },
    { url: `${RUNNER}/v1/threads/events`, headers },
  )
  await expect.poll(() => streamClosed() !== undefined).toBe(true)
  const closed = streamClosed()
  expect((closed?.at ?? Infinity) - abortedAt).toBeLessThan(1000)
})
