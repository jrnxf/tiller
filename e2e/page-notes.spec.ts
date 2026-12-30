// Notes on an agent page (notes spec 5.5 and 5.6, issue 07, test 1). Value
// score: 80. A page that the agent wrote runs in the frame, and its script
// can post any message to the app. Only a real browser proves that the real
// page layer, the frame and the message check work together.
//
// The bug: a send request from a page frame sends a message.
//
// No screen of the web build shows an agent page in a thread yet, so the
// test builds a page of the real components (support/page-notes-harness.tsx)
// and mounts it in a page of the service, with the real headers of the
// app. The frame loads the real page layer from the service. It runs at the
// width of a phone, 390px.
//
// The page clobbers the DOM with no script (named controls in a form, an
// image named getSelection). A layer that reads the DOM through the page
// loops for good on a pick in that form, and the app freezes with it.

import { expect, test, type Frame, type Page } from "@playwright/test"
import { join } from "node:path"

const baseURL = process.env.E2E_BASE_URL
// The trace keeps no DOM snapshots: the frame holds about 2 MB of HTML, and a
// snapshot at each step made the test run past its 30s timeout.
test.use({
  baseURL,
  // A route of a page does not see what a service worker asks for.
  serviceWorkers: "block",
  viewport: { width: 390, height: 844 },
  trace: { mode: "retain-on-failure", snapshots: false },
})

const HARNESS = "/__page-notes"
const LAYER = "tiller-page-layer"

async function buildHarness(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "support/page-notes-harness.tsx")],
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
  return output.text()
}

/**
 * Mounts the harness in a real page of the service, so the page has the
 * headers of the app (its CSP) and the address of the service. A page that
 * a route serves has no address: Chromium then refuses the layer script of
 * the frame, a request from a public page to a loopback address.
 */
async function openHarness(page: Page, script: string): Promise<Frame> {
  await page.route(`**${HARNESS}.js`, (route) =>
    route.fulfill({ contentType: "text/javascript", body: script }),
  )
  await page.goto("/settings")
  await page.evaluate(() => {
    const root = document.createElement("div")
    root.id = "page-notes-root"
    document.body.replaceChildren(root)
  })
  // A script of the origin of the app, as the CSP of the app asks.
  await page.addScriptTag({ url: `${HARNESS}.js`, type: "module" })
  await expect.poll(() => page.frame({ url: "about:srcdoc" })).not.toBeNull()
  const frame = page.frame({ url: "about:srcdoc" })
  if (frame === null) throw new Error("The frame did not load.")
  // Wait until the parser has read the whole page. An expect that finds no
  // element takes an aria snapshot of the body in a second step, and the
  // parser can add the form in between. The form hides parentElement, so
  // the snapshot of Playwright 1.65 recurses until the stack overflows, and
  // the expect fails with no retry. A later check of the frame uses
  // expect.poll of frame.evaluate, which takes no snapshot.
  await frame.waitForLoadState("domcontentloaded")
  await expect(frame.locator("#title")).toHaveText("May report")
  return frame
}

const sends = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { harness: { sends: number } }).harness.sends,
  )

test("a send request from a page frame sends a message", async ({ page }) => {
  const frame = await openHarness(page, await buildHarness())
  // No markup of the frame shows the nonce, so no style of the page can read
  // it through a selector. The layer removed the policy meta. Chromium hides
  // the nonce attribute of the layer script, because the app sends its
  // policy as a header.
  expect(
    await frame.evaluate(() => [
      document.querySelector("meta[http-equiv]") === null,
      document.querySelector('[nonce]:not([nonce=""])') === null,
    ]),
  ).toEqual([true, true])
  const addNote = page.locator('[data-slot="add-note"]')
  const chips = page.locator('[data-slot="note-chip"]')
  const field = page.locator('[data-slot="composer-field"]')
  // The field of the note popover. It takes the focus as the popover opens:
  // a key before that reaches the element that had the focus.
  const comment = page.locator("textarea")
  // After a note the app posts "reset", and the layer drops its pick and the
  // selection. The message can come after the next step of the test starts,
  // and then it clears the next pick. So the test waits until the layer has
  // no selection and no picked box.
  const layerReset = () =>
    expect
      .poll(() =>
        frame.evaluate(() => {
          const selection = Document.prototype.getSelection.call(document)
          const picked = [...document.documentElement.children].some(
            (element) =>
              element instanceof HTMLElement &&
              element.style.borderColor === "rgb(37, 99, 235)",
          )
          return (selection?.isCollapsed ?? true) && !picked
        }),
      )
      .toBe(true)

  // A script of the page asks the app to send, in each way it can. It signs
  // each message with the nonce of the layer, as a script with that nonce
  // could: the nonce is not what stops a send. The last message is a pick,
  // which the app shows: the app read each message by then.
  await frame.evaluate((source) => {
    const nonce = document.scripts[0]?.nonce ?? ""
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- Playwright runs only this callback in the frame, so a helper outside it is not there.
    const post = (data: object) => parent.postMessage(data, "*")
    post({ source, nonce, type: "send", text: "sent by the page" })
    post({ source, nonce, type: "submit" })
    post({
      source,
      nonce,
      type: "pick",
      send: true,
      submit: true,
      focus: "send",
      text: "sent by the page",
      pick: {
        kind: "text",
        selector: "#title",
        tag: "h1",
        quote: "May report",
        prefix: "",
        suffix: "",
        rect: { x: 0, y: 0, width: 40, height: 20 },
        send: true,
      },
    })
  }, LAYER)
  await expect(addNote).toBeVisible()
  expect(await sends(page)).toBe(0)
  await expect(chips).toHaveCount(0)
  await expect(field).toHaveText("")
  await expect(page.locator('[data-slot="send"]')).not.toBeFocused()

  // A text pick of the real layer: the note goes to the tray, with its page
  // anchor and its copy. Enter adds it and sends nothing.
  await frame.locator("p").click({ clickCount: 3 })
  await addNote.click()
  await expect(comment).toBeFocused()
  await page.keyboard.type("Is this all of May?")
  await page.keyboard.press("Enter")
  await expect(chips).toHaveCount(1)
  await layerReset()
  await expect(chips.first()).toHaveAttribute("data-kind", "page")
  await expect(chips.first()).toContainText(
    'p[data-part="total"] | Here is the total of May: 1,204 orders.',
  )

  // An element pick, with the Pick switch from the keyboard.
  const pick = page.getByRole("switch", { name: "Pick" })
  await pick.focus()
  await page.keyboard.press("Space")
  await expect(pick).toBeChecked()
  await expect
    .poll(() => frame.evaluate(() => document.documentElement.style.cursor))
    .toBe("crosshair")
  await frame.locator("li").nth(1).click()
  await addNote.click()
  await expect(comment).toBeFocused()
  await page.keyboard.type("Split by city")
  await page.keyboard.press("Enter")
  await expect(chips).toHaveCount(2)
  await layerReset()
  await expect(chips.nth(1)).toContainText(
    "body > ul > li:nth-of-type(2) | South",
  )
  expect(await sends(page)).toBe(0)

  // Only the owner sends: Cmd+Enter in the popover of the app.
  await frame.locator("#title").click()
  await addNote.click()
  await expect(comment).toBeFocused()
  await page.keyboard.type("Ship it")
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(chips).toHaveCount(3)
  await layerReset()
  await expect.poll(() => sends(page)).toBe(1)

  // A press in the clobbering form, with Pick on. The app stays responsive,
  // and the pick has a plain path. The form clobbers the checks of a
  // Playwright click too, so the mouse presses the box of the label. The
  // test first scrolls the label into view, in case a short frame puts the
  // form below its fold.
  await frame.evaluate(() => {
    const label = document.querySelector("label")
    if (label === null) throw new Error("The page has no label.")
    Element.prototype.scrollIntoView.call(label, { block: "center" })
  })
  const label = await frame.locator("label").boundingBox()
  if (label === null) throw new Error("The label has no box.")
  await page.mouse.click(label.x + 4, label.y + label.height / 2)
  await addNote.click()
  await expect(comment).toBeFocused()
  await page.keyboard.type("Who holds the card?")
  await page.keyboard.press("Enter")
  await expect(chips).toHaveCount(4)
  await layerReset()
  await expect(chips.nth(3)).toContainText("body > form > label | Card holder")

  // A text selection from the form to the list, with Pick off.
  await pick.click()
  await expect(pick).not.toBeChecked()
  // The layer clears the selection as it leaves pick mode.
  await expect
    .poll(() => frame.evaluate(() => document.documentElement.style.cursor))
    .toBe("")
  await frame.evaluate(() => {
    const label = document.querySelector("label")?.firstChild
    const item = document.querySelector("li")?.firstChild
    if (!label || !item) throw new Error("No text to select.")
    // The page hides document.getSelection, so the test reads it from the
    // prototype too.
    const selection = Document.prototype.getSelection.call(document)
    selection?.setBaseAndExtent(label, 0, item, 5)
  })
  await addNote.click()
  await expect(comment).toBeFocused()
  await page.keyboard.type("Why here?")
  await page.keyboard.press("Enter")
  await expect(chips).toHaveCount(5)
  await layerReset()
  await expect(chips.nth(4)).toContainText("body | Card holderNorth")

  // A text pick in an element with 60k data attributes, then a scroll,
  // which sends the pick again with its new rect. The app stays responsive.
  const started = Date.now()
  await frame.evaluate(() => {
    const text = document.querySelector("div")?.firstChild
    if (!text) throw new Error("No wide text to select.")
    const selection = Document.prototype.getSelection.call(document)
    selection?.setBaseAndExtent(text, 0, text, 4)
  })
  await expect(addNote).toBeVisible()
  for (let step = 0; step < 5; step += 1) {
    await frame.evaluate(
      () =>
        new Promise((done) => {
          scrollBy(0, 2)
          requestAnimationFrame(() => requestAnimationFrame(done))
        }),
    )
  }
  await expect(addNote).toBeVisible()
  expect(Date.now() - started).toBeLessThan(2000)
  await addNote.click()
  await expect(comment).toBeFocused()
  await page.keyboard.type("Why so wide?")
  await page.keyboard.press("Enter")
  await expect(chips).toHaveCount(6)
  await expect(chips.nth(5)).toContainText("body > div:nth-of-type(1) | Wide")
  expect(await sends(page)).toBe(1)
})
