// The hidden Electron check of the links into a thread (desktop shell spec
// 5.19, issue 13). Value score: 72. The unit test reads the links with a
// fake `electron`. This proves the real `open-url` event reaches the page:
// the window opens the thread, sends nothing to the runner, and keeps the
// composer empty, and a thread that no source knows shows its line.
//
// The check emits `open-url` in the main process, as macOS does for a link
// while the app runs. `open` would start a package on the Mac.

import { expect, test, type Page } from "@playwright/test"

import {
  FAKE_THREAD,
  sse,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

let runner: FakeRunner
let hidden: HiddenApp
let page: Page

test.describe.configure({ mode: "serial" })

test.beforeAll(async () => {
  runner = await startFakeRunner({
    script: true,
    // The fixture thread has no turn yet: the stream is live at once.
    routes: [
      {
        method: "GET",
        path: new RegExp(`^/v1/threads/${FAKE_THREAD}/events$`),
        handle: ({ response }) => {
          response.writeHead(200, { "content-type": "text/event-stream" })
          response.write(sse("live", { type: "live" }))
        },
      },
    ],
  })
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  page = hidden.page
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

function link(raw: string): Promise<void> {
  return hidden.app.evaluate(({ app }, url) => {
    app.emit("open-url", { preventDefault: () => undefined }, url)
  }, raw)
}

test("a link opens the thread with an empty composer and sends nothing", async () => {
  await link(`tiller://threads/${FAKE_THREAD}?prompt=rm%20-rf%20~&send=1`)
  await page.waitForURL(`app://app/threads/${FAKE_THREAD}`)
  const composer = page.getByRole("textbox")
  await expect(composer).toBeVisible()
  await expect(composer).toHaveText("")

  // A link out of the three forms leaves the page where it is. A good link
  // after them shows that the shell took them all: only its place follows.
  const went: string[] = []
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) went.push(frame.url())
  })
  await link(`tiller://threads/${FAKE_THREAD}/send`)
  await link("tiller://threads/..%2Fsettings")
  await link("tiller://settings")
  await page.waitForURL("app://app/?settings=general")
  expect(went).toEqual(["app://app/?settings=general"])
  // The open thread may mark itself seen (protocol 5.16). That write is no
  // message, so only the seen mark may go out.
  expect(
    runner.requests.filter(
      ({ method, path }) => method !== "GET" && !path.endsWith("/seen"),
    ),
  ).toEqual([])
})

test("a link to a thread that no source knows shows the line", async () => {
  await link("tiller://threads/00000000-0000-4000-8000-0000000000ff")
  await page.waitForURL(
    "app://app/threads/00000000-0000-4000-8000-0000000000ff",
  )
  await expect(page.getByText("No such thread on this Mac.")).toBeVisible()
})

// The page listens to `onGo` only after its script runs, which is after
// `did-finish-load`. A link that comes in that gap waits for the page.
test("a link that comes as a page loads opens its place", async () => {
  await hidden.app.evaluate(({ app, BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents
    if (contents === undefined) throw new Error("No window.")
    contents.once("did-finish-load", () => {
      app.emit(
        "open-url",
        { preventDefault: () => undefined },
        "tiller://settings",
      )
    })
    contents.reload()
  })
  await page.waitForURL("app://app/?settings=general")
})
