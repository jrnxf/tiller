// A new thread keeps out of a checkout that another thread works in (thread
// screens spec 5.13). Value score: 78. Two agents in one checkout write over
// the work of each other. It crosses the read of the branch, a press of Send
// before its answer, and the command that the runner gets. The lower
// tests have the rule of the place, and no send that runs before the read.
//
// The bugs: I press Send before the branch shows, and the thread starts in the
// checkout where another thread works. I switch the branch in a terminal, and
// the thread starts on it while the page names the old one. A folder whose read
// never passes starts no thread at all.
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

test("a send waits for the branch, and stops when a terminal switched it", async ({
  page,
}, testInfo) => {
  // The runner trusts no folder in the temp folder of the system.
  const folder = testInfo.outputPath("shop")
  await mkdir(folder, { recursive: true })
  const git = async (args: string) => {
    const run = Bun.spawn(["git", ...args.split(" ")], {
      cwd: folder,
      stderr: "pipe",
    })
    if ((await run.exited) !== 0) {
      throw new Error(`git: ${await new Response(run.stderr).text()}`)
    }
  }
  await git("init -q -b main")
  await git(
    "-c user.name=Test -c user.email=test@example.com -c commit.gpgsign=false commit -q --allow-empty -m start",
  )
  await runner.request("POST", "/v1/repositories", { folder, trust: true })
  await runner.start("Work here", folder)

  const created: { worktree?: object }[] = []
  page.on("request", (request) => {
    if (request.url().endsWith("/commands")) {
      created.push(request.postDataJSON() as { worktree?: object })
    }
  })
  const answer = Promise.withResolvers<boolean>()
  let answers = answer.promise
  await page.route("**/v1/folder-branch?*", async (route) => {
    await ((await answers)
      ? route.continue()
      : route.fulfill({ status: 500, body: "" }))
  })
  await page.goto(await runner.pair())
  await expect(page).toHaveURL(`${runner.url}/`)
  const field = page.getByRole("textbox", { name: "Task" })
  await field.fill("Work beside it")
  const send = page.getByRole("button", { name: "Send", exact: true })
  const sending = send.getByRole("status")
  // The page takes no Enter before it knows the machine and its folders.
  await expect(send).toBeEnabled()
  await field.press("Enter")
  await expect(sending).toBeVisible()
  await field.press("Enter")
  expect(created).toEqual([])
  answer.resolve(true)
  // The runner of the test refuses it: the home of its worktrees is in the
  // temp folder of the system. The command says where the thread goes.
  const alert = page.getByRole("alert")
  await expect(alert).toBeVisible()
  await expect(sending).toBeHidden()
  expect(created).toEqual([expect.objectContaining({ worktree: {} })])

  // The page reads nothing from here on, so only the runner knows the branch.
  await page.getByRole("button", { name: "New worktree from main" }).click()
  await page.getByRole("menuitemradio", { name: "This checkout" }).click()
  await expect(page.getByRole("button", { name: "main" })).toBeVisible()
  answers = Promise.resolve(false)
  await git("switch -q -c feature")
  await field.press("Enter")
  await expect(alert).toHaveText(
    "The place changed to “feature”. Send it again to start there.",
  )
  await expect(page.getByRole("button", { name: "feature" })).toBeVisible()
  await expect(field).toHaveText("Work beside it")

  await field.press("Enter")
  await expect(page.locator('[data-slot="thread-view"]')).toBeVisible()
  expect(created).toHaveLength(3)
  expect(created[2]?.worktree).toBeUndefined()
})
