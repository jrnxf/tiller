// The views of a thread that has child threads (thread family spec 5.2): the
// chat, and the drawings of its family. The address holds the view, so Back
// and a link work, and a thread with no `view` in its address opens in Chat.
import { useNavigate, useRouterState } from "@tanstack/react-router"
import * as React from "react"

import { recall, remember } from "@/lib/remember"
import { drawerNow } from "@/lib/review-drawer"

/** The views, in the order of the switch and of the key `v`. */
export const threadViews = [
  { value: "chat", label: "Chat" },
  { value: "tree", label: "Tree" },
  { value: "timeline", label: "Timeline" },
] as const

export type ThreadViewId = (typeof threadViews)[number]["value"]

/** The view in the address of a thread. Chat is the address with none. */
export type FamilyViewId = Exclude<ThreadViewId, "chat">

export function familyViewIn(value: unknown): FamilyViewId | undefined {
  const known = threadViews.find((view) => view.value === value)?.value
  return known === "chat" ? undefined : known
}

/** The thread in an address. */
export const openThreadId = (pathname: string): string | undefined =>
  /^\/threads\/([^/]+)/.exec(pathname)?.[1]

/** The view of the open thread, and the way to another one. */
export function useThreadView(threadId: string | undefined) {
  const navigate = useNavigate()
  const view = useRouterState({
    select: ({ location, matches }): ThreadViewId => {
      // The location is of the next page from the start of a navigation. The
      // page of this thread is still here then, and keeps its own view.
      const at =
        openThreadId(location.pathname) === threadId
          ? location
          : matches.find(({ pathname }) => openThreadId(pathname) === threadId)
      return (
        familyViewIn((at?.search as { view?: unknown } | undefined)?.view) ??
        "chat"
      )
    },
  })
  const show = React.useCallback(
    (next: ThreadViewId, { replace = false } = {}) => {
      if (threadId === undefined) return
      // The review beside the thread stays. Its close then keeps the view, so
      // the entry has no thread of its own below it.
      if (drawerNow().thread === threadId) {
        void navigate({
          to: "/threads/$threadId/review",
          params: { threadId },
          search: ({ view: _, ...search }) => ({
            ...search,
            ...(next === "chat" ? {} : { view: next }),
          }),
          state: ({ reviewBelow: _, ...state }) => state,
          replace: true,
        })
        return
      }
      void navigate({
        to: "/threads/$threadId",
        params: { threadId },
        search: ({ machine }) => ({
          ...(machine === undefined ? {} : { machine }),
          ...(next === "chat" ? {} : { view: next }),
        }),
        replace,
      })
    },
    [navigate, threadId],
  )
  return { view, show }
}

/** The view after this one, and the first one after the last. */
export function nextThreadView(view: ThreadViewId): ThreadViewId {
  const at = threadViews.findIndex((each) => each.value === view)
  return (threadViews[at + 1] ?? threadViews[0]).value
}

const SUBAGENTS_KEY = "tiller:family-subagents"

const subagentStore = (() => {
  const listeners = new Set<() => void>()
  let shown: boolean | null = null
  const read = () => (shown ??= recall<boolean>(SUBAGENTS_KEY) !== false)
  return {
    read,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    toggle() {
      shown = !read()
      remember(SUBAGENTS_KEY, shown)
      for (const each of listeners) each()
    },
  }
})()

/** Shows or hides the subagents in the views of a family, on this device. */
export const toggleFamilySubagents = subagentStore.toggle

export function useFamilySubagents(): boolean {
  return React.useSyncExternalStore(
    subagentStore.subscribe,
    subagentStore.read,
    subagentStore.read,
  )
}
