// Links into the app (desktop shell spec 5.19, issue 13). A link such as
// `<scheme>://threads/<thread id>` opens the window on that thread. The
// scheme is LINK_SCHEME of desktop/identity.ts, in the `Info.plist` of the
// package (desktop/scripts/package.ts), so macOS hands a link to the app
// only in a package. A dev build gets a link only while it runs.
//
// A link only opens a place. Three forms open one, and the query and the
// hash of a link are never read, so a link cannot fill the composer or send
// a command: a link that did more gave GitHub Desktop a remote code
// execution bug in 2017. Any other link shows the window and does nothing.

import { app } from "electron"

import { LINK_SCHEME } from "../identity"
import { threadId, threadPath } from "./alerts"
import { go, showWindow } from "./go"

const THREAD = /^\/([^/]+)\/?$/

/**
 * The path of the web UI that a link opens, or null for a link that opens
 * no place. `threads/new` opens the new thread, which is the route `/`.
 */
export function pathOfLink(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== `${LINK_SCHEME}:`) return null
  if (url.username !== "" || url.password !== "" || url.port !== "") {
    return null
  }
  // The host of a scheme that is not `http:` or the like keeps its case.
  const host = url.host.toLowerCase()
  if (host === "settings") {
    return url.pathname === "" || url.pathname === "/"
      ? "/?settings=general"
      : null
  }
  if (host !== "threads") return null
  const encoded = THREAD.exec(url.pathname)?.[1]
  if (encoded === undefined) return null
  let id: string
  try {
    // `threads/host%3Arun` names the host thread `host:run`.
    id = decodeURIComponent(encoded)
  } catch {
    return null
  }
  // The phone shows its home list at `/`: the new thread has its own path,
  // which a wide window shows as the same page (thread screens issue 09).
  if (id === "new") return "/threads/new"
  // The scheme of the app serves "Not found" for a path with an extension,
  // so a link that starts the app on `/threads/a.b` loads no page.
  if (id.includes(".")) return null
  const thread = threadId(id)
  return thread === null ? null : threadPath(thread)
}

/** Opens the place of a link, or shows the window. */
export function openLink(raw: string): void {
  const path = pathOfLink(raw)
  // The scheme and the path of the place only: a query can hold anything.
  console.log(`[thread-links] a link opens ${path ?? "no place"}`)
  // Before the page listens, the path waits: a link that starts the app
  // sets the first page (firstPath of go.ts). A window that does not exist
  // yet shows itself when it has painted.
  if (path === null) showWindow()
  else go(path)
}

/**
 * Must run before the app is ready: macOS sends the link that starts the
 * app as an `open-url` event before `ready`.
 */
export function listenForLinks(options: { hidden: boolean }): void {
  app.on("open-url", (event, raw) => {
    event.preventDefault()
    openLink(raw)
  })
  // The package claims the scheme in its `Info.plist`, and this makes it
  // the default app of the scheme. A dev build or a hidden check would make
  // the Electron binary the default app of the Mac, and it would stay so.
  if (app.isPackaged && !options.hidden) {
    app.setAsDefaultProtocolClient(LINK_SCHEME)
  }
}
