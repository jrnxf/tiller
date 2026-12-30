// The preview of a sentence (automations spec 5.13, issue 12). Value score: 64.
// Enter starts an agent, so it must create only what the owner saw. The hook,
// the draws of React, the wait of the read and the buttons meet only in a real
// browser. The rules of Enter themselves are in web/src/api/sentence-draft.test.ts.
//
// The bugs: an early Enter creates with no preview on the screen. The Change
// control of a line opens another field than its own.
//
// The test builds a page of the real preview over the fake reader
// (support/automation-preview-harness.tsx), as the owner commit test does.

import { expect, test, type Page } from "@playwright/test"
import { join } from "node:path"

import type { AutomationCreate } from "@jrnxf/tiller/chat/protocol"

// A route of a page does not see what a service worker asks for.
test.use({ baseURL: process.env.E2E_BASE_URL, serviceWorkers: "block" })

const HARNESS = "/__automation-preview"

async function openHarness(page: Page) {
  const built = await Bun.build({
    entrypoints: [
      join(import.meta.dir, "support/automation-preview-harness.tsx"),
    ],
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
    root.id = "automation-preview-root"
    document.body.replaceChildren(root)
  })
  await page.addScriptTag({ url: `${HARNESS}.js`, type: "module" })
}

type Harness = { created: AutomationCreate[]; opened: string[] }
const harness = (page: Page) =>
  page.evaluate(() => (window as unknown as { harness: Harness }).harness)

test("Enter creates only the preview that shows, and Change opens its field", async ({
  page,
}) => {
  await openHarness(page)
  const field = page.getByRole("textbox")
  const panel = page.locator('[data-panel="automation-preview"]')
  await field.fill("Every weekday morning check in example/blog with Opus")
  await field.press("Enter")
  // The skeleton shows, and the early Enter creates nothing.
  await expect(panel).toHaveAttribute("aria-busy", "true")
  await expect(
    panel.getByText("Fix failing tests", { exact: true }),
  ).toBeVisible()
  await expect(panel.getByRole("list", { name: "Next times" })).toBeVisible()
  expect((await harness(page)).created).toEqual([])

  await panel.locator('[data-note="place"]').getByRole("button").click()
  expect((await harness(page)).opened).toEqual(["place"])

  // A preview takes an Enter after it showed for a short time.
  await expect(async () => {
    await field.press("Enter")
    expect((await harness(page)).created).toHaveLength(1)
  }).toPass()
  await expect(panel).toBeHidden()
  const [made] = (await harness(page)).created
  expect(made).toMatchObject({ kind: "run", name: "Fix failing tests" })
  expect(made).not.toHaveProperty("place")
})
