import { expect, test, type Page } from "@playwright/test"

import { startDoorRunner, textStep, type DoorRunner } from "./support/door"

let runner: DoorRunner

test.beforeAll(async () => {
  runner = await startDoorRunner({ start: textStep(1, "Done."), resume: [] })
})

test.afterAll(async () => {
  await runner?.stop()
})

const field = (page: Page) => page.getByRole("textbox", { name: "Task" })
const sendOf = (page: Page) =>
  page.getByRole("button", { name: "Send", exact: true })

/** Pairs the page, and leaves the words as a draft that the address names. */
async function openDraft(page: Page, words: string) {
  await page.goto(await runner.pair())
  await expect(page).toHaveURL(`${runner.url}/`)
  await page.getByText("Pick a folder").click()
  await page.locator('[data-slot="new-thread-no-folder"]').click()
  await field(page).fill(words)
  await expect(page).toHaveURL(/\?draft=/)
}

// Value 78: one press of Send must start one agent. No lower test has the two
// pages of one draft, the history and a send that is on its way.
//
// The bug: the owner sends on a slow link, leaves, and goes Back. The draft
// shows with Send on, and a second press starts a second thread.
test("a draft that opens again during its send starts one thread", async ({
  page,
}) => {
  await runner.start("Another thread")
  await openDraft(page, "Start once")
  const held = Promise.withResolvers<void>()
  await page.route("**/v1/threads/*/commands", async (route) => {
    await held.promise
    await route.continue()
  })
  const send = page.getByRole("button", { name: "Send", exact: true })
  const asked = page.waitForRequest("**/v1/threads/*/commands")
  await send.click()
  await asked
  await page.getByRole("link", { name: /Another thread/ }).click()
  // The address changes first. The page of the draft closes with the view.
  await expect(page.locator('[data-slot="thread-view"]')).toBeVisible()
  await page.goBack()
  await expect(field(page)).toHaveText("Start once")
  // Send turns while the first send is on its way.
  await expect(send.getByRole("status")).toBeVisible()
  await field(page).press("Enter")
  held.resolve()
  await expect(page).toHaveURL(/\/threads\/[0-9a-f-]{36}$/)
  await expect(
    page.locator('[data-slot="thread-view"] [data-slot="thread-message"]'),
  ).toHaveText(["Start once"])
  await expect(page.getByRole("link", { name: /Start once/ })).toHaveCount(1)
})

// Value 66: words that the owner typed must not go. The storage of two real
// windows, with their events, is in no lower test.
//
// The bugs: a window with older words writes them over the newer ones. A draft
// that one window sent stays in the other one, with Send on.
test("a second window keeps the words of a draft, and lets a sent one go", async ({
  page,
  context,
}) => {
  await openDraft(page, "Words")
  const second = await context.newPage()
  await second.goto(page.url())
  await expect(field(second)).toHaveText("Words")

  // The caret is at the end of the words.
  await page.reload()
  await expect(field(page)).toBeFocused()
  await page.keyboard.type(" and more")
  await expect(field(page)).toHaveText("Words and more")
  const stored = () =>
    page.evaluate(() => localStorage.getItem("tiller.threads.unsent.v1"))
  await expect.poll(stored).toContain("Words and more")

  await second
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("notes"),
    })
  await expect.poll(stored).toContain("notes.txt")
  expect(await stored()).toContain("Words and more")

  // The file has its name in the text, after the words of the first window.
  await page.reload()
  await expect(field(page)).toHaveText(/^Words and more notes\.txt$/)
  await page.getByRole("button", { name: "Send", exact: true }).click()
  await expect(page).toHaveURL(/\/threads\//)
  await expect(second).toHaveURL(`${runner.url}/`)
  await expect(field(second)).toHaveText("")
})

// Value 74: one draft must start one agent, also from two windows. The lock of
// the browser and the storage of two real windows are in no lower test.
//
// The bug: each window knew only its own sends, so a press in the second one
// started a second thread.
test("two windows that send one draft start one thread", async ({
  page,
  context,
}) => {
  await openDraft(page, "Start in one window")
  const second = await context.newPage()
  await second.goto(page.url())
  await expect(field(second)).toHaveText("Start in one window")
  const held = Promise.withResolvers<void>()
  await context.route("**/v1/threads/*/commands", async (route) => {
    await held.promise
    await route.continue()
  })
  // Each open window can deliver the message to the machine.
  const asked = context.waitForEvent("request", (request) =>
    request.url().endsWith("/commands"),
  )
  await sendOf(page).click()
  await asked

  // The window that was open already hears of the send.
  await expect(sendOf(second).getByRole("status")).toBeVisible()
  await field(second).press("Enter")
  await expect(sendOf(second).getByRole("status")).toBeVisible()

  held.resolve()
  await expect(page).toHaveURL(/\/threads\/[0-9a-f-]{36}$/)
  await expect(second).toHaveURL(`${runner.url}/`)
  await expect(field(second)).toHaveText("")
  await expect(
    page.getByRole("link", { name: /Start in one window/ }),
  ).toHaveCount(1)
})
