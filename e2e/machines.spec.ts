import { expect, test, type Page } from "@playwright/test"

import { startDoorRunner, textStep, type DoorRunner } from "./support/door"
import { savedIds } from "./support/saved"

let home: DoorRunner
let other: DoorRunner

test.beforeAll(async () => {
  const script = { start: textStep(1, "Done with it."), resume: [] }
  home = await startDoorRunner(script)
  other = await startDoorRunner(script)
  await home.request("PUT", "/v1/door/machines", {
    key: "other",
    origin: other.url,
  })
  await other.request("PUT", "/v1/home", { home: home.url })
})

test.afterAll(async () => {
  await other?.stop()
  await home?.stop()
})

const arrived = async (runner: DoorRunner, thread: string) =>
  (await runner.log(thread)).flatMap((entry) =>
    entry.type === "user.message" ? [entry.text] : [],
  )

async function send(page: Page, text: string) {
  await page.getByRole("textbox").fill(text)
  await page.getByRole("textbox").press("Enter")
}

// Value 80: one page holds two machines, and each message must reach its own.
// The two doors, their preflights, the policy of the page, the bearer and the
// outbox in IndexedDB are all real. The lower tests have one machine, or a fake
// `fetch`.
//
// The bugs: a message for one machine goes to the other one, also when it
// waited while its machine was off. The threads of the home do not show while
// the other machine is off. A removed machine still knows this device.
test("each message reaches its own machine, and a removed one forgets this device", async ({
  page,
}) => {
  // The page waits for its own retries, up to 30s after a long outage.
  test.setTimeout(120_000)
  await page.goto(await home.pair())
  await expect(page).toHaveURL(`${home.url}/`)
  const here = await home.start("At home")
  const there = await other.start("At the other")

  await page.goto(`${home.url}/?settings=machines`)
  await page.locator('[name="machine-link"]').fill(await other.pair())
  await page.locator('[data-command="add-machine"]').click()
  const rows = page.locator('[data-slot="machine-row"]')
  await expect(rows).toHaveCount(2, { timeout: 20_000 })

  const state = page.locator('[data-slot="thread-state"]')
  await page.goto(`${home.url}/threads/${here}`)
  await expect(state).toHaveText("Done")
  await send(page, "For the home")
  await expect.poll(() => arrived(home, here)).toHaveLength(2)
  // The page can write to a thread of a machine that is off only when it has
  // the copy of that thread. It reads the copy some time after the add.
  await expect.poll(() => savedIds(page, "threads")).toContain(there)

  await other.request("PATCH", "/v1/door", { on: false })
  await page.goto(`${home.url}/threads/${there}`)
  await send(page, "For the other")
  await expect(page.locator('[data-slot="thread-delivery"]')).toContainText(
    /^Waiting for/,
    { timeout: 20_000 },
  )
  await page.goto(`${home.url}/`)
  await expect(page.getByText("At home")).toBeVisible()

  await other.request("PATCH", "/v1/door", { on: true })
  await expect
    .poll(() => arrived(other, there), { timeout: 60_000 })
    .toEqual(["At the other", "For the other"])
  expect(await arrived(home, here)).toEqual(["At home", "For the home"])

  await page.goto(`${home.url}/?settings=machines`)
  await page.locator('[data-command="remove-machine"]').click()
  await page
    .locator('[data-slot="remove-machine-dialog"]')
    .getByRole("button", { name: "Remove" })
    .click()
  await expect(rows).toHaveCount(1)
  await expect
    .poll(() => other.request("GET", "/v1/devices"))
    .toEqual({ devices: [] })
})
