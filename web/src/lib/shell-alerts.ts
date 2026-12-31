// The alerts and the Dock badge of the desktop shell (desktop shell spec
// 5.18, issue 12). The window decides: it reads the alert events of the
// thread list, keeps the ones that should show, and asks the main process to
// show them through the preload. It sends the needs-you set for the Dock
// badge on each change, and opens the path of a clicked alert. A closed
// window is hidden, not gone, so this keeps running with no window in view.
import {
  makeAlertWatch,
  needsYouOf,
  type ThreadAlert,
  type ThreadList,
} from "@jrnxf/tiller/chat/client"

import { appThreadList } from "../api/thread-sources"
import { ownerInFront } from "./owner-here"
import {
  DEFAULT_WINDOW_SETTINGS,
  windowSettings,
  type WindowSettings,
} from "./window-settings"

import type { ShellApi } from "../../../desktop/contract"

/** Where the owner is now. */
export type AlertPlace = {
  /** The app is in front, and the owner is at the Mac (./owner-here.ts). */
  front: boolean
  /** The id of the thread that the window shows, or null. */
  openThread: string | null
}

/**
 * Whether an alert shows (spec 5.18), by the two Mac switches of Settings
 * (issue 10). With the defaults of 2026-12-20, a thread that starts to need
 * you alerts unless the owner reads it now, and a turn end alerts only when
 * the app is not in front. An app in front of nobody is not in front.
 */
export function shouldAlert(
  alert: ThreadAlert,
  place: AlertPlace,
  settings: Pick<
    WindowSettings,
    "alertNeedsYou" | "alertTurnEnd"
  > = DEFAULT_WINDOW_SETTINGS,
): boolean {
  if (alert.kind === "turn-end") {
    if (settings.alertTurnEnd === "never") return false
    return settings.alertTurnEnd === "always" || !place.front
  }
  if (!settings.alertNeedsYou) return false
  return !(place.front && place.openThread === alert.thread)
}

const THREAD_PATH = /^\/threads\/([^/]+)\/?$/

/** The thread of a path of the web UI, or null. `/threads/new` is none. */
export function threadOfPath(pathname: string): string | null {
  const id = THREAD_PATH.exec(pathname)?.[1]
  if (id === undefined || id === "new") return null
  try {
    return decodeURIComponent(id)
  } catch {
    return null
  }
}

type AlertShell = Pick<ShellApi, "notify" | "setNeedsYou" | "onGo">

function warn(what: string) {
  return (error: unknown) => {
    console.warn(`[alerts] ${what}: ${String(error)}`)
  }
}

/** Follows the list until the returned function runs. */
export function followAlerts(
  list: ThreadList,
  shell: AlertShell,
  window: {
    place(): Promise<AlertPlace>
    go(path: string): void
    /** The Mac alert switches of Settings, read at each alert. */
    settings?(): Pick<WindowSettings, "alertNeedsYou" | "alertTurnEnd">
  },
): () => void {
  const watch = makeAlertWatch()
  const show = async (alerts: readonly ThreadAlert[]) => {
    const place = await window.place()
    const settings = window.settings?.()
    for (const alert of alerts) {
      if (!shouldAlert(alert, place, settings)) continue
      const { thread, title, line } = alert
      shell.notify({ thread, title, line }).catch(warn("no alert"))
    }
  }
  let sent: string | null = null
  const update = () => {
    const snapshot = list.snapshot()
    const alerts = watch(snapshot)
    if (alerts.length > 0) show(alerts).catch(warn("no alert"))
    const needsYou = needsYouOf(snapshot)
    const key = JSON.stringify(needsYou)
    if (key === sent) return
    sent = key
    shell.setNeedsYou(needsYou).catch(warn("no badge"))
  }
  const stopList = list.subscribe(update)
  update()
  const stopGo = shell.onGo((path) => window.go(path))
  return () => {
    stopList()
    stopGo()
  }
}

/** Starts the alerts of the window, with the router of the app. */
export function startShellAlerts(
  shell: AlertShell & Pick<ShellApi, "isOwnerHere">,
  router: {
    state: { location: { pathname: string } }
    navigate(options: { href: string }): Promise<void>
  },
): void {
  followAlerts(appThreadList(), shell, {
    place: async () => {
      // The thread that the window shows when the alert comes.
      const openThread = threadOfPath(router.state.location.pathname)
      return { front: await ownerInFront(shell), openThread }
    },
    settings: windowSettings,
    go: (path) => {
      router.navigate({ href: path }).catch(warn("no path"))
    },
  })
}
