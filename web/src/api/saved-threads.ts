// The saved copy of the threads of the machine on this device (no server
// spec 5.5). Only a page from the door of a runner has one: the desktop shell
// runs on the machine itself, so its runner is there when the page is.
import {
  openSavedThreads,
  type Connection,
  type ListSeed,
  type SavedThreads,
  type ThreadLog,
} from "@jrnxf/tiller/chat/client"
import * as React from "react"

import { atDoor } from "../lib/shell"
import { requireSignin, signinGate } from "./client"
import { HOME, otherMachines } from "./other-machines"
import { savedDevice } from "./saved-device"

/** The saved copy of the machine of this page, or null for a page with none. */
export const savedThreads: SavedThreads | null = atDoor
  ? openSavedThreads({
      device: savedDevice,
      base: window.location.origin,
      // Another tab found that this device was removed. This one reads the
      // same cookie, so it shows the pairing screen too.
      onCleared: requireSignin,
    })
  : null

// A 401 is the only sign that this device was removed. A machine that does
// not answer keeps the copy.
if (savedThreads !== null) {
  signinGate.subscribe(() => void savedThreads.clear())
}

/** The copy of a machine that the page follows, by the key of its source. */
export const savedThreadsAt = (key: string): SavedThreads | null =>
  key === HOME ? savedThreads : (otherMachines.at(key)?.saved ?? null)

let list: Promise<ListSeed | null> | null = null
let machine: string | null = null

/** The kept list, read once, when the page opens. */
export function savedList(): Promise<ListSeed | null> {
  list ??= (savedThreads?.readList() ?? Promise.resolve(null)).then((kept) => {
    machine = kept?.info.name ?? null
    return kept
  })
  return list
}

/** The kept list of a machine that the page follows. */
export const savedListAt = (key: string): Promise<ListSeed | null> =>
  key === HOME
    ? savedList()
    : (otherMachines.at(key)?.saved?.readList() ?? Promise.resolve(null))

/** The name of the machine in the kept list, or null before its read. */
export function savedMachineName(): string | null {
  return machine
}

/** Keeps the log of an open thread on the device while the view shows it. */
export function useKeptThread(
  store: SavedThreads | null,
  thread: string | undefined,
  log: ThreadLog,
  connection: Connection,
  /** When the log was last in step, or null while it is. */
  inStepAt: number | null,
  /** The last sure time of that, also while it is in step. */
  sureAt: () => number | null,
): void {
  const follow = React.useRef<ReturnType<SavedThreads["follow"]> | null>(null)
  React.useEffect(() => {
    if (store === null || thread === undefined) return
    const one = store.follow(thread)
    follow.current = one
    // A phone can end a hidden page with no more word.
    const hide = () => {
      if (document.visibilityState === "hidden") one.flush()
    }
    document.addEventListener("visibilitychange", hide)
    window.addEventListener("pagehide", one.flush)
    return () => {
      document.removeEventListener("visibilitychange", hide)
      window.removeEventListener("pagehide", one.flush)
      one.stop()
      follow.current = null
    }
  }, [store, thread])
  const wasInStepAt = React.useRef(inStepAt)
  React.useEffect(() => {
    const one = follow.current
    if (one === null || store === null || thread === undefined) return
    if (connection === "not_found") {
      void store.forget(thread)
      return
    }
    if (log.entries.length === 0) return
    one.keep(log, sureAt())
    // The machine can stay away, and a phone can end the page with no word.
    if (wasInStepAt.current === null && inStepAt !== null) one.flush()
    wasInStepAt.current = inStepAt
  }, [store, thread, log, connection, inStepAt, sureAt])
}
