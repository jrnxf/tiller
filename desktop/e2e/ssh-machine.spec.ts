// The hidden Electron check of "Add a machine over SSH" (desktop shell spec
// 5.26, issue 19). Value score: 70. The add crosses the step, the calls and
// the step events of the preload, the main process, ssh with its askpass,
// the scripts on the host and the real `start --json` of the runner. Each
// unit test sees one of them. The bugs: a trust that does not reach
// known_hosts, a key that ssh stores after a Cancel in the dialog, steps
// that never show, a card that does not come back after a restart. The
// connection (no-server issue 22) adds two: the window that gets no answer of
// the added machine after a restart, and an ssh that outlives the app. The
// fake ssh (desktop/test/fake-ssh.ts) runs the scripts on this machine, in a
// temp home. With TILLER_SSH_TEST=1 it is the real ssh and an sshd on the
// loopback:
//
//   TILLER_SSH_TEST=1 xvfb-run -a bun run test:desktop ssh-machine

import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import {
  FAKE_THREAD,
  fakeSummary,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { startFakeSsh, type FakeSsh } from "../test/fake-ssh"
import { startHiddenApp, type HiddenApp } from "./app"

let fake: FakeSsh
let data: string
/** The projects on the added machine. A runner trusts no folder in the temp folder. */
let projects: string
let hidden: HiddenApp | null = null
/** The runner of this Mac. */
let mac: FakeRunner

test.describe.configure({ mode: "serial" })

test.beforeAll(async () => {
  fake = await startFakeSsh()
  mac = await startFakeRunner({ threads: [fakeSummary()] })
  // One data folder for both runs of the app, so the list survives a restart.
  data = mkdtempSync(join(tmpdir(), "tiller-desktop-ssh-"))
  const cache = join(homedir(), ".cache")
  mkdirSync(cache, { recursive: true })
  projects = realpathSync(mkdtempSync(join(cache, "tiller-desktop-ssh-")))
})

test.afterAll(async () => {
  await hidden?.close()
  fake?.stop()
  await mac?.stop()
  if (data !== undefined) rmSync(data, { recursive: true, force: true })
  if (projects !== undefined) {
    rmSync(projects, { recursive: true, force: true })
  }
})

type TrustDialog = {
  message: string
  detail: string
  buttons: string[]
  defaultId: number
  cancelId: number
}

/**
 * Replaces the trust dialog with a recorder that gives `answers` in turn,
 * so no dialog opens on the screen. True when it holds.
 */
async function stubTrustDialog(app: ElectronApplication, answers: number[]) {
  const holds = await app.evaluate(({ dialog }, list) => {
    const asked: unknown[] = []
    const queue = [...list]
    const record = (...args: unknown[]) => {
      asked.push(args.at(-1))
      return Promise.resolve({
        response: queue.shift() ?? 0,
        checkboxChecked: false,
      })
    }
    dialog.showMessageBox = record as typeof dialog.showMessageBox
    Object.assign(globalThis, { trustDialogs: asked })
    return dialog.showMessageBox === record
  }, answers)
  // A recorder that did not take would open a real dialog on the screen.
  if (!holds) throw new Error("Could not replace dialog.showMessageBox.")
}

function trustDialogs(app: ElectronApplication): Promise<TrustDialog[]> {
  return app.evaluate(() =>
    (globalThis as unknown as { trustDialogs: TrustDialog[] }).trustDialogs.map(
      ({ message, detail, buttons, defaultId, cancelId }) => ({
        message,
        detail,
        buttons,
        defaultId,
        cancelId,
      }),
    ),
  )
}

type Shell = { remoteLinks(): Promise<{ runnerId: string | null }[]> }

/** The name that the runner of the added machine gives, over the connection. */
const nameOverLink = (page: Page) =>
  page.evaluate(async () => {
    const shell = (globalThis as unknown as { tillerShell: Shell }).tillerShell
    const [link] = await shell.remoteLinks()
    const answer = await fetch(
      `app://app/remote/${link?.runnerId ?? "none"}/v1/info`,
    )
    const body = (await answer.json()) as { kind?: string; code?: string }
    return body.kind ?? body.code
  })

const start = () =>
  startHiddenApp({
    env: { TILLER_DESKTOP_SSH: fake.ssh, TILLER_DESKTOP_DATA: data },
  })

test("a new host is trusted, gets a runner, and keeps its card after a restart", async () => {
  test.setTimeout(120_000)
  hidden = await start()
  let { page } = hidden
  // The owner cancels the dialog once, then trusts the key.
  await stubTrustDialog(hidden.app, [0, 1])
  await page.goto("app://app/?settings=machines")
  await page.locator('[data-slot="add-ssh-machine"]').click()
  // The add opens as a step in the pane of the settings dialog.
  const step = page.locator('[data-slot="ssh-machine-step"]')
  await step.getByRole("textbox", { name: "Host" }).fill(fake.host)
  await step.getByRole("button", { name: "Connect" }).click()

  // ssh does not know the host: the step shows the fingerprint and waits.
  const trust = step.locator('[data-slot="ssh-trust"]')
  await expect(trust.locator('[data-slot="ssh-fingerprint"]')).toHaveText(
    fake.fingerprint,
  )
  expect(fake.knownHosts()).toEqual([])
  await trust.getByRole("button", { name: "Trust and connect" }).click()
  // Cancel in the dialog: ssh stores nothing.
  const refused = step.locator('[data-slot="ssh-fault"]')
  await expect(refused).toContainText(
    "You did not trust the host key, so ssh did not store it.",
  )
  expect(fake.knownHosts()).toEqual([])
  await refused.getByRole("button", { name: "Try again" }).click()
  await expect(trust.locator('[data-slot="ssh-fingerprint"]')).toHaveText(
    fake.fingerprint,
  )
  await trust.getByRole("button", { name: "Trust and connect" }).click()

  await expect(step.locator('[data-slot="ssh-done"]')).toContainText(
    "build-box is ready",
    { timeout: 60_000 },
  )
  await expect(step.locator('li[data-state="done"]')).toHaveCount(4)
  // Only the step event of the check carries what the host has.
  await expect(step.locator('li[data-step="check"]')).toContainText(
    /(macOS|Linux) \S+ · /,
  )
  expect(fake.knownHosts()).toEqual([fake.host])
  const asked = await trustDialogs(hidden.app)
  expect(asked).toHaveLength(2)
  for (const dialog of asked) {
    expect(dialog).toMatchObject({
      message: `Trust the host key of ${fake.host}?`,
      buttons: ["Cancel", "Trust and connect"],
      defaultId: 0,
      cancelId: 0,
    })
    expect(dialog.detail).toContain(fake.fingerprint)
  }
  expect(fake.runnerPid()).not.toBeNull()
  await step.getByRole("button", { name: "Done" }).click()
  // Done returns to Machines.
  await page.waitForURL("app://app/?settings=machines")

  const card = page.locator(`[data-machine="remote"][data-host="${fake.host}"]`)
  await expect(card.locator('[data-slot="machine-state"]')).toHaveText(
    "Runner up",
  )
  await expect.poll(() => nameOverLink(page)).toBe("runner")
  expect(fake.running()).toHaveLength(1)

  await hidden.close()
  await expect.poll(() => fake.running()).toEqual([])
  hidden = await start()
  ;({ page } = hidden)
  await page.goto("app://app/?settings=machines")
  await expect(
    page
      .locator(`[data-machine="remote"][data-host="${fake.host}"]`)
      .locator('[data-slot="machine-state"]'),
  ).toHaveText("Runner up")
  await expect.poll(() => nameOverLink(page)).toBe("runner")
})

/** What the runner of this Mac was asked to do. */
const macWrites = () =>
  mac.requests.filter(({ method }) => method !== "GET").map(({ path }) => path)

// Value score: 85. The bugs: a message, a key of the terminal or a trusted
// folder for the added machine that this Mac gets; a folder that I trusted in
// Settings and New thread does not offer, one that I removed and New thread
// still picks, a hint that is cut, and a path that I typed and lost when the
// machine went off (no-server issue 23); two machines in
// one list with one name; and an added machine that is off and holds back
// this Mac. The runner of the added
// machine is real, so the shell of its terminal is too.
test("a thread starts on the added machine, and only that machine gets its message and its keys", async () => {
  test.setTimeout(180_000)
  await hidden?.close()
  hidden = await startHiddenApp({
    env: {
      TILLER_DESKTOP_SSH: fake.ssh,
      TILLER_DESKTOP_DATA: data,
      TILLER_DESKTOP_RUNNER_SOCKET: mac.path,
    },
  })
  const { page } = hidden
  const folder = join(projects, "widgets")
  mkdirSync(folder)
  const place = page.locator('[data-slot="new-thread-place"]')
  // The page opens on this Mac, also with another machine to pick.
  await expect(place).toHaveText("This Mac")
  await place.click()
  await page.getByRole("menuitemradio", { name: "build-box" }).click()
  await expect(place).toHaveText("build-box")
  // The whole line shows, or it does not say what to do.
  const hint = page.locator('p[data-slot="new-thread-no-folder"] span')
  await expect(hint).toHaveText(
    "No trusted folder yet. Add one in Settings, Repositories.",
  )
  expect(await hint.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  // The owner trusts a folder there. New thread offers it at once.
  const folders = page.locator('[data-slot="machine-folders"]')
  const openFolders = async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await page.locator('[data-settings-section="repositories"]').click()
  }
  const add = page.getByRole("dialog", { name: "Trust a folder on build-box?" })
  const path = add.getByRole("textbox", { name: "Folder" })
  const trustFolder = async () => {
    await folders.getByRole("button", { name: "Add…" }).click()
    await path.fill(folder)
    await add.getByRole("button", { name: "Trust and add" }).click()
    await expect(folders.locator(`[data-folder="${folder}"]`)).toBeVisible()
  }
  const removeFolder = async () => {
    await folders.getByRole("button", { name: `Remove ${folder}` }).click()
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Remove" })
      .click()
    await expect(folders.locator(`[data-folder="${folder}"]`)).toHaveCount(0)
  }
  const repository = page.getByRole("combobox", {
    name: "Change the repository",
  })
  await openFolders()
  await trustFolder()
  await page.keyboard.press("Escape")
  await expect(repository).toContainText("widgets")
  // A folder that the owner removes leaves the pick too.
  await openFolders()
  await removeFolder()
  await page.keyboard.press("Escape")
  await expect(repository).not.toContainText("widgets")
  await openFolders()
  await trustFolder()
  await page.keyboard.press("Escape")
  await repository.click()
  await page.getByRole("option", { name: "widgets" }).click()
  await page.getByRole("textbox", { name: "Task" }).fill("Count the files")
  await page.keyboard.press("Enter")
  await page.waitForURL(/\/threads\/[^?]+\?machine=/)

  const row = page.getByRole("link", { name: /Count the files/ }).first()
  await expect(row.locator('[data-slot="row-place"]')).toHaveAccessibleName(
    "build-box",
  )
  await expect(
    page
      .getByRole("link", { name: /Fix the login form/ })
      .first()
      .locator('[data-slot="row-place"]'),
  ).toHaveAccessibleName("Mac")
  // At this width the details card has room beside the conversation.
  await page.setViewportSize({ width: 1512, height: 945 })
  const machine = page.locator('[data-slot="card-machine"]')
  await expect(machine).toContainText("build-box")

  await page.getByRole("textbox", { name: "Message" }).fill("Now the folders")
  await page.keyboard.press("Enter")
  await expect(page.getByText("Now the folders").first()).toBeVisible()

  await page.keyboard.press("Control+Backquote")
  const screen = page.locator('[data-slot="terminal-drawer"] .xterm-rows')
  await expect(screen).toContainText("$")
  await page.keyboard.type("echo $((40 + 2))")
  await page.keyboard.press("Enter")
  await expect.poll(() => screen.innerText()).toMatch(/^\s*42\s*$/m)
  // Also after a load: the link names the machine.
  await page.reload()
  await expect(machine).toContainText("build-box")
  await expect(page.getByText("Now the folders").first()).toBeVisible()
  // The folder leaves the list of that machine, and its thread stays.
  await openFolders()
  // A link adds no row, so the group says which folder it trusts.
  symlinkSync(folder, join(projects, "link"))
  await folders.getByRole("button", { name: "Add…" }).click()
  await path.fill(join(projects, "link"))
  await add.getByRole("button", { name: "Trust and add" }).click()
  await expect(folders.getByRole("status")).toHaveText(
    `Already trusted: ${folder}`,
  )
  await removeFolder()
  await page.keyboard.press("Escape")
  await expect(page.getByText("Now the folders").first()).toBeVisible()
  expect(macWrites()).toEqual([])

  // The machine goes away. Its thread keeps the draft, and nothing moves.
  const composer = page.locator('[data-slot="thread-composer"]')
  const message = page.getByRole("textbox", { name: "Message" })
  await message.fill("For later")
  const box = await composer.boundingBox()
  // An open dialog keeps the path, and offers no act that cannot work.
  await openFolders()
  await folders.getByRole("button", { name: "Add…" }).click()
  await path.fill(folder)
  fake.turnOff()
  await expect(folders).toContainText("build-box does not answer.", {
    timeout: 20_000,
  })
  await expect(folders.getByRole("button")).toHaveCount(0)
  await expect(path).toHaveValue(folder)
  await expect(add).toContainText("build-box does not answer.")
  await expect(
    add.getByRole("button", { name: "Trust and add" }),
  ).toBeDisabled()
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")

  await expect(composer.getByText("build-box does not answer.")).toBeVisible({
    timeout: 20_000,
  })
  await expect(
    composer.getByRole("button", { name: "Send", exact: true }),
  ).toHaveAttribute("aria-disabled", "true")
  await message.press("Enter")
  await expect(message).toHaveText("For later")
  expect(await composer.boundingBox()).toEqual(box)

  // This Mac still opens and takes a message.
  await page
    .getByRole("link", { name: /Fix the login form/ })
    .first()
    .click()
  await page.waitForURL(`app://app/threads/${FAKE_THREAD}`)
  await expect(machine).toContainText("This Mac")
  await page.getByRole("textbox", { name: "Message" }).fill("Here")
  await page.keyboard.press("Enter")
  await expect.poll(macWrites).toContain(`/v1/threads/${FAKE_THREAD}/commands`)
})
