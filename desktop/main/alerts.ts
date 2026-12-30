// notify(), setNeedsYou() and onGo() of the preload (desktop shell spec
// 5.18, issue 12). The window decides when to alert, from the thread list of
// the shared core. The main process shows the alert, draws the Dock badge,
// and tells the window to open the thread of a clicked alert.

import { app, Notification } from "electron"

import { NEEDS_YOU_THREADS, type NeedsYou } from "../contract"
import { type Feature, type ShellContext } from "./feature"
import { go } from "./go"

/** The longest title or line that an alert shows. */
const MAX_TEXT = 200
/** How long the system has to show an alert. */
const SHOW_MS = 5_000
/** The longest thread id. A protocol id is a UUID, a host id a run id. */
const THREAD_ID = /^[\w.:-]{1,128}$/

/** The id of a section of the settings dialog. */
const SECTION_ID = /^[a-z-]{1,32}$/

/** The last needs-you set of the window. Issues 11 and 16 read it. */
let needsYou: NeedsYou = { count: 0, threads: [] }

export function needsYouNow(): NeedsYou {
  return needsYou
}

const watchers = new Set<(needsYou: NeedsYou) => void>()

/** Calls `watcher` on each new needs-you set. The Dock menu rebuilds. */
export function watchNeedsYou(watcher: (next: NeedsYou) => void): () => void {
  watchers.add(watcher)
  return () => watchers.delete(watcher)
}

/**
 * The alerts that show now. A `Notification` that nothing holds can be
 * collected before its click, so each one stays here until it closes.
 */
const showing = new Set<Notification>()

/**
 * The alerts with a `run` that showed, or that the system has now. The window
 * keeps a list too, for the next start of the app, but a reload can come
 * before the window hears that the alert showed.
 */
const runs = new Map<string, Promise<boolean>>()
/** The window keeps as many. */
const MAX_RUNS = 500

function text(value: unknown): string | null {
  if (typeof value !== "string") return null
  const line = value.trim()
  return line === "" ? null : line.slice(0, MAX_TEXT)
}

/** The id, when it has the shape of a thread id, or null. */
export function threadId(value: unknown): string | null {
  if (typeof value !== "string" || !THREAD_ID.test(value)) return null
  // `.`, `..` and `new` would open another route, not a thread.
  if (/^\.+$/.test(value) || value === "new") return null
  return value
}

/** The path of a thread in the web UI (the route `/threads/$threadId`). */
export function threadPath(thread: string): string {
  return `/threads/${encodeURIComponent(thread)}`
}

/** The path that a click on an alert opens, or null for a bad target. */
function alertPath(fields: Record<string, unknown>): string | null {
  const { settings } = fields
  if (typeof settings === "string") {
    return SECTION_ID.test(settings) ? `/?settings=${settings}` : null
  }
  if (fields.automation !== undefined) {
    // The id of an automation is a UUID, as the id of a thread.
    const automation = threadId(fields.automation)
    return automation === null ? null : `/automations/${automation}`
  }
  const thread = threadId(fields.thread)
  return thread === null ? null : threadPath(thread)
}

/**
 * Settles with whether the alert showed. macOS says `failed` when the owner
 * allows no alerts of the app, or when the app has no signature.
 */
function notify(_context: ShellContext, alert: unknown): Promise<boolean> {
  const fields =
    typeof alert === "object" && alert !== null
      ? (alert as Record<string, unknown>)
      : {}
  const path = alertPath(fields)
  const title = text(fields.title)
  const line = text(fields.line)
  if (path === null || title === null || line === null) {
    throw new Error("An alert has a target, a title and a line.")
  }
  const run = threadId(fields.run)
  if (run === null) return show(path, title, line)
  const known = runs.get(run)
  if (known !== undefined) return known
  const shows = show(path, title, line).then((showed) => {
    if (!showed) runs.delete(run)
    return showed
  })
  runs.set(run, shows)
  for (const old of runs.keys()) {
    if (runs.size <= MAX_RUNS) break
    runs.delete(old)
  }
  return shows
}

function show(path: string, title: string, line: string): Promise<boolean> {
  const notification = new Notification({ title, body: line })
  showing.add(notification)
  notification.on("click", () => {
    showing.delete(notification)
    go(path)
  })
  notification.on("close", () => showing.delete(notification))
  return new Promise((resolve) => {
    const failed = (why: string) => {
      clearTimeout(timer)
      showing.delete(notification)
      console.warn(`[alerts] the alert did not show: ${why}`)
      resolve(false)
    }
    const timer = setTimeout(() => {
      // One that shows after this answer would come a second time.
      notification.close()
      failed("the system did not answer")
    }, SHOW_MS)
    notification.on("show", () => {
      clearTimeout(timer)
      resolve(true)
    })
    notification.on("failed", (_event, error) => failed(String(error)))
    notification.show()
  })
}

/** The needs-you set of the window, checked, or null. */
export function readNeedsYou(value: unknown): NeedsYou | null {
  if (typeof value !== "object" || value === null) return null
  const { count, threads } = value as Record<string, unknown>
  if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
    return null
  }
  if (!Array.isArray(threads) || threads.length > NEEDS_YOU_THREADS) return null
  const list: NeedsYou["threads"] = []
  for (const item of threads as unknown[]) {
    if (typeof item !== "object" || item === null) return null
    const { id, title } = item as Record<string, unknown>
    const checkedId = threadId(id)
    const checkedTitle = text(title)
    if (checkedId === null || checkedTitle === null) return null
    list.push({ id: checkedId, title: checkedTitle })
  }
  return { count, threads: list }
}

/** The Dock badge: the count, and no badge at 0. */
export function badgeOf(count: number): string {
  return count > 0 ? String(count) : ""
}

function setNeedsYou(_context: ShellContext, value: unknown): void {
  const next = readNeedsYou(value)
  if (next === null) {
    throw new Error("A needs-you set has a count and at most 5 threads.")
  }
  needsYou = next
  app.dock?.setBadge(badgeOf(next.count))
  for (const watcher of watchers) watcher(next)
}

export const alertsFeature: Feature = {
  name: "alerts",
  handlers: { notify, setNeedsYou },
}
