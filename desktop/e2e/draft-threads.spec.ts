// The hidden Electron check of the draft threads (draft threads spec 8, issue
// 04). Value score: 82. The words, the files and the picks of a new thread
// that the owner left cross the store of the device, the page, the rows and
// the upload, and only the window has all four. The bugs: a reload that loses
// a file or a pick of a draft, two drafts that mix, an undo that gives nothing
// back, and a send whose files are not the files of the owner.
//
// The runner is a real one with a scripted agent, so the check reads the
// message and the bytes that the runner holds.

import { attachmentRefSchema, fileLink } from "@jrnxf/tiller/chat/protocol"
import { expect, test, type Page } from "@playwright/test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// oxlint-disable-next-line tiller/desktop-wall -- the check reads the bytes that a real runner holds, and the fake runner keeps none
import {
  startDoorRunner,
  textStep,
  type DoorRunner,
} from "../../e2e/support/door"
import { startHiddenApp, type HiddenApp } from "./app"

const FIRST = "Draw the tide lines on the harbor map"
const SECOND = "List the ferries that leave after noon"

const IMAGE = {
  name: "harbor.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
}
/** Each byte once: a file that went through a text decoder changes. */
const FILE = {
  name: "tides.dat",
  mimeType: "application/octet-stream",
  buffer: Buffer.from(Array.from({ length: 256 }, (_, byte) => byte)),
}

let runner: DoorRunner
let hidden: HiddenApp
let page: Page
/** A runner trusts no folder in the temp folder. */
let projects: string
/** The folder of the first draft. The page opens on the other one. */
let folder: string

test.beforeAll(async () => {
  runner = await startDoorRunner({
    start: textStep(1, "The tide lines are on the map."),
    resume: [],
  })
  const cache = join(homedir(), ".cache")
  mkdirSync(cache, { recursive: true })
  projects = realpathSync(mkdtempSync(join(cache, "tiller-desktop-drafts-")))
  folder = join(projects, "harbor-map")
  for (const one of [join(projects, "ferry-times"), folder]) {
    mkdirSync(one)
    await runner.request("POST", "/v1/repositories", {
      folder: one,
      trust: true,
    })
  }
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.socket },
  })
  ;({ page } = hidden)
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
  if (projects !== undefined) {
    rmSync(projects, { recursive: true, force: true })
  }
})

const field = () => page.getByRole("textbox", { name: "Task" })
const send = () => page.getByRole("button", { name: "Send", exact: true })
const pick = (name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name}: `) })
const folderChip = () => page.locator('[data-slot="new-thread-repository"]')
const drafts = () => page.locator('[data-slot="unsent-row"]')
const threads = () => page.locator('[data-slot="thin-row"]')

/** The drafts in the list are these, from the top. */
const showsDrafts = (...titles: string[]) =>
  expect(drafts()).toContainText(titles)

/** A new thread, as the menu and its key open one. */
async function newThread() {
  await hidden.app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("new-thread")?.click()
  })
  await expect(field()).toHaveText("")
}

/** Picks a model, then an effort: the menu stays open between them. */
async function pickModel(model: string, effort: string) {
  await pick("Model").click()
  await page.getByRole("menuitemradio", { name: model }).click()
  await page.getByRole("menuitemradio", { name: effort, exact: true }).click()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)
}

/** Discards a draft with the X of its row. */
async function discard(title: string) {
  const row = drafts().filter({ hasText: title })
  await row.hover()
  await row.getByRole("button", { name: "Discard draft" }).click()
}

/** The whole first draft shows, each file with its bytes. */
async function showsFirst() {
  // Each file has its name in the text. Only the image has a tile.
  await expect(field()).toHaveText(`${FIRST} ${IMAGE.name} ${FILE.name}`)
  await expect(folderChip()).toContainText("harbor-map")
  await expect(pick("Mode")).toHaveText("Plan")
  await expect(pick("Model")).toHaveText("Haiku 5.5 · Low")
  const composer = page.locator('[data-slot="new-thread-composer"]')
  await expect(
    composer.getByRole("button", { name: `Remove ${IMAGE.name}` }),
  ).toBeVisible()
  // The thumbnail draws only from the bytes of the image.
  await expect
    .poll(() =>
      composer
        .locator("img")
        .evaluateAll((all) =>
          all.map((one) => (one as HTMLImageElement).naturalWidth),
        ),
    )
    .toEqual([1])
  // Send is on only when the runner took both files again.
  await expect(send()).toBeEnabled()
}

/** The bytes of a file that the runner holds. */
async function heldBytes(id: string): Promise<Buffer> {
  const answer = await fetch(`http://runner/v1/attachments/${id}`, {
    unix: runner.socket,
    headers: { "protocol-version": "2" },
  })
  expect(answer.status).toBe(200)
  return Buffer.from(await answer.arrayBuffer())
}

test("a draft thread comes back whole after a reload, and its files go with the message", async () => {
  // A long flow: a hidden window on a CI runner takes about 2s for each click.
  test.setTimeout(120_000)
  // No pick of the first draft is the one that the page opens with.
  await expect(folderChip()).toContainText("ferry-times")
  await field().fill(FIRST)
  await page.locator('input[type="file"]').setInputFiles([IMAGE, FILE])
  await folderChip().click()
  await page.getByRole("option", { name: "harbor-map" }).click()
  await pick("Mode").click()
  await page.getByRole("menuitemradio", { name: "Plan" }).click()
  await pickModel("Haiku 5.5", "low")

  // The last pick of the owner is now another model than the one of the first
  // draft, so the first draft has to hold its own.
  await newThread()
  await showsDrafts(FIRST)
  await field().fill(SECOND)
  await pickModel("Sonnet 5.5", "high")
  await newThread()
  await showsDrafts(SECOND, FIRST)

  await page.reload()
  await showsDrafts(SECOND, FIRST)
  await drafts().filter({ hasText: FIRST }).click()
  await showsFirst()

  await discard(SECOND)
  await showsDrafts(FIRST)
  await page.getByRole("button", { name: "Undo" }).click()
  await showsDrafts(SECOND, FIRST)
  await discard(SECOND)
  await showsDrafts(FIRST)

  await send().click()
  await page.waitForURL("app://app/threads/**")
  await expect(threads()).toHaveCount(1)
  await expect(threads()).toContainText(FIRST)
  await expect(drafts()).toHaveCount(0)
  // Not for this page only: neither draft comes back.
  await page.reload()
  await expect(threads()).toHaveCount(1)
  await expect(drafts()).toHaveCount(0)

  const thread = new URL(page.url()).pathname.split("/").at(-1) ?? ""
  const log = await runner.log(thread)
  expect(log.find(({ type }) => type === "thread.start")).toMatchObject({
    place: { folder },
    model: "claude-haiku-5-5",
    effort: "low",
    permissionMode: "plan",
  })
  const message = log.find((event) => event.type === "user.message")
  if (message?.type !== "user.message") throw new Error("No message.")
  const files = attachmentRefSchema.array().parse(message.attachments)
  // The names in the text lead to the files that the runner holds.
  const links = files.map(({ id, name }) => fileLink({ file: id, name }))
  expect(message.text).toBe([FIRST, ...links].join(" "))
  expect(files.map(({ name, kind }) => ({ name, kind }))).toEqual([
    { name: IMAGE.name, kind: "image" },
    { name: FILE.name, kind: "file" },
  ])
  for (const [index, { buffer }] of [IMAGE, FILE].entries()) {
    expect(await heldBytes(files[index]?.id ?? "")).toEqual(buffer)
  }
})
