// Diff notes on a phone (notes spec 5.4, issue 09). Value score: 70. On a
// phone a diff line took a note only through its number, a target 19.5px
// tall. A tap on a row now picks it and opens a short sheet with 48px
// buttons: a non-modal drawer inside the modal diff dialog. Only a real
// touch browser proves that the sheet takes taps and the focus while the
// rows above it still take a tap, and that the dialog stays open.
//
// The bug: a tap on a diff row of a phone picks nothing.
//
// The runner of the global setup has no thread with a diff step, so the test builds a page
// of the real components (support/diff-notes-harness.tsx) and mounts it in a
// page of the service, at the size of a phone.

import { expect, test, type Locator, type Page } from "@playwright/test"
import { join } from "node:path"

test.use({
  baseURL: process.env.E2E_BASE_URL,
  // A route of a page does not see what a service worker asks for.
  serviceWorkers: "block",
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
})

const HARNESS = "/__diff-notes"

async function openHarness(page: Page) {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "support/diff-notes-harness.tsx")],
    target: "browser",
    conditions: ["tiller-source"],
    define: {
      "import.meta.env.DEV": "false",
      "process.env.NODE_ENV": '"production"',
    },
  })
  const [output] = built.outputs
  if (!built.success || output === undefined) {
    throw new Error(`The harness build failed: ${built.logs.join("\n")}`)
  }
  const script = await output.text()
  await page.route(`**${HARNESS}.js`, (route) =>
    route.fulfill({ contentType: "text/javascript", body: script }),
  )
  await page.goto("/settings")
  await page.evaluate(() => {
    const root = document.createElement("div")
    root.id = "diff-notes-root"
    document.body.replaceChildren(root)
  })
  await page.addScriptTag({ url: `${HARNESS}.js`, type: "module" })
}

type Harness = { closes: number; notes: string[] }
const harness = (page: Page) =>
  page.evaluate(() => (window as unknown as { harness: Harness }).harness)

/** The space between the bottom of a row and the top of the sheet. */
async function gapAbove(row: Locator, sheet: Locator): Promise<number> {
  const [one, two] = [await row.boundingBox(), await sheet.boundingBox()]
  if (one === null || two === null) return -1
  return two.y - (one.y + one.height)
}

test("a tap on a diff row of a phone picks it and takes a note", async ({
  page,
}) => {
  await openHarness(page)
  const row = (line: number) =>
    page.locator('[data-slot="code-block-line"]', {
      hasText: `route${line} = handler`,
    })
  const sheet = page.locator('[data-slot="diff-sheet"]')
  const title = sheet.locator('[data-slot="drawer-title"]')

  // Row 28 is low on the screen: the sheet would cover it, so the rows
  // scroll it up above the sheet.
  await row(28).getByText("handler(28)").tap()
  await expect(title).toHaveText("Line 28")
  // The sheet slides in: check the rows only where it stops.
  await sheet.evaluate((element) =>
    Promise.all(
      element.getAnimations({ subtree: true }).map((motion) => motion.finished),
    ).then(() => undefined),
  )
  await expect
    .poll(() =>
      sheet.evaluate((element: HTMLElement) =>
        Math.round(
          window.innerHeight -
            element.offsetHeight -
            element.getBoundingClientRect().top,
        ),
      ),
    )
    .toBe(0)
  expect(await gapAbove(row(28), sheet)).toBeGreaterThan(0)
  for (const name of [
    "Drop the pick",
    "Line above",
    "Line below",
    "Add next line",
    "Add a note",
  ]) {
    const box = await sheet.getByRole("button", { name }).boundingBox()
    expect(box?.height ?? 0, name).toBeGreaterThanOrEqual(44)
    expect(box?.width ?? 0, name).toBeGreaterThanOrEqual(44)
  }
  await sheet.getByRole("button", { name: "Add next line" }).tap()
  await expect(title).toHaveText("Lines 28-29")
  await sheet.getByRole("button", { name: "Line above" }).tap()
  await expect(title).toHaveText("Lines 27-28")

  // A row above the sheet still takes a tap, and the dialog stays open.
  await row(10).getByText("handler(10)").tap()
  await expect(title).toHaveText("Line 10")
  await sheet.getByRole("button", { name: "Add next line" }).tap()
  await expect(title).toHaveText("Lines 10-11")

  // The keyboard opens only after "Add a note": the field takes the focus.
  await sheet.getByRole("button", { name: "Add a note" }).tap()
  const field = sheet.getByRole("textbox", { name: "Comment" })
  await expect(field).toBeFocused()
  await page.keyboard.type("Name the handlers")
  // Escape in the field steps back to the buttons and keeps the text.
  await page.keyboard.press("Escape")
  await expect(title).toHaveText("Lines 10-11")
  await sheet.getByRole("button", { name: "Add a note" }).tap()
  await expect(field).toHaveValue("Name the handlers")
  await sheet.getByRole("button", { name: "Add note" }).tap()
  await expect(sheet).toBeHidden()
  expect(await harness(page)).toEqual({
    closes: 0,
    notes: ["src/server/routes.ts:10-11 Name the handlers"],
  })
})

// Value score: 65. The room below the last rows is code that measures the
// page, so only a real browser runs it. A close and then a new pick once took
// the room away at the next scroll, and the last rows stayed under the sheet.
test("the last rows rise above the sheet after a close and a new pick", async ({
  page,
}) => {
  await openHarness(page)
  const row = (line: number) =>
    page.locator('[data-slot="code-block-line"]', {
      hasText: `route${line} = handler`,
    })
  const sheet = page.locator('[data-slot="diff-sheet"]')
  const title = sheet.locator('[data-slot="drawer-title"]')
  const rows = page.locator('[data-slot="harness-dialog"] pre')
  // A scroll sends its event before the next frame.
  const frame = () =>
    page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    )

  await row(58).getByText("handler(58)").tap()
  await expect(title).toHaveText("Line 58")
  await rows.evaluate((element) => {
    element.scrollTop = element.scrollHeight
  })
  await frame()
  await sheet.getByRole("button", { name: "Drop the pick" }).tap()
  await expect(sheet).toBeHidden()
  await row(57).getByText("handler(57)").tap()
  await expect(title).toHaveText("Line 57")
  // The sheet slides in: check the rows only where it stops.
  await sheet.evaluate((element) =>
    Promise.all(
      element.getAnimations({ subtree: true }).map((motion) => motion.finished),
    ).then(() => undefined),
  )
  await expect
    .poll(() =>
      sheet.evaluate((element: HTMLElement) =>
        Math.round(
          window.innerHeight -
            element.offsetHeight -
            element.getBoundingClientRect().top,
        ),
      ),
    )
    .toBe(0)
  await rows.evaluate((element) => {
    element.scrollTop -= 300
  })
  await frame()
  await rows.evaluate((element) => {
    element.scrollTop = element.scrollHeight
  })
  await frame()
  expect(await gapAbove(row(60), sheet)).toBeGreaterThan(0)
})
