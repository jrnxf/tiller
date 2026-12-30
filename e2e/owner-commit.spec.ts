// The owner's commit (owner git spec 5.2, issue 05). Value score: 62. The
// owner unticks a file that must stay out of the commit, such as a local
// secrets file. The checkbox, the state of the ticked set and the command
// meet only in the dialog, so only a real browser proves the wiring from a
// click to the paths of `git.commit`.
//
// The bugs: an unticked file goes into the owner's commit. A file in a
// folder that git cannot search is ticked, so git refuses the whole commit.
//
// The test builds a page of the real dialog (support/owner-commit-harness.tsx)
// and mounts it in a page of the service, as the diff notes test does.

import { expect, test, type Page } from "@playwright/test"
import { join } from "node:path"

import type { Command } from "@jrnxf/tiller/chat/protocol"

// A route of a page does not see what a service worker asks for.
test.use({ baseURL: process.env.E2E_BASE_URL, serviceWorkers: "block" })

const HARNESS = "/__owner-commit"

async function openHarness(page: Page) {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "support/owner-commit-harness.tsx")],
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
    root.id = "owner-commit-root"
    document.body.replaceChildren(root)
  })
  await page.addScriptTag({ url: `${HARNESS}.js`, type: "module" })
}

const sent = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { harness: { sent: Command[] } }).harness.sent,
  )

test("an unticked file stays out of the owner's commit", async ({ page }) => {
  await openHarness(page)
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("heading")).toHaveText("Commit 3 files")
  // The file in a closed folder is out of the list, and the note counts it.
  await expect(
    dialog.getByText("1 more file is not in this list:", { exact: false }),
  ).toHaveText("1 more file is not in this list: its folder is not readable.")
  // The draft fills the box: the owner keeps its text.
  await expect(
    dialog.getByRole("textbox", { name: "Commit message" }),
  ).toHaveValue("Format the split times in the rider's zone")

  await dialog.getByRole("checkbox", { name: ".env.local" }).click()
  await expect(dialog.getByRole("heading")).toHaveText("Commit 2 of 3 files")
  await dialog.getByRole("button", { name: "Commit", exact: true }).click()
  await expect(dialog).toBeHidden()

  const commit = (await sent(page)).find((c) => c.type === "git.commit")
  expect(commit).toMatchObject({
    type: "git.commit",
    paths: ["src/splits/format.ts", "src/splits/list.tsx"],
    message: "Format the split times in the rider's zone",
    head: "a".repeat(40),
  })
})
