// The alerts and the Dock badge of the desktop shell (desktop shell spec
// 5.18, issue 12). The window decides: it reads the alert events of the
// thread list, keeps the ones that should show, and asks the main process to
// show them through the preload. It sends the needs-you set for the Dock
// badge on each change, and opens the path of a clicked alert. A closed
// window is hidden, not gone, so this keeps running with no window in view.
import {
  makeAlertWatch,
  needsYouLine,
  needsYouOf,
  type ThreadAlert,
  type ThreadList,
  type ThreadListSnapshot,
} from "@jrnxf/tiller/chat/client"

import { appThreadList } from "../api/thread-sources"
import { followOwner, ownerInFront, type Owner } from "./owner-here"
import { recall, remember } from "./remember"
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

/**
 * An alert that did not show, as the owner counted as here. With no input since
 * they may have left just before it, so it shows when they count as away.
 */
type LateAlert = {
  alert: ThreadAlert
  at: number
  /** The thread at the alert. */
  state: string
  seq: number
  seenSeq: number
}

/** In the storage, so a restart of the app keeps them. */
const LATE = "shell-alerts-late"

/** How long a late alert waits for a source that does not answer. */
const LATE_KEEP_MS = 10 * 60 * 1000

/** The thread of a list that its source gave now, not of the saved copy. */
function rowOf(snapshot: ThreadListSnapshot, thread: string) {
  const row = snapshot.threads.find(({ summary }) => summary.id === thread)
  const source = snapshot.sources.find(
    ({ config }) => config.key === row?.source,
  )
  return source?.loaded === true && !source.saved ? row : undefined
}

/** Whether the thread still asks: nobody answered it or read it elsewhere. */
function isOver(late: LateAlert, snapshot: ThreadListSnapshot): boolean {
  const summary = rowOf(snapshot, late.alert.thread)?.summary
  if (summary === undefined) return Date.now() - late.at > LATE_KEEP_MS
  const seenSeq = summary.seenSeq ?? 0
  return (
    summary.state !== late.state ||
    (seenSeq > late.seenSeq && seenSeq >= late.seq)
  )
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
    /** Gives the owner each second, or null when they are away. */
    followOwner(hear: (owner: Owner | null) => void): () => void
  },
): () => void {
  const watch = makeAlertWatch()
  const notify = ({ thread, title, line }: ThreadAlert) => {
    shell.notify({ thread, title, line }).catch(warn("no alert"))
  }

  let late: LateAlert[] = recall<LateAlert[]>(LATE) ?? []
  let stopOwner: (() => void) | null = null
  const setLate = (next: LateAlert[]) => {
    if (next.length !== late.length || next.some((one, i) => one !== late[i])) {
      late = next
      remember(LATE, late)
    }
    if (late.length > 0) {
      stopOwner ??= window.followOwner(hearOwner)
    } else {
      stopOwner?.()
      stopOwner = null
    }
  }
  const hearOwner = (owner: Owner | null) => {
    if (owner !== null) {
      setLate(late.filter(({ at }) => at > owner.inputAt))
      return
    }
    const snapshot = list.snapshot()
    const waits: LateAlert[] = []
    for (const one of late) {
      if (isOver(one, snapshot)) continue
      const row = rowOf(snapshot, one.alert.thread)
      if (row === undefined) waits.push(one)
      // A later card of the same wait can be the open one now.
      else if (one.state === "waiting") {
        notify({ ...one.alert, line: needsYouLine(snapshot, row) })
      } else notify(one.alert)
    }
    setLate(waits)
  }

  const show = async (
    alerts: readonly ThreadAlert[],
    snapshot: ThreadListSnapshot,
  ) => {
    const at = Date.now()
    const place = await window.place()
    const settings = window.settings?.()
    for (const alert of alerts) {
      const others = late.filter((one) => one.alert.thread !== alert.thread)
      if (shouldAlert(alert, place, settings)) {
        notify(alert)
        setLate(others)
        continue
      }
      if (!shouldAlert(alert, { ...place, front: false }, settings)) continue
      const summary = rowOf(snapshot, alert.thread)?.summary
      if (summary === undefined) continue
      const { state, seq, seenSeq = 0 } = summary
      setLate([...others, { alert, at, state, seq, seenSeq }])
    }
  }
  let sent: string | null = null
  const update = () => {
    const snapshot = list.snapshot()
    const alerts = watch(snapshot)
    setLate(late.filter((one) => !isOver(one, snapshot)))
    if (alerts.length > 0) show(alerts, snapshot).catch(warn("no alert"))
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
    stopOwner?.()
    stopGo()
  }
}

/** Starts the alerts of the window, with the router of the app. */
export function startShellAlerts(
  shell: AlertShell & Pick<ShellApi, "readOwner">,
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
    followOwner: (hear) => followOwner(shell, hear),
    go: (path) => {
      router.navigate({ href: path }).catch(warn("no path"))
    },
  })
}
