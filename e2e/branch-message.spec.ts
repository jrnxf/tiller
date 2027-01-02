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

// Value score: 88. The owner opens the new thread from the list before the
// page gets the answer of the command, and writes there. Two texts then want
// one field. No lower test has the answer, the draft and an open field.
//
// The bugs: the branch came late, and my first word in it threw my message
// away. I pressed Branch from here again, and the words that I had in the
// branch were gone.
test("a branch that is open already keeps the words that stand there", async ({
  page,
}) => {
  const first = await runner.start("Read the times")
  await page.goto(await runner.pair())
  // The row of the list comes first. The line of a branch has the same link.
  const row = page.locator(`a[href="/threads/${first}"]`).first()
  await row.click()
  const field = page.getByRole("textbox", { name: "Message", exact: true })
  const branches = page.getByRole("link", { name: /Read the times \(branch\)/ })
  const line = page.locator('[data-slot="branched-from"]')
  const press = async () => {
    await page
      .locator('[data-slot="thread-message"]', { hasText: "Print the times" })
      .hover()
    await page.getByRole("button", { name: "Message actions" }).last().click()
    await page.getByRole("menuitem", { name: "Branch from here" }).click()
  }
  await field.fill("Print the times")
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeEnabled()
  await field.press("Enter")
  const ends = async () =>
    (await runner.log(first)).filter(({ type }) => type === "result").length
  await expect.poll(ends).toBe(2)
  const had = await branches.count()

  // The thread is there, and the answer comes when the owner writes in it.
  const answer = Promise.withResolvers<void>()
  let lose = false
  await page.route("**/v1/threads/*/commands", async (route) => {
    if (route.request().postDataJSON()?.type !== "thread.branch") {
      return route.continue()
    }
    const response = await route.fetch()
    if (lose) {
      lose = false
      return route.abort()
    }
    await answer.promise
    return route.fulfill({ response })
  })
  await press()
  await expect(branches).toHaveCount(had + 1)
  await branches.first().click()
  await expect(line).toBeVisible()
  await field.pressSequentially("In color")
  await field.press("ArrowLeft")
  answer.resolve()
  const words = () => field.evaluate(({ textContent }) => textContent)
  await expect.poll(words).toBe("Print the times\n\nIn color")
  // The caret and the undo are those of the owner.
  await field.pressSequentially("u")
  await expect.poll(words).toBe("Print the times\n\nIn colour")
  for (let i = 0; i < 3; i++) await field.press("ControlOrMeta+z")
  await expect.poll(words).toMatch(/^Print the times\n*$/)
  for (let i = 0; i < 3; i++) await field.press("ControlOrMeta+Shift+z")
  await expect.poll(words).toBe("Print the times\n\nIn colour")
  await page.reload()
  await expect.poll(words).toBe("Print the times\n\nIn colour")

  // The answer gets lost, and the owner writes in the branch before a new press.
  await row.click()
  lose = true
  await press()
  // The toast names its Close button only under the pointer or with the focus.
  await page.getByText("Could not make the branch").hover()
  await page.getByRole("button", { name: "Close", exact: true }).click()
  await expect(branches).toHaveCount(had + 2)
  await branches.first().click()
  await expect(line).toBeVisible()
  await expect(field).toHaveText("")
  await field.fill("On one page")
  const used = page.url()
  await row.click()
  await press()
  await expect(line).toBeVisible()
  await expect(field).toHaveText("Print the times")
  await expect(branches).toHaveCount(had + 3)
  await page.goto(used)
  await expect(field).toHaveText("On one page")
})
