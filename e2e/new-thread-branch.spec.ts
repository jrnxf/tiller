// A new thread keeps out of a checkout that another thread works in (thread
// screens spec 5.13). Value score: 78. Two agents in one checkout write over
// the work of each other. It crosses the read of the branch, a press of Send
// before its answer, and the command that the runner gets. The lower
// tests have the rule of the place, and no send that runs before the read.
//
// The bug: I press Send before the branch shows, while its read fails, or while
// the page reads it again, and the thread starts in the checkout where another
// thread works.
import { expect, test } from "@playwright/test"
import { mkdir } from "node:fs/promises"

import { startDoorRunner, textStep, type DoorRunner } from "./support/door"

let runner: DoorRunner

test.beforeAll(async () => {
  runner = await startDoorRunner({
    start: textStep(1, "Done."),
    resume: [],
    messages: [{ has: "Work here", steps: [{ kind: "hold" }] }],
  })
})

test.afterAll(async () => {
  await runner?.release()
  await runner?.stop()
})

test("a send waits for the branch, and stops when its read fails", async ({
  page,
}, testInfo) => {
  // The runner trusts no folder in the temp folder of the system.
  const folder = testInfo.outputPath("shop")
  await mkdir(folder, { recursive: true })
  for (const args of [
    ["init", "-q", "-b", "main"],
    [
      ..."-c user.name=Test -c user.email=test@example.com".split(" "),
      ..."-c commit.gpgsign=false commit -q --allow-empty -m start".split(" "),
    ],
  ]) {
    const git = Bun.spawn(["git", ...args], { cwd: folder, stderr: "pipe" })
    if ((await git.exited) !== 0) {
      throw new Error(`git: ${await new Response(git.stderr).text()}`)
    }
  }
  await runner.request("POST", "/v1/repositories", { folder, trust: true })
  await runner.start("Work here", folder)

  const created: { worktree?: object }[] = []
  page.on("request", (request) => {
    if (request.url().endsWith("/commands")) {
      created.push(request.postDataJSON() as { worktree?: object })
    }
  })
  let answers = Promise.resolve(false)
  await page.route("**/v1/folder-branch?*", async (route) => {
    await ((await answers)
      ? route.continue()
      : route.fulfill({ status: 500, body: "" }))
  })
  await page.goto(await runner.pair())
  await expect(page).toHaveURL(`${runner.url}/`)
  const field = page.getByRole("textbox", { name: "Task" })
  await field.fill("Work beside it")
  await field.press("Enter")
  await expect(page.getByRole("alert")).toBeVisible()
  await expect(field).toHaveText("Work beside it")
  expect(created).toEqual([])

  // A thread that starts there makes the page read again. The next Send does
  // not start on the failed read. A second press starts no second thread.
  const answer = Promise.withResolvers<boolean>()
  answers = answer.promise
  const again = page.waitForRequest("**/v1/folder-branch?*")
  await runner.start("Work here", folder)
  await again
  await field.press("Enter")
  const sending = page
    .getByRole("button", { name: "Send", exact: true })
    .getByRole("status")
  await expect(sending).toBeVisible()
  await field.press("Enter")
  answer.resolve(true)
  // The runner of the test refuses it: the home of its worktrees is in the
  // temp folder of the system. The command says where the thread goes.
  await expect.poll(() => created.length).toBeGreaterThan(0)
  await expect(sending).toBeHidden()
  expect(created).toEqual([expect.objectContaining({ worktree: {} })])
})
