import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test"
import { execFileSync } from "node:child_process"

import { SESSION_COOKIE } from "../platform/http/guards"
import { sharedState } from "./support/session"

// The sign-in of a browser (sign-in spec 5.5 and 5.6, issue 05). Each test
// starts with a browser that holds no cookie, and makes its pairing with the
// real `tiller pair` command of the host, on the database of the service.
const baseURL = process.env.E2E_BASE_URL ?? ""
test.use({ baseURL })

/** Runs a command of the host against the service. */
function tiller(...args: string[]): string {
  return execFileSync("bun", ["platform/cli.ts", ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      DATABASE_URL: process.env.E2E_DATABASE_URL,
      PUBLIC_ORIGIN: new URL(baseURL).origin,
    },
  })
}

/** Makes a device pairing, and returns the link and the code it printed. */
function pair(): { link: string; code: string } {
  const output = tiller("pair")
  const link = /(http\S+\/pair#([0-9A-Z]{12}))/.exec(output)
  if (link?.[1] === undefined || link[2] === undefined) {
    throw new Error(`tiller pair printed no link:\n${output}`)
  }
  return { link: link[1], code: link[2] }
}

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

/** The code in each form a URL could hold it. */
function inUrl(url: string, code: string): boolean {
  const plain = decodeURIComponent(url).toUpperCase().replaceAll("-", "")
  return plain.includes(code)
}

/**
 * The console works: the home screen read its data with the cookie. `home`
 * is a part of that screen, which differs on a phone.
 */
async function expectSignedIn(
  page: Page,
  context: BrowserContext,
  home: Locator,
) {
  await expect(home).toBeVisible()
  await expect(page.locator('[data-screen="sign-in"]')).toHaveCount(0)
  const session = (await context.cookies()).find(
    (cookie) => cookie.name === SESSION_COOKIE,
  )
  expect(session).toMatchObject({ httpOnly: true, secure: true, path: "/" })
  expect(session?.sameSite).toBe("Strict")
  // HttpOnly: no script of the page reads it.
  expect(await page.evaluate(() => document.cookie)).not.toContain(
    SESSION_COOKIE,
  )
}

// Issue 05, test 1, and "done when" item 2. Score 85: the first step of the
// owner on each device after the deploy, and only a real browser proves the
// cookie and the fragment together.
test("a pairing link signs in the browser and works a second time", async ({
  browser,
}) => {
  const { link, code } = pair()
  const context = await browser.newContext({ baseURL })
  const page = await context.newPage()
  const log = requestLog(page)
  await page.goto(link)
  await expect(page).toHaveURL(`${new URL(baseURL).origin}/`)
  await expectSignedIn(
    page,
    context,
    page.locator('[data-screen="new-thread"]').first(),
  )

  // The code went in the body of one POST, and in no URL.
  const redeems = log.filter((request) => request.body.includes(code))
  expect(
    redeems.map(({ method, url }) => [method, new URL(url).pathname]),
  ).toEqual([["POST", "/v1/pair/redeem"]])
  expect(log.filter((request) => inUrl(request.url, code))).toEqual([])
  // The history holds no entry with the code.
  await page.goBack()
  expect(page.url()).not.toContain(code)
  await context.close()

  // The same link on another browser fails, and leaves no code in the
  // address bar (issue 05, test 5).
  const other = await browser.newContext({ baseURL })
  const second = await other.newPage()
  await second.goto(link)
  await expect(second.locator('[data-slot="sign-in-error"]')).toHaveText(
    "This code does not work. It may be used or ended. Ask for a new one.",
  )
  expect(second.url()).toBe(`${new URL(baseURL).origin}/pair`)
  expect(await other.cookies()).toEqual([])
  await other.close()
})

// Issue 05, test 2, and "done when" item 3. Score 70: the one way in on the
// phone, which no unit test proves. The issue names WebKit. WebKit is not in
// CI, so this runs in Chromium, as an installed web app on an iPhone.
test("a typed code does not sign in the installed web app", async ({
  browser,
}) => {
  const { code } = pair()
  const context = await browser.newContext({
    baseURL,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  // Safari marks the installed web app with navigator.standalone.
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", { value: true })
  })
  const page = await context.newPage()
  const log = requestLog(page)

  // A page of the hub with no cookie shows the sign-in page, with no
  // fragment.
  await page.goto("/")
  await expect(
    page.getByRole("heading", { name: "Sign in to fake-service.invalid" }),
  ).toBeVisible()
  // The code as the owner types it: lowercase, in groups.
  const typed = code.toLowerCase().replaceAll(/(.{4})(?=.)/g, "$1-")
  await page.getByLabel("Pairing code").fill(typed)
  await page.getByRole("button", { name: "Sign in" }).click()
  // The home screen of a phone is the thread list.
  await expectSignedIn(
    page,
    context,
    page.getByRole("heading", { name: "Threads", level: 1 }),
  )
  expect(page.url()).toBe(`${new URL(baseURL).origin}/`)
  expect(log.filter((request) => inUrl(request.url, code))).toEqual([])
  await context.close()

  // The name of the device, as the access list of the host shows it.
  expect(tiller("devices", "list")).toContain("Home Screen app on iPhone")
})

// Issue 08, test 1. Score 64: the one place where two devices meet. The
// redeem itself is proved above, but no other test proves the poll of the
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
