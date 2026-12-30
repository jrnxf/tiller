// A new thread keeps out of a checkout that another thread works in (thread
// screens spec 5.13). Value score: 78. Two agents in one checkout write over
// the work of each other. It crosses the read of the branch, a press of Send
// before its answer, and the command that the runner gets. The lower
// tests have the rule of the place, and no send that runs before the read.
//
// The bug: I press Send before the branch shows, while its read fails, or while
// the page reads it again, and the thread starts in the checkout where another
// thread works. A place that I pick during the wait is lost. A folder whose
// read never passes starts no thread at all.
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

test("a send waits for the branch, and stops when its read fails or a pick changes", async ({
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
  // not start on the failed read, and a second press changes nothing.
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
  // The chip said "This checkout", so the new place stops the send, one time.
  const alert = page.getByRole("alert")
  await expect(alert).toContainText("New worktree from main")
  await expect(sending).toBeHidden()
  expect(created).toEqual([])
  await field.press("Enter")
  // The runner of the test refuses it: the home of its worktrees is in the
  // temp folder of the system. The command says where the thread goes.
  await expect.poll(() => created.length).toBeGreaterThan(0)
  await expect(sending).toBeHidden()
  expect(created).toEqual([expect.objectContaining({ worktree: {} })])

  // The read fails again, and another place is picked during the wait.
  const failAgain = async () => {
    answers = Promise.resolve(false)
    const failed = page.waitForResponse("**/v1/folder-branch?*")
    await runner.start("Work here", folder)
    await (await failed).finished()
  }
  await failAgain()
  const late = Promise.withResolvers<boolean>()
  answers = late.promise
  await field.press("Enter")
  await expect(sending).toBeVisible()
  await page.getByRole("button", { name: "New worktree from main" }).click()
  await page.getByRole("menuitemradio", { name: "This checkout" }).click()
  late.resolve(true)
  await expect(sending).toBeHidden()
  await expect(field).toHaveText("Work beside it")
  expect(created).toHaveLength(1)

  // The pick of the checkout needs no read.
  await failAgain()
  await field.press("Enter")
  await expect.poll(() => created.length).toBe(2)
  expect(created[1]?.worktree).toBeUndefined()
})
