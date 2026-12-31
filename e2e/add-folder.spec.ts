// A paired browser adds a folder with its trust mark (runner spec 5.11,
// decision 0026). Value score: 72. A mark lets the hooks of a repository run on
// the Mac, so the page and the switch of the runner must agree. The runner tests
// have each refusal. No lower test has the page of a real door.
//
// The bugs: the browser offers the form while the owner has the switch off. A
// refused path is lost. Esc closes the form and the folder is trusted anyway.
// After the add, my task text is gone, or the thread starts with no project.
import { expect, test } from "@playwright/test"
import { mkdir } from "node:fs/promises"

import { startDoorRunner, textStep, type DoorRunner } from "./support/door"

let runner: DoorRunner

test.beforeAll(async () => {
  runner = await startDoorRunner({ start: textStep(1, "Done."), resume: [] })
})

test.afterAll(async () => {
  await runner?.stop()
})

test("a browser adds a folder only while the switch is on, and keeps the draft", async ({
  page,
}, testInfo) => {
  // The runner trusts no folder in the temp folder of the system.
  const folder = testInfo.outputPath("shop")
  await mkdir(folder, { recursive: true })
  // Without its own repository, the folder counts as a part of this checkout.
  expect(await Bun.spawn(["git", "init", "-q"], { cwd: folder }).exited).toBe(0)
  await page.goto(await runner.pair())
  await expect(page).toHaveURL(`${runner.url}/`)
  const task = page.getByRole("textbox", { name: "Task" })
  await task.fill("Fix the totals")
  const chip = page.locator('[data-slot="new-thread-repository"]')
  const choose = page.locator('[data-slot="new-thread-choose-folder"]')
  await chip.click()
  await expect(
    page.locator('[data-slot="new-thread-choose-off"]'),
  ).toContainText("Paired devices may add folders")
  await expect(choose).toHaveCount(0)

  await runner.request("PATCH", "/v1/settings", {
    pairedDevicesAddFolders: true,
  })
  await page.reload()
  await chip.click()
  await choose.click()
  const form = page.getByRole("dialog", { name: "Add a repository" })
  const path = form.getByRole("textbox", { name: "Folder" })
  await path.fill(`${folder}-gone`)
  await path.press("Enter")
  await expect(form.getByRole("alert")).toContainText("It does not exist")
  await expect(path).toHaveValue(`${folder}-gone`)
  await path.fill(folder)
  // Esc closes nothing while the runner works: the mark would come unseen.
  await runner.silent(async () => {
    await path.press("Enter")
    await path.press("Escape")
    await expect(form.getByRole("button", { name: "Cancel" })).toBeDisabled()
  })
  await expect(form).toHaveCount(0)
  await expect(chip).toContainText("shop")
  await expect(task).toHaveText("Fix the totals")
  await expect(task).toBeFocused()

  const sent = page.waitForRequest((one) => one.url().endsWith("/commands"))
  await task.press("Enter")
  expect(JSON.stringify((await sent).postDataJSON())).toContain(folder)
})
