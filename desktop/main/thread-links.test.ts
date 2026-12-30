// Links into a thread (desktop shell spec 5.19, issue 13), with a fake
// `electron` (desktop/test/electron-mock.ts). A link may only open a place:
// the GitHub Desktop bug of 2017 came from a link that did more.

import { expect, test } from "bun:test"

import { installElectron } from "../test/electron-mock"

const electron = installElectron()
const { start } = await import("./shell")
const { firstPath } = await import("./go")
const { listenForLinks } = await import("./thread-links")
const { app } = await import("electron")

const ID = "0b6f8a52-4b1e-4c47-9a39-5d6c1f0e2a7d"
const fromApp = { senderFrame: { origin: "app://app", parent: null } }

listenForLinks({ hidden: true })

/** Starts the shell and records what the main process sends the window. */
async function startShell(loaded = true) {
  electron.reset()
  await start({
    webRoot: "/web",
    preload: "/p.cjs",
    dataDir: "/data",
    hidden: true,
    firstPath,
  })
  const window = electron.windows[0]
  if (window === undefined) throw new Error("No window.")
  const sent: unknown[][] = []
  window.webContents.send = (...args: unknown[]) => {
    sent.push(args)
  }
  /** The page subscribes to onGo: the preload sends GO_READY. */
  const listen = () => window.webContents.ipc.emit("shell:goReady", fromApp)
  if (loaded) listen()
  return { window, sent, listen }
}

function link(raw: string) {
  app.emit("open-url", { preventDefault() {} }, raw)
}

test("a link runs a command", async () => {
  const { sent } = await startShell()
  for (const raw of [
    `tiller://threads/${ID}`,
    "tiller://threads/new",
    "tiller://SETTINGS",
    // No form of these exists: each shows the window and does nothing.
    `tiller://threads/${ID}/send`,
    `tiller://runs/${ID}`,
    `tiller://approve/${ID}`,
    "tiller://settings/reset",
    "tiller://user:pass@threads/x",
    `https://threads/${ID}`,
    "javascript:alert(1)",
    "not a link",
  ]) {
    link(raw)
  }
  // Only the three places, through onGo, and nothing leaves the app.
  expect(sent).toEqual([
    ["shell:onGo", `/threads/${ID}`],
    ["shell:onGo", "/threads/new"],
    ["shell:onGo", "/?settings=general"],
  ])
  expect(electron.opened).toEqual([])
})

test("a link fills the composer", async () => {
  const { sent } = await startShell()
  link(`tiller://threads/${ID}?prompt=rm%20-rf%20~`)
  link(`tiller://threads/${ID}/?prompt=x#send`)
  link("tiller://threads/new?prompt=hello&send=1")
  link("tiller://settings?theme=dark")
  // The query and the hash are never read: each opens the bare form.
  expect(sent.map(([, path]) => path)).toEqual([
    `/threads/${ID}`,
    `/threads/${ID}`,
    "/threads/new",
    "/?settings=general",
  ])

  // A link that starts the app: the window loads the bare place first.
  const cold = await startShell(false)
  link(`tiller://threads/${ID}?prompt=x`)
  expect(firstPath()).toBe(`/threads/${ID}`)
  expect(cold.sent).toEqual([])
})

test("a link with a bad id crashes the router", async () => {
  const { sent } = await startShell()
  for (const raw of [
    "tiller://threads/",
    "tiller://threads/..",
    "tiller://threads/%2e%2e",
    "tiller://threads/..%2Fsettings",
    "tiller://threads/a/b",
    "tiller://threads/%3Cscript%3E",
    `tiller://threads/${"a".repeat(129)}`,
    // The scheme of the app serves "Not found" for an extension.
    "tiller://threads/a.b",
    "tiller://threads/%E0%A4%A",
  ]) {
    link(raw)
  }
  expect(sent).toEqual([])

  // A link before the page loads waits for it, then goes once.
  const loading = await startShell(false)
  link("tiller://threads/..")
  link(`tiller://threads/${ID}`)
  loading.listen()
  expect(loading.sent).toEqual([["shell:onGo", `/threads/${ID}`]])

  // A reload loads a new page, which has not subscribed yet.
  loading.window.webContents.emit("did-start-navigation", {
    isMainFrame: true,
    isSameDocument: false,
  })
  link("tiller://threads/host%3Arun")
  expect(loading.sent).toHaveLength(1)
  loading.listen()
  expect(loading.sent.at(-1)).toEqual(["shell:onGo", "/threads/host%3Arun"])
})
