// "Branch from here" on a message of the owner (edit and branch spec 6). Value
// score: 82. The words of the owner go from one thread to another over a
// command whose answer can get lost. The runner tests prove one thread for one
// command, and no lower test has the page that sends it a second time, the
// draft of the new thread and its field.
//
// The bugs: I pressed Branch from here, and my message was gone from both
// threads. The connection dropped, I pressed again, and I had two branches.
import { expect, test } from "@playwright/test"

import { startDoorRunner, textStep, type DoorRunner } from "./support/door"

let runner: DoorRunner

test.beforeAll(async () => {
  runner = await startDoorRunner({
    start: [
      {
        kind: "event",
        event: {
          type: "run.start",
          model: "opus",
          tools: [],
          sessionId: "session-1",
          resumed: false,
        },
      },
      ...textStep(1, "Done."),
    ],
    resume: [],
  })
})

test.afterAll(async () => {
  await runner?.stop()
})

test("a branch opens with the message in its field, also after a lost answer", async ({
  page,
}) => {
  const first = await runner.start("Count the laps")
  await page.goto(await runner.pair())
  await page.getByRole("link", { name: /Count the laps/ }).click()
  const messages = page.locator('[data-slot="thread-message"]')
  const field = page.getByRole("textbox", { name: "Message", exact: true })
  const send = page.getByRole("button", { name: "Send", exact: true })
  await field.fill("Limit the laps")
  await expect(send).toBeEnabled()
  await field.press("Enter")
  const ends = async () =>
    (await runner.log(first)).filter(({ type }) => type === "result").length
  await expect.poll(ends).toBe(2)
  const before = await runner.log(first)

  // The runner takes the command, and its answer gets lost once.
  let lose = true
  await page.route("**/v1/threads/*/commands", async (route) => {
    if (!lose) return route.continue()
    lose = false
    await route.fetch()
    await route.abort()
  })
  await messages.last().hover()
  await page.getByRole("button", { name: "Message actions" }).last().click()
  await page.getByRole("menuitem", { name: "Branch from here" }).click()
  await expect(page.getByText("Could not make the branch")).toBeVisible()
  await expect(messages).toHaveText(["Count the laps", "Limit the laps"])

  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.locator('[data-slot="branched-from"]')).toBeVisible()
  await expect(messages).toHaveText(["Count the laps"])
  await expect(field).toHaveText("Limit the laps")
  await expect(field).toBeFocused()
  await page.reload()
  await expect(field).toHaveText("Limit the laps")

  await expect(page.getByRole("link", { name: /\(branch\)/ })).toHaveCount(1)
  expect(await runner.log(first)).toEqual(before)
})
