import { expect, test, type Browser, type Page } from "@playwright/test"

import { sharedState } from "./support/session"

// The pairing sheet of a signed-in browser (sign-in spec, issue 08). The
// sign-in of a new device is in pair.spec.ts.
const baseURL = process.env.E2E_BASE_URL ?? ""
test.use({ baseURL })

/** Each request of the page: its method, its URL and its body. */
function requestLog(page: Page) {
  const log: { method: string; url: string; body: string }[] = []
  page.on("request", (request) => {
    log.push({
      method: request.method(),
      url: request.url(),
      body: request.postData() ?? "",
    })
  })
  return log
}

// Issue 08, test 1. Score 64: the one place where two devices meet. The
// redeem itself is proved in pair.spec.ts, but no other test proves the poll of the
// sheet against a real redeem, the code after `#` in Copy link, and the end
// of a code on a close.
/** A new device that opens the link of an ended code gets the sign-in error. */
async function expectCodeRefused(browser: Browser, code: string) {
  const late = await browser.newContext({ baseURL })
  const latePage = await late.newPage()
  await latePage.goto(`/pair#${code}`)
  await expect(latePage.locator('[data-slot="sign-in-error"]')).toHaveText(
    "This code does not work. It may be used or ended. Ask for a new one.",
  )
  await late.close()
}

test("the pairing sheet shows Paired after a redeem on another device, and a close or the end time ends its code", async ({
  browser,
}) => {
  const origin = new URL(baseURL).origin
  const owner = await browser.newContext({
    baseURL,
    storageState: sharedState(),
  })
  await owner.grantPermissions(["clipboard-read", "clipboard-write"])
  const page = await owner.newPage()
  const log = requestLog(page)
  // A fake clock of the page only: the hub keeps the real time.
  await page.clock.install()
  await page.goto("/?settings=devices")
  const pairButton = page
    .locator('[data-slot="pair-device"]')
    .getByRole("button", { name: "Pair a device" })
  const sheet = page.locator('[data-slot="pairing-sheet"]')
  const shownCode = sheet.locator('[data-slot="pairing-code"]')

  await pairButton.click()
  const code = (await shownCode.innerText()).replaceAll("-", "")
  await sheet.getByRole("button", { name: "Copy link" }).click()
  const link = await page.evaluate(() => navigator.clipboard.readText())
  // The code goes in the fragment, which the browser does not send. The
  // public origin of the fake service is a name that no request uses.
  expect(link).toBe(`https://fake-service.invalid/pair#${code}`)

  // Another device opens the link. The sheet reads the pairing each second.
  const phone = await browser.newContext({ baseURL })
  const other = await phone.newPage()
  await other.goto(`/pair#${code}`)
  await expect(other).toHaveURL(`${origin}/`)
  await expect(
    sheet
      .locator('[data-slot="pairing-paired"]')
      .getByText(/^Paired: .+ · Browser$/),
  ).toBeVisible({ timeout: 2_000 })
  await expect(shownCode).toHaveCount(0)
  await phone.close()
  await page.keyboard.press("Escape")
  await expect(sheet).toHaveCount(0)

  // A new sheet, closed while its code is open, ends that code.
  await pairButton.click()
  const second = (await shownCode.innerText()).replaceAll("-", "")
  expect(second).not.toBe(code)
  await page.keyboard.press("Escape")
  const ends = () =>
    log.filter(
      (request) =>
        request.method === "DELETE" &&
        new URL(request.url).pathname.startsWith("/v1/pairings/"),
    )
  await expect.poll(ends).toHaveLength(1)
  await expectCodeRefused(browser, second)

  // The clock of the browser runs ahead of the clock of the hub: the sheet
  // shows the code as ended, so the hub must end it too.
  await expect(sheet).toHaveCount(0)
  await pairButton.click()
  const third = (await shownCode.innerText()).replaceAll("-", "")
  await page.clock.fastForward("10:30")
  await expect(sheet.locator('[data-slot="pairing-ended"]')).toBeVisible()
  await expect(shownCode).toHaveCount(0)
  await expect.poll(ends).toHaveLength(2)
  await expectCodeRefused(browser, third)
  await owner.close()
})
