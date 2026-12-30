// The page frame boundary (notes spec, section 5.5, and issue 06). Value
// score: 95. It guards the one security boundary of the notes spec, and
// only a real browser engine can prove a sandbox and a CSP. It runs in
// Chromium in CI, against the real headers of the runner. The hidden
// Electron check covers the same frame in the shell
// (desktop/e2e/bridge.spec.ts). WebKit passed it once by hand (notes issue
// 06), and does not run in CI.
//
// The bug: an agent page runs a script of its own inside the app, or reads
// the window, the storage or the cookies of the app.

import { expect, test } from "@playwright/test"

import { AGENT_FRAME_SANDBOX } from "../desktop/contract"
import {
  PAGE_LAYER_PATH,
  pageDocument,
} from "../web/src/components/notes/page-document"

// The global setup publishes the address of the runner (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

type Message = { source: string; type: string }

// A page of another origin. The test serves it with a route, so no request
// leaves the machine. It is HTTPS, as the page is: the browser stops an HTTP
// frame before it reads the CSP, which this test must prove.
const OUTSIDE = "https://outside.example/"

// An agent page that tries each way to run a script: an inline script, an
// event handler, and a script file of the app origin with no nonce. That
// file is the layer file itself, so a run of it shows as a second "ready".
const agentPage = [
  "<!doctype html><html><head><title>agent page</title>",
  `<script>parent.postMessage({ source: "agent-page", type: "inline" }, "*")</script>`,
  `</head><body><p id="agent">agent page</p>`,
  `<script src="${PAGE_LAYER_PATH}"></script>`,
  `<img src="missing.png" onerror="parent.postMessage({ source: 'agent-page', type: 'handler' }, '*')">`,
  "</body></html>",
].join("")

test("a script of an agent page runs in the page frame", async ({ page }) => {
  await page.goto("/settings")
  const origin = new URL(page.url()).origin

  // The app holds a cookie and a stored value that the frame must not read.
  await page.evaluate(() => {
    document.cookie = "app-cookie=secret; path=/"
    localStorage.setItem("app-storage", "secret")
    const messages: Message[] = []
    Object.assign(window, { frameMessages: messages })
    addEventListener("message", (event: MessageEvent<Message>) => {
      messages.push({ source: event.data.source, type: event.data.type })
    })
  })
  await page.evaluate(
    ([sandbox, srcdoc]) => {
      const frame = document.createElement("iframe")
      frame.setAttribute("sandbox", sandbox)
      frame.srcdoc = srcdoc
      document.body.append(frame)
    },
    [
      AGENT_FRAME_SANDBOX,
      pageDocument(agentPage, new URL(PAGE_LAYER_PATH, origin).href).srcdoc,
    ] as const,
  )
  await expect.poll(() => page.frame({ url: "about:srcdoc" })).not.toBeNull()
  const frame = page.frame({ url: "about:srcdoc" })
  if (frame === null) throw new Error("The frame did not load.")
  await frame.waitForLoadState("load")
  await expect(frame.locator("#agent")).toHaveText("agent page")

  // Each script of the page has run or failed by the load of the frame. A
  // last message from the frame comes after each earlier one.
  await frame.evaluate(() =>
    parent.postMessage({ source: "test", type: "done" }, "*"),
  )
  const messages = () =>
    page.evaluate(
      () => (window as unknown as { frameMessages: Message[] }).frameMessages,
    )
  await expect
    .poll(async () => (await messages()).some((m) => m.type === "done"))
    .toBe(true)
  expect(await messages()).toEqual([
    { source: "tiller-page-layer", type: "ready" },
    { source: "test", type: "done" },
  ])

  // A script in the frame has an opaque origin: no parent window, no
  // storage and no cookies of the app.
  const inside = await frame.evaluate(() => {
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- the helper runs in the frame, and evaluate sends no outer function there
    const read = (get: () => string | undefined): string => {
      try {
        return get() ?? "none"
      } catch (error) {
        return error instanceof Error ? error.name : "threw"
      }
    }
    return {
      origin: location.origin,
      parent: read(() => parent.document.title),
      storage: read(() => localStorage.getItem("app-storage") ?? undefined),
      cookie: read(() => document.cookie),
    }
  })
  expect(inside.origin).toBe("null")
  expect(inside.parent).toBe("SecurityError")
  expect(inside.storage).toBe("SecurityError")
  expect(inside.cookie).not.toContain("secret")

  // The sandbox lets a page navigate its own frame, and an outside page has
  // no nonce policy. Only the `frame-src` of the app (here `default-src
  // 'self'`) keeps the frame in its `srcdoc`. The outside page would post a
  // message, but the app must refuse it before any request. The route is in
  // place before the frame, so a broken policy fails fast here, and no
  // request leaves the machine.
  let outsideRequests = 0
  let markLoaded: ((result: string) => void) | undefined
  const loaded = new Promise<string>((done) => {
    markLoaded = done
  })
  await page.route(`${OUTSIDE}**`, (route) => {
    outsideRequests += 1
    markLoaded?.("loaded")
    return route.fulfill({
      contentType: "text/html",
      body: `<script>parent.postMessage({ source: "outside", type: "loaded" }, "*")</script>`,
    })
  })
  const refused = page.evaluate(
    () =>
      new Promise<string>((done) => {
        document.addEventListener("securitypolicyviolation", (event) =>
          done(`refused ${event.effectiveDirective}`),
        )
      }),
  )
  await page.evaluate(
    ([sandbox, srcdoc]) => {
      const frame = document.createElement("iframe")
      frame.setAttribute("sandbox", sandbox)
      frame.srcdoc = srcdoc
      document.body.append(frame)
    },
    [
      AGENT_FRAME_SANDBOX,
      pageDocument(
        `<meta http-equiv="refresh" content="0;url=${OUTSIDE}">`,
        new URL(PAGE_LAYER_PATH, origin).href,
      ).srcdoc,
    ] as const,
  )
  expect(await Promise.race([refused, loaded])).toBe("refused frame-src")
  await frame.evaluate(() =>
    parent.postMessage({ source: "test", type: "done" }, "*"),
  )
  await expect
    .poll(async () => (await messages()).filter((m) => m.type === "done"))
    .toHaveLength(2)
  expect(outsideRequests).toBe(0)
  expect((await messages()).filter((m) => m.source === "outside")).toEqual([])
})
