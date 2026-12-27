// The hidden Electron check of the update of the app (desktop shell spec
// 5.21, issue 14), on the fake feed. Value score: 70. A restart to update
// must quit the app only: a restart that stopped the runner would cut each
// turn that runs. And the foot row is the one place in the window where the
// owner sees an update.

import { expect, test } from "@playwright/test"

import { fromThreadList, startFakeRunner } from "../test/fake-runner"
import { startHiddenApp } from "./app"

test("the foot shows no update row while no update is ready", async () => {
  const hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_UPDATE_FEED: "fake:downloading" },
  })
  try {
    const { page } = hidden
    await expect(page.locator('[data-slot="settings-row"]')).toBeVisible()
    expect(
      await page.evaluate(() =>
        (
          window as unknown as {
            tillerShell: { getUpdate(): Promise<{ state: string }> }
          }
        ).tillerShell.getUpdate(),
      ),
    ).toEqual({ state: "downloading" })
    await expect(page.locator('[data-slot="update-row"]')).toHaveCount(0)
  } finally {
    await hidden.close()
  }
})

test("a restart to update quits the app and leaves the runner running", async () => {
  const runner = await startFakeRunner()
  const hidden = await startHiddenApp({
    env: {
      TILLER_DESKTOP_RUNNER_SOCKET: runner.path,
      TILLER_DESKTOP_UPDATE_FEED: "fake:ready",
    },
  })
  try {
    const { app, page, logs } = hidden
    const row = page.locator('[data-slot="update-row"]')
    await expect(row).toHaveText("Restart to update")
    // The window reads the runner before the restart.
    await expect
      .poll(() => runner.requests.filter(fromThreadList).length)
      .toBeGreaterThan(0)

    hidden.expectQuit()
    const exited = new Promise((resolve) => app.process().once("exit", resolve))
    // The app quits on the click, and can close the page before the click
    // call returns. The exit and the log line below prove the click.
    await row.click().catch((error: Error) => {
      if (!error.message.includes("has been closed")) throw error
    })
    await exited
    expect(logs.some((line) => line.includes("[update] restart to"))).toBe(true)

    // The list stream of the window closes with the window. Each request
    // that closed came from the window (its client sends the protocol
    // version), so the app stopped nothing else.
    await expect
      .poll(() =>
        runner.closed.some(
          (closed) =>
            closed.path === "/v1/threads/events" && fromThreadList(closed),
        ),
      )
      .toBe(true)
    expect(
      runner.closed.filter(
        (closed) => closed.headers["protocol-version"] === undefined,
      ),
    ).toEqual([])
    // The app only read the runner: each command (a stop too) is a POST,
    // and the runner got none.
    expect(runner.requests.filter((r) => r.method !== "GET")).toEqual([])
  } finally {
    await hidden.close().catch(() => {})
    await runner.stop()
  }
})
