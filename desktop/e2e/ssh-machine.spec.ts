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
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startFakeSsh, type FakeSsh } from "../test/fake-ssh"
import { startHiddenApp, type HiddenApp } from "./app"

let fake: FakeSsh
let data: string
let hidden: HiddenApp | null = null

test.beforeAll(async () => {
  fake = await startFakeSsh()
  // One data folder for both runs of the app, so the list survives a restart.
  data = mkdtempSync(join(tmpdir(), "tiller-desktop-ssh-"))
})

test.afterAll(async () => {
  await hidden?.close()
  fake?.stop()
  if (data !== undefined) rmSync(data, { recursive: true, force: true })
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
