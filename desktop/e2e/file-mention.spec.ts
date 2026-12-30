// The hidden Electron check of the files of the @ list (thread screens spec
// 5.17, issue 18). Value score: 62. It is the one check of the popup, the
// call through the runner socket, the wait after a key press and the
// insert of the editor together. A pick that puts no path, or a wrong one,
// in the sent text gives the agent a file that the owner did not mean.

import { expect, test, type Page } from "@playwright/test"

import {
  FAKE_THREAD,
  fakeSummary,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

const OTHER = "00000000-0000-4000-8000-000000000002"

const ROWS = [
  { path: "runner/queue", kind: "folder" },
  { path: "runner/queue/types.ts", kind: "file" },
]

let runner: FakeRunner
let hidden: HiddenApp
let page: Page

test.beforeAll(async () => {
  runner = await startFakeRunner({
    threads: [
      fakeSummary(),
      fakeSummary({ id: OTHER, title: "Queue cleanup" }),
    ],
    routes: [
      {
        method: "GET",
        path: new RegExp(`^/v1/threads/${FAKE_THREAD}/files$`),
        handle: ({ request, response }) => {
          const q = new URL(request.path, "http://runner").searchParams.get("q")
          const files = q === "que" ? ROWS : []
          response.writeHead(200, { "content-type": "application/json" })
          response.end(JSON.stringify({ files, truncated: false }))
        },
      },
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

test("a file pick puts the path in the sent message", async () => {
  await page.goto(`app://app/threads/${FAKE_THREAD}`)
  const field = page.getByRole("textbox", { name: "Message" })
  await field.fill("Look at @que")
  const list = page.getByRole("listbox", { name: "Threads and files" })
  // The thread rows come first, then the file rows in the runner's order.
  await expect(list.getByRole("option")).toHaveText([
    "Queue cleanup",
    "queuerunner",
    "types.tsrunner/queue",
  ])
  await field.press("ArrowDown")
  await field.press("ArrowDown")
  await field.press("Enter")
  await expect(field).toHaveText("Look at @runner/queue/types.ts")
  await expect(list).toBeHidden()
  await field.press("Enter")
  await expect
    .poll(() => {
      const request = runner.requests.find(
        (r) => r.path === `/v1/threads/${FAKE_THREAD}/commands`,
      )
      return request && JSON.parse(request.body).draft.text
    })
    .toBe("Look at @runner/queue/types.ts")
})
