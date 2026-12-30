// The unsent threads of this device (draft threads spec 4): the one store of
// the app, for the new thread page and the rows of the list. Each page has
// it: the desktop shell, a page from a door, and a dev build.
import {
  openUnsentStore,
  UNSENT_KEY,
  unsentBytes,
  type UnsentStore,
  type UnsentThread,
} from "@jrnxf/tiller/chat/client"
import * as React from "react"

import { signinGate } from "./client"
import { windowStorage } from "./thread-sources"

export const unsentStore: UnsentStore = openUnsentStore({
  storage: windowStorage,
  bytes: unsentBytes(),
  follow(changed) {
    if (typeof window === "undefined") return
    window.addEventListener("storage", (event) => {
      if (event.key === UNSENT_KEY || event.key === null) changed()
    })
  },
})

// The next owner of a removed device must not find the drafts.
signinGate.subscribe(() => void unsentStore.clear())

/** The drafts to list, the newest first. */
export const useUnsentThreads = (): readonly UnsentThread[] =>
  React.useSyncExternalStore(unsentStore.subscribe, unsentStore.list)

/** The list has a draft. It renders only when that changes. */
export const useHasUnsentThreads = (): boolean =>
  React.useSyncExternalStore(
    unsentStore.subscribe,
    () => unsentStore.list().length > 0,
  )

/** One draft, listed or not. Null: none has this id. */
export const useUnsentThread = (id: string | null): UnsentThread | null =>
  React.useSyncExternalStore(unsentStore.subscribe, () =>
    id === null ? null : unsentStore.read(id),
  )
