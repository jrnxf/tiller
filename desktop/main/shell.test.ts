// The main process with a fake `electron` (desktop/test/electron-mock.ts).
// It runs on Linux in CI, where no Electron binary is downloaded.

import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { installElectron } from "../test/electron-mock"

const electron = installElectron()
const { start } = await import("./shell")
const { openOutside } = await import("./links")

const dataDir = await mkdtemp(join(tmpdir(), "desktop-shell-"))

beforeEach(() => {
  electron.reset()
})

afterAll(async () => {
  await rm(dataDir, { recursive: true, force: true })
})

async function startShell({ hidden = true } = {}) {
  return start({
    webRoot: dataDir,
    preload: "/app/dist/preload.cjs",
    dataDir,
    hidden,
  })
}

// A wrong option shows a title bar over the sidebar, puts the traffic lights
// off the top row, or paints a white frame before a dark page.
test("the window hides the title bar, puts the traffic lights on the top row, and paints the page color of the dark theme of the copy", async () => {
  await writeFile(
    join(dataDir, "theme.json"),
    JSON.stringify({ theme: "dark", dark: "smoke" }),
  )
  await startShell()
  const [window] = electron.windows
  expect(electron.windows).toHaveLength(1)
  expect(window?.options).toMatchObject({
    width: 1512,
    height: 945,
    show: false,
    titleBarStyle: "hidden",
    trafficLightPosition: { x: 16, y: 20 },
    backgroundColor: "#202020",
    webPreferences: {
      preload: "/app/dist/preload.cjs",
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
    },
  })
  expect(electron.nativeTheme.themeSource).toBe("dark")
  expect(window?.loaded).toEqual(["app://app/"])
})

// The owner maximizes the window and quits, and the next start opens at the
// small size from before the maximize, each time.
test("a window that was maximized at the quit opens maximized", async () => {
  await startShell({ hidden: false })
  const [first] = electron.windows
  first?.emit("ready-to-show")
  expect(first?.isMaximized()).toBe(false)
  first?.maximize()
  first?.emit("close", { preventDefault: () => undefined })

  electron.reset()
  await startShell({ hidden: false })
  const [second] = electron.windows
  second?.emit("ready-to-show")
  expect(second?.isMaximized()).toBe(true)
})

// A sandboxed frame (the agent HTML part) has the origin `null`. If the
// check lets it through, agent HTML can call the shell.
test("an IPC call from a null origin or a subframe is refused, and chooseFolder gives null on cancel", async () => {
  await startShell()
  const handler = electron.handlers.get("shell:chooseFolder")
  expect(handler).toBeDefined()
  const call = (senderFrame: unknown) => handler?.({ senderFrame })
  expect(() => call({ origin: "null", parent: null })).toThrow("Refused")
  expect(() => call({ origin: "app://app", parent: {} })).toThrow("Refused")
  expect(() => call(null)).toThrow("Refused")

  electron.dialogAnswer = { canceled: true, filePaths: [] }
  expect(await call({ origin: "app://app", parent: null })).toBeNull()
})

// A link of another scheme can mount a share (smb:), read a file (file:) or
// start another app (x-custom:).
test("only an https:, a mailto: or a localhost link goes to the browser", async () => {
  const sent = [
    "https://example.com/a",
    "mailto:someone@example.com",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
  ]
  const refused = [
    "file:///etc/hosts",
    "smb://192.0.2.1/share",
    "x-custom://a",
    "http://example.com/a",
    "http://localhost.example.com",
    "http://localhost@example.com",
    "javascript:alert(1)",
    "not a link",
    42,
  ]
  for (const url of sent) expect(await openOutside(url)).toBe(true)
  for (const url of refused) expect(await openOutside(url)).toBe(false)
  expect(electron.opened).toEqual(sent)
})
