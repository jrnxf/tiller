import { expect, test } from "@playwright/test"

import { sharedState } from "./support/session"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL, storageState: sharedState() })

// The fake service plays one recording for each run, whatever the agent and
// the input are. The run ends after about 15 s.
const runUrl =
  /\/threads\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

test("a manual start opens the live run and it streams to Success", async ({
  page,
}) => {
  test.setTimeout(45_000)
  // The form of the agents in code opens for an agent that the URL names.
  await page.goto("/?agent=failing-tool")
  const composer = page.locator("[data-screen=new-thread] [data-slot=composer]")
  await expect(composer).toBeVisible()
  // "@" and a word in the box name the agent, and leave the text.
  const field = composer.getByRole("textbox")
  await field.pressSequentially("@ech")
  await page.getByRole("option", { name: /echo/ }).waitFor()
  await field.press("Enter")
  await expect(composer.locator("[data-slot=agent-picker]")).toHaveText(/echo/)
  await expect(field).toHaveValue("")
  await field.fill("calendar")
  await field.press("Enter")

  await expect(page).toHaveURL(runUrl)
  const view = page.locator("[data-slot=run-view]")
  await expect(view).toHaveAttribute("data-run-state", "running")
  await expect(view).toHaveAttribute("data-run-state", "succeeded", {
    timeout: 30_000,
  })
  await expect(page.locator("[data-slot=run-facts]")).toContainText("Finished")
})
