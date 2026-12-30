// The entry to the review of the open thread (review screen spec 3.1):
// whether its thread has a changed file, and where the focus of an open
// review goes. The thread view and the review set them. The palette of the
// shell reads them, so it needs no part of another screen.
import * as React from "react"

const changed = new Set<string>()
const listeners = new Set<() => void>()

/** Says whether the changes of a thread hold a file. */
export function setThreadChanged(thread: string, has: boolean): void {
  if (changed.has(thread) === has) return
  if (has) changed.add(thread)
  else changed.delete(thread)
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useThreadChanged(thread: string | undefined): boolean {
  return React.useSyncExternalStore(
    subscribe,
    () => thread !== undefined && changed.has(thread),
    () => false,
  )
}

let focus: HTMLElement | null = null

/** The part of the open review that takes the keys. */
export function setReviewFocus(element: HTMLElement | null): void {
  focus = element
}

export const reviewFocus = (): HTMLElement | null => focus
