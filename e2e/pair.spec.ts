import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test"

import { SESSION_COOKIE } from "../shared/access/session"
import { startDoorRunner, type DoorRunner } from "./support/door"

// The sign-in of a new device (sign-in spec 5.5 and 5.6). Each test starts
// with a browser that holds no cookie, and pairs with a real runner.
test.describe.configure({ mode: "default" })

let runner: DoorRunner

test.beforeAll(async () => {
  runner = await startDoorRunner({ start: [], resume: [] })
})

test.afterAll(async () => {
  await runner?.stop()
})

/** Makes a pairing on the machine, and gives its link and its code. */
async function pair(): Promise<{ link: string; code: string }> {
  const link = await runner.pair()
  const code = /\/pair#([0-9A-Z]{12})$/.exec(link)?.[1]
  if (code === undefined) throw new Error(`The link has no code: ${link}`)
  return { link, code }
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
 * The app works: the home screen read its data with the cookie. `home` is a
 * part of that screen, which differs on a phone.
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
  expect(session).toMatchObject({
    httpOnly: true,
    secure: true,
    path: "/",
    sameSite: "Strict",
  })
  // HttpOnly: no script of the page reads it.
  expect(await page.evaluate(() => document.cookie)).not.toContain(
    SESSION_COOKIE,
  )
}

// Value 85: the first step of the owner on each device, and only a real
// browser proves the cookie and the fragment together.
//
// The bugs: a pairing link works a second time, on the browser of another
// person. The code stays in the address bar or in the history, or goes to
// the server in a URL. A script of the page can read the credential.
test("a pairing link signs in the browser and works a second time", async ({
  browser,
}) => {
  const { link, code } = await pair()
  const context = await browser.newContext()
  const page = await context.newPage()
  const log = requestLog(page)
  await page.goto(link)
  await expect(page).toHaveURL(`${runner.url}/`)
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
  // address bar.
  const other = await browser.newContext()
  const second = await other.newPage()
  await second.goto(link)
  await expect(second.locator('[data-slot="sign-in-error"]')).toHaveText(
    "This code does not work. It may be used or ended. Ask for a new one.",
  )
  expect(second.url()).toBe(`${runner.url}/pair`)
  expect(await other.cookies()).toEqual([])
  await other.close()
})

// Value 70: the one way in on the phone, which no unit test proves. It runs
// in Chromium, as an installed web app on an iPhone: WebKit is not in CI.
//
// The bug: the installed web app has a cookie store of its own, and the code
// that the owner types there does not sign it in.
test("a typed code does not sign in the installed web app", async ({
  browser,
}) => {
  const { code } = await pair()
  const context = await browser.newContext({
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

  // A page with no cookie shows the sign-in page, with no fragment.
  await page.goto(runner.url)
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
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
  expect(page.url()).toBe(`${runner.url}/`)
  expect(log.filter((request) => inUrl(request.url, code))).toEqual([])
  await context.close()

  // The name of the device, as the machine lists it.
  expect(JSON.stringify(await runner.request("GET", "/v1/devices"))).toContain(
    "Home Screen app on iPhone",
  )
})
