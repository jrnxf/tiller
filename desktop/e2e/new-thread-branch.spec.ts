// The hidden Electron check of a new thread whose send failed. Value score:
// 72. The window sends the command itself, with no copy on the device, so only
// here a 503 of the runner reaches the new thread page.
//
// The bug: my send failed, another thread started in the checkout, and my next
// send started beside it, because the page took its own default for my pick.
import { expect, test, type Page } from "@playwright/test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// oxlint-disable-next-line tiller/desktop-wall -- the runner decides where the thread starts, and the fake runner has no such check
import {
  startDoorRunner,
  textStep,
  type DoorRunner,
} from "../../e2e/support/door"
import { startHiddenApp, type HiddenApp } from "./app"

let runner: DoorRunner
let hidden: HiddenApp
let page: Page
/** A runner trusts no folder in the temp folder. */
let folder: string

test.beforeAll(async () => {
  runner = await startDoorRunner({
    start: textStep(1, "Done."),
    resume: [],
    messages: [{ has: "Work here", steps: [{ kind: "hold" }] }],
  })
  const cache = join(homedir(), ".cache")
  mkdirSync(cache, { recursive: true })
  folder = realpathSync(mkdtempSync(join(cache, "tiller-desktop-branch-")))
  const git = Bun.spawn(
    [
      "sh",
      "-c",
      "git init -q -b main && git -c user.name=Test -c user.email=test@example.com -c commit.gpgsign=false commit -q --allow-empty -m start",
    ],
    { cwd: folder },
  )
  if ((await git.exited) !== 0) throw new Error("git made no repository.")
  await runner.request("POST", "/v1/repositories", { folder, trust: true })
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.socket },
  })
  ;({ page } = hidden)
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.release()
  await runner?.stop()
  if (folder !== undefined) rmSync(folder, { recursive: true, force: true })
})

test("a send after a failed one stays out of a checkout where a thread works", async () => {
  // `page.route` does not see the requests of the app origin.
  await page.evaluate(() => {
    const real = window.fetch
    const created: string[] = []
    const send = async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      if (request.method !== "POST" || !request.url.endsWith("/commands"))
        return real(request)
      created.push(await request.clone().text())
      return created.length === 1
        ? new Response("", { status: 503 })
        : real(request)
    }
    Object.assign(window, { created, fetch: send })
  })
  const created = () =>
    page.evaluate(() =>
      (window as unknown as { created: string[] }).created.map(
        (one) => JSON.parse(one) as unknown,
      ),
    )
  const field = page.getByRole("textbox", { name: "Task" })
  const send = page.getByRole("button", { name: "Send", exact: true })
  const alert = page.getByRole("alert")
  await field.fill("Work beside it")
  await expect(page.getByRole("button", { name: "main" })).toBeVisible()
  await send.click()
  await expect(alert).toBeVisible()
  await runner.start("Work here", folder)

  await send.click()
  const moved = "New worktree from main"
  await expect(alert).toHaveText(
    `The place changed to “${moved}”. Send it again to start there.`,
  )
  await expect(page.getByRole("button", { name: moved })).toBeVisible()
  // The runner of the test refuses it: the home of its worktrees is in the
  // temp folder of the system. The command says where the thread goes.
  await send.click()
  await expect.poll(async () => (await created()).length).toBe(3)
  expect((await created())[2]).toMatchObject({
    worktree: {},
    expects: { picked: false },
  })
})
