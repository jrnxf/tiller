// The hidden Electron check of the pairing code (sign-in spec, issue 08).
// Value score: 66. It is the one place where two devices meet: the window, the
// bridge, a real runner and its door. pair.spec.ts proves the redeem, and the
// tests of the runner prove that a code ends. No other test proves that the
// sheet reads the redeem of another device, or that it ends its code.

import { expect, test } from "@playwright/test"
import { join } from "node:path"

import { startDoorRunner, type DoorRunner } from "../../e2e/support/door"
import { SOCKET_FILE } from "../../runner/launchd/paths"
import { startHiddenApp, type HiddenApp } from "./app"

let runner: DoorRunner
let hidden: HiddenApp

test.beforeAll(async () => {
  runner = await startDoorRunner({ start: [], resume: [] })
  hidden = await startHiddenApp({
    env: {
      TILLER_DESKTOP_RUNNER_SOCKET: join(runner.folder, "data", SOCKET_FILE),
    },
  })
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

/** Redeems a code at the door, as a phone does. Gives the HTTP status. */
async function redeem(code: string): Promise<number> {
  const answer = await fetch(`${runner.url}/v1/pair/redeem`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: runner.url,
      "sec-fetch-site": "same-origin",
    },
    body: JSON.stringify({
      code,
      kind: "device",
      client: "browser",
      name: "Safari on iPhone",
    }),
    // The certificate of the test is its own.
    tls: { rejectUnauthorized: false },
  })
  return answer.status
}

// The bugs: the sheet still shows a code that my phone used. A code that I
// closed, or that the sheet shows as ended, still lets a phone in.
test("a used code stays on the screen, or a code that I no longer see still pairs", async () => {
  const { page } = hidden
  // A fake clock of the page only: the runner keeps the real time.
  await page.clock.install()
  await page.evaluate(() => {
    location.assign("/?settings=phone")
  })
  const pair = page
    .locator('[data-slot="pair-phone"]')
    .getByRole("button", { name: "Pair a phone" })
  const sheet = page.locator('[data-slot="pairing-sheet"]')
  const shown = sheet.locator('[data-slot="pairing-code"]')
  const open = async () => {
    await pair.click()
    return (await shown.innerText()).replaceAll("-", "")
  }

  const used = await open()
  expect(await redeem(used)).toBe(200)
  await expect(sheet.locator('[data-slot="pairing-paired"]')).toContainText(
    "Safari on iPhone",
  )
  await expect(shown).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(sheet).toHaveCount(0)

  const ends = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      response.url().includes("/v1/pairings/"),
  )
  const closed = await open()
  await page.keyboard.press("Escape")
  await ends
  expect(await redeem(closed)).not.toBe(200)
  await expect(sheet).toHaveCount(0)

  const ended = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      response.url().includes("/v1/pairings/"),
  )
  const late = await open()
  await page.clock.fastForward("10:30")
  await expect(sheet.locator('[data-slot="pairing-ended"]')).toBeVisible()
  await expect(shown).toHaveCount(0)
  await ended
  expect(await redeem(late)).not.toBe(200)
})
