// The hidden Electron check of the shell (desktop shell spec, section 5.3,
// and issue 01). It starts the built app in the test mode: the window never
// shows and the app has no Dock icon. Value score: 90. It is the one check
// of the security lock of the window, and each later issue of the shell
// adds to the same app.

import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test"

import { APP_NAME } from "../identity"
import { startHiddenApp, type HiddenApp } from "./app"

let hidden: HiddenApp
let app: ElectronApplication
let page: Page
/** The lines that the main process wrote. */
let logs: string[]

test.describe.configure({ mode: "serial" })

test.beforeAll(async () => {
  hidden = await startHiddenApp({
    // No link may reach the browser of the machine that runs the check.
    beforeWindow: (app) =>
      app.evaluate(({ shell }) => {
        const sent: string[] = []
        Object.assign(globalThis, { sentLinks: sent })
        const stub = async (url: string) => {
          sent.push(url)
        }
        shell.openExternal = stub
        if (shell.openExternal !== stub) {
          throw new Error("The stub of shell.openExternal did not take.")
        }
      }),
  })
  ;({ app, page, logs } = hidden)
})

test.afterAll(async () => {
  await hidden?.close()
})

/** The links that went to the browser stub. */
function sentLinks(): Promise<string[]> {
  return app.evaluate(
    () => (globalThis as unknown as { sentLinks: string[] }).sentLinks,
  )
}

/** The origin of the page. Node's URL gives `null` for the `app` scheme. */
function origin(): Promise<string> {
  return page.evaluate(() => location.origin)
}

/** Waits for a line of the main process log. */
async function logged(text: string): Promise<void> {
  await expect.poll(() => logs.some((line) => line.includes(text))).toBe(true)
}

test("the window loads the app origin, and a reload at a route shows that route", async () => {
  expect(app.windows()).toHaveLength(1)
  expect(await origin()).toBe("app://app")
  // The menu, the Dock and the data folder take the name of the app, not
  // the name of desktop/package.json.
  expect(await app.evaluate(({ app }) => app.getName())).toBe(APP_NAME)
  await page.evaluate(() => {
    location.href = "app://app/settings"
  })
  await page.waitForURL("app://app/?settings=general")
  await page.reload()
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible()
})

test("each screen loads with no refusal of the Content Security Policy", async () => {
  const refusals: string[] = []
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) {
      refusals.push(`${page.url()}: ${message.text()}`)
    }
  })
  for (const route of [
    "/",
    "/agents",
    "/threads/new",
    "/threads/x",
    "/agents/x",
    "/runs",
    "/runs/1",
    "/usage",
    "/known-issues",
    "/tickets",
    "/schedule",
    "/automations",
    "/machines",
    "/repositories",
    "/settings",
    "/repositories/owner/name",
    "/approve/1",
    "/?settings=machines/this-mac",
    "/?settings=repositories",
    "/?settings=usage",
  ]) {
    await page.goto(`app://app${route}`)
    await page.waitForLoadState("load")
  }
  expect(refusals).toEqual([])
})

test("the renderer can reach Node", async () => {
  const reach = await page.evaluate(() => ({
    require: typeof (globalThis as { require?: unknown }).require,
    process: typeof (globalThis as { process?: unknown }).process,
    shell: Object.keys(
      (globalThis as unknown as { agentsShell: object }).agentsShell,
    ).toSorted(),
  }))
  expect(reach).toEqual({
    require: "undefined",
    process: "undefined",
    shell: [
      "addRemoteMachine",
      "chooseFolder",
      "getHub",
      "getOpenAtLogin",
      "getRunnerUpdate",
      "getShowIn",
      "getUpdate",
      "leaveHub",
      "listEditors",
      "notify",
      "onGo",
      "onMenu",
      "onRemoteAddStep",
      "onRunnerUpdate",
      "onUpdate",
      "openExternal",
      "openInEditor",
      "pairHub",
      "readHub",
      "reconnectRemoteMachine",
      "remoteMachines",
      "removeRemoteMachine",
      "removeRunner",
      "restartToUpdate",
      "setAppIcon",
      "setMenuKeys",
      "setNeedsYou",
      "setOpenAtLogin",
      "setShortcut",
      "setShowIn",
      "setTheme",
      "showRunnerLog",
      "showThreadHome",
      "startRunner",
      "stopRunner",
      "trustRemoteHost",
      "updateRunnerNow",
      "version",
    ],
  })
})

/** The status and the type of a fetch of an app path, from the page. */
function status(path: string) {
  return page.evaluate(async (url) => {
    const answer = await fetch(url)
    return { status: answer.status, type: answer.headers.get("Content-Type") }
  }, `app://app${path}`)
}

test("an encoded path reads a file outside the build folder", async () => {
  expect(await status("/missing.js")).toMatchObject({ status: 404 })
  expect(await status("/api/x")).toEqual({
    status: 404,
    type: "application/json",
  })
  expect(await status("/..%2fpackage.json")).toMatchObject({ status: 404 })
  expect(await status("/%2e%2e/%2e%2e/package.json")).toMatchObject({
    status: 404,
  })
})

test("the window navigates away from the app origin", async () => {
  await page.goto("app://app/")
  await page.evaluate(() => {
    location.href = "https://example.com/"
  })
  await expect.poll(async () => (await sentLinks()).length).toBe(1)
  expect(await origin()).toBe("app://app")

  await page.evaluate(() => window.open("https://example.com/new?token=t"))
  await expect.poll(async () => (await sentLinks()).length).toBe(2)
  expect(app.windows()).toHaveLength(1)
  expect(await sentLinks()).toEqual([
    "https://example.com/",
    "https://example.com/new?token=t",
  ])
  // The log names the scheme and the host only: a path or a query can hold
  // a token.
  const sent = logs.filter((line) => line.includes("sent a link"))
  expect(sent).toHaveLength(2)
  for (const line of sent) {
    expect(line).toContain("sent a link to the browser: https://example.com")
    expect(line).not.toContain("/new")
    expect(line).not.toContain("token")
  }
})

test("a link with a file: scheme opens in another app", async () => {
  const opened = await page.evaluate(() =>
    (
      globalThis as unknown as {
        agentsShell: { openExternal(url: string): Promise<boolean> }
      }
    ).agentsShell.openExternal("file:///etc/hosts"),
  )
  expect(opened).toBe(false)
  await logged("refused a link with the scheme file:")

  const click = (url: string) =>
    page.evaluate((href) => {
      const link = document.createElement("a")
      link.href = href
      link.textContent = href
      document.body.append(link)
      link.click()
      link.remove()
    }, url)

  // Chromium refuses a file: link of the page itself, before a navigation
  // starts, so the main process never sees it.
  const local = page.waitForEvent("console", (message) =>
    message
      .text()
      .includes("Not allowed to load local resource: file:///etc/hosts"),
  )
  await click("file:///etc/hosts")
  await local

  // A link of the scheme of another app reaches the navigation lock.
  await click("x-custom://a")
  await logged("refused a link with the scheme x-custom:")
  expect(await origin()).toBe("app://app")
  expect(await sentLinks()).toHaveLength(2)
})

test("a permission other than the clipboard write of the app is refused", async () => {
  // On macOS, Chromium waits on the microphone permission of the system
  // before it asks the handler, and the call never settles. A check must not
  // raise that prompt on a Mac, so the media call runs on Linux (CI) only.
  if (process.platform === "linux") {
    const media = await page.evaluate(() =>
      Promise.race([
        navigator.mediaDevices.getUserMedia({ audio: true }).then(
          () => "allowed",
          (error: Error) => error.name,
        ),
        new Promise((done) => setTimeout(() => done("no answer"), 5000)),
      ]),
    )
    expect(media).not.toBe("allowed")
  }
  const others = await page.evaluate(async () => ({
    read: await navigator.clipboard.readText().then(
      () => "allowed",
      (error: Error) => error.name,
    ),
    notifications: await Notification.requestPermission(),
  }))
  expect(others).toEqual({ read: "NotAllowedError", notifications: "denied" })

  // The write checks change the clipboard of the machine, so they run on
  // Linux (CI) only, as the media call does. A Mac run never touches the
  // clipboard of the owner.
  if (process.platform !== "linux") return
  const clipboardText = () =>
    app.evaluate(({ clipboard }) => clipboard.readText())
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.webContents.focus(),
  )
  const write = await page.evaluate(() =>
    navigator.clipboard.writeText("x").then(
      () => "written",
      (error: Error) => error.name,
    ),
  )
  expect(write).toBe("written")
  expect(await clipboardText()).toBe("x")

  // The same call in a sandboxed srcdoc frame, as agent HTML renders. The
  // policy blocks a script in the frame, so the call runs in the frame
  // through the DevTools protocol.
  await page.evaluate(() => {
    const frame = document.createElement("iframe")
    frame.setAttribute("sandbox", "")
    frame.srcdoc = "<p>agent html</p>"
    document.body.append(frame)
  })
  await expect.poll(() => page.frames().length).toBe(2)
  const frame = page.frames()[1]
  // The frame loads under `frame-src 'none'`.
  await expect.poll(() => frame?.locator("p").textContent()).toBe("agent html")
  const framed = await frame?.evaluate(() =>
    navigator.clipboard.writeText("y").then(
      () => "written",
      (error: Error) => error.name,
    ),
  )
  expect(framed).not.toBe("written")
  expect(await clipboardText()).toBe("x")
})

test("an injected inline script runs in the app", async () => {
  const refused = page.waitForEvent("console", (message) =>
    message.text().includes("Content Security Policy"),
  )
  const ran = await page.evaluate(() => {
    const script = document.createElement("script")
    script.textContent = "window.injectedRan = true"
    document.body.append(script)
    return (window as unknown as { injectedRan?: boolean }).injectedRan === true
  })
  expect(ran).toBe(false)
  await refused
})

test("closing the window quits the app", async () => {
  await page.evaluate(() => {
    const counter = window as unknown as { ticks: number }
    counter.ticks = 0
    setInterval(() => {
      counter.ticks += 1
    }, 50)
  })
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.close(),
  )
  const ticks = () =>
    page.evaluate(() => (window as unknown as { ticks: number }).ticks)
  const first = await ticks()
  await expect.poll(ticks).toBeGreaterThan(first + 5)
  const state = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => ({
      destroyed: window.isDestroyed(),
      visible: window.isVisible(),
    })),
  )
  expect(state).toEqual([{ destroyed: false, visible: false }])
})
