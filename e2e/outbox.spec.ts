import { expect, test, type Page } from "@playwright/test"

import { startDoorRunner, textStep, type DoorRunner } from "./support/door"

let runner: DoorRunner

test.beforeAll(async () => {
  runner = await startDoorRunner({
    start: textStep(1, "Done with it."),
    resume: [],
  })
})

test.afterAll(async () => {
  await runner?.stop()
})

const pending = (page: Page) =>
  page.locator('[data-slot="thread-pending-message"]')

async function send(page: Page, text: string) {
  await page.getByRole("textbox").fill(text)
  await page.getByRole("textbox").press("Enter")
}

/** The messages that the runner has in the log of a thread, in order. */
const arrived = async (thread: string) =>
  (await runner.log(thread)).flatMap((entry) =>
    entry.type === "user.message" ? [entry.text] : [],
  )

/** Whether this browser holds its saved copy of the automations. */
const hasSavedAutomations = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const open = indexedDB.open("tiller-saved")
        // The page makes the database, never this read.
        open.addEventListener("upgradeneeded", () => open.transaction?.abort())
        open.addEventListener("error", () => resolve(false))
        open.addEventListener("success", () => {
          const db = open.result
          const count = db
            .transaction("automations")
            .objectStore("automations")
            .count()
          count.addEventListener("success", () => {
            db.close()
            resolve(count.result > 0)
          })
        })
      }),
  )

// Value 85: the promise of the outbox, "no connection loses nothing". The
// IndexedDB of a real browser, its locks, the closed door and the receipts of
// the runner are all real. The lower tests use a fake IndexedDB and a fake
// machine, and show neither the page after a reload nor a real door.
//
// The bugs: a message that I sent with no connection is gone after a reload.
// It arrives two times, or after the message that I sent later. A thread that
// I started with no connection never starts, or the page of it stays empty.
//
// A pause that I sent with no connection never reaches the machine, so the
// automation runs in the morning.
test("what I send while the machine is away arrives once and in order", async ({
  page,
}) => {
  // The page waits for its own retries, up to 30s after a long outage.
  test.setTimeout(120_000)
  await page.goto(await runner.pair())
  await expect(page).toHaveURL(`${runner.url}/`)
  const thread = await runner.start("Zero")
  await runner.request("POST", "/v1/automations", {
    kind: "reminder",
    name: "Morning check",
    prompt: "Check it.",
    madeBy: { kind: "page" },
    trigger: {
      kind: "time",
      rule: { type: "cron", cron: "0 9 * * *", timeZone: "UTC" },
    },
  })
  await page.goto(`${runner.url}/threads/${thread}`)
  const state = page.locator('[data-slot="thread-state"]')
  await expect(state).toHaveText("Done")
  // With no saved copy, the page of the automations is empty while the door is
  // closed.
  await expect.poll(() => hasSavedAutomations(page)).toBe(true)

  await runner.request("PATCH", "/v1/door", { on: false })
  await send(page, "One")
  await expect(pending(page)).toHaveCount(1)
  await send(page, "Two")
  await expect(pending(page)).toHaveCount(2)
  const lines = page.locator('[data-slot="thread-delivery"]')
  await expect(lines).toContainText([/^Waiting for/, /^Waiting for/], {
    timeout: 20_000,
  })
  await page.reload()
  await expect(pending(page)).toHaveCount(2, { timeout: 20_000 })

  await page.goto(`${runner.url}/`)
  await page.getByText("Pick a folder").click()
  await page.locator('[data-slot="new-thread-no-folder"]').click()
  await page.getByRole("textbox").fill("A new thread")
  await page.getByRole("button", { name: "Send", exact: true }).click()
  const waiting = page.locator('[data-slot="waiting-thread"]')
  await expect(waiting).toBeVisible({ timeout: 20_000 })
  const made = page.url().split("/").at(-1) ?? ""
  await page.reload()
  await expect(waiting).toBeVisible({ timeout: 20_000 })

  await page.goto(`${runner.url}/automations`)
  await page.getByRole("button", { name: "Morning check" }).click()
  await page.locator('[data-command="pause-automation"]').click()
  const change = page.locator('[data-slot="waiting-change"]')
  await expect(change).toHaveAttribute("data-does", "pause")
  await page.goto(`${runner.url}/threads/${made}`)
  await expect(waiting).toBeVisible({ timeout: 20_000 })

  await runner.request("PATCH", "/v1/door", { on: true })
  await expect(state).toHaveText("Done", { timeout: 60_000 })
  await expect(page.locator('[data-slot="waiting-row"]')).toHaveCount(0)
  expect(await arrived(thread)).toEqual(["Zero", "One", "Two"])
  expect(await arrived(made)).toEqual(["A new thread"])
  await expect
    .poll(() => runner.request("GET", "/v1/automations"))
    .toMatchObject({ automations: [{ state: "paused" }] })
})

// Value 72: a machine that hangs, or that lost its power, closes no connection.
// A closed door, as above, fails each read at once and does not show this. The
// kept list, the loader and the outbox of a real browser are in it together.
//
// The bugs: the new thread page keeps its skeleton, and Send stays off, for as
// long as the machine does not answer. The message that I sent then arrives
// two times.
test("a machine that takes a connection and never answers holds a new message", async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.goto(await runner.pair())
  await expect(page).toHaveURL(`${runner.url}/`)
  const thread = await runner.start("Before the silence")
  await page.goto(`${runner.url}/threads/${thread}`)
  await expect(page.locator('[data-slot="thread-state"]')).toHaveText("Done")

  await runner.silent(async () => {
    await page.goto(`${runner.url}/`)
    await page.getByText("Pick a folder").click()
    await page.locator('[data-slot="new-thread-no-folder"]').click()
    await page.getByRole("textbox").fill("Into the silence")
    await page.getByRole("button", { name: "Send", exact: true }).click()
    await expect(page.locator('[data-slot="waiting-thread"]')).toBeVisible({
      timeout: 20_000,
    })
  })
  const made = page.url().split("/").at(-1) ?? ""
  await expect(page.locator('[data-slot="thread-state"]')).toHaveText("Done", {
    timeout: 60_000,
  })
  expect(await arrived(made)).toEqual(["Into the silence"])
})
