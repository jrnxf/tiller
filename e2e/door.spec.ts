import { expect, test } from "@playwright/test"

import { textStep } from "../tests/support/mac-script"
import { startDoorRunner, type DoorRunner } from "./support/door"

let runner: DoorRunner

const reply = "The login form keeps the whole password now."

test.beforeAll(async () => {
  runner = await startDoorRunner({
    start: textStep(1, reply),
    resume: [],
  })
})

test.afterAll(async () => {
  await runner?.stop()
})

// The door of the test has its own certificate. The first option does not cover
// the script of the service worker, and the second one does.
test.use({
  ignoreHTTPSErrors: true,
  launchOptions: { args: ["--ignore-certificate-errors"] },
})

// Value 95: the core promise of the app with no server. The production build,
// the door, the pairing, the cookie and the runner core are all real. No lower
// test shows that the page and the runner agree on the paths.
//
// The bugs: a new phone sees no pairing screen, or its link pairs nothing. The
// page still asks for a path of the hub, so it prints an error and shows no
// thread. One message starts two turns. A reload asks for a new pairing, or
// loses the thread.
test("a phone pairs with a runner, starts a thread, and keeps it after a reload", async ({
  page,
}) => {
  const problems: string[] = []
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text())
  })
  page.on("pageerror", (error) => problems.push(error.message))

  await page.goto(await runner.pair())
  await expect(page).toHaveURL(`${runner.url}/`)
  await page.getByText("Pick a folder").click()
  await page.locator('[data-slot="new-thread-no-folder"]').click()
  await page.getByRole("textbox").fill("Fix the login form")
  // A runner that just started looks for its agents first, about a second.
  await page.getByRole("button", { name: "Send", exact: true }).click()
  await expect(page).toHaveURL(/\/threads\/[0-9a-f-]{36}$/)
  const view = page.locator('[data-slot="thread-view"]')
  const state = page.locator('[data-slot="thread-state"]')
  await expect(view).toContainText(reply)
  await expect(state).toHaveText("Done")

  await page.reload()
  await expect(state).toHaveText("Done")
  await expect(view.locator('[data-slot="thread-message"]')).toHaveText([
    "Fix the login form",
  ])
  await expect(view.getByText(reply)).toHaveCount(1)
  expect(problems).toEqual([])
})
