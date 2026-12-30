// The log of the thread that the thread view follows, for its slots. A slot
// reads the stream of the view here, so it opens no second stream.
import * as React from "react"

import type { ThreadEntry, ThreadLog } from "@jrnxf/tiller/chat/client"

export const ThreadLogContext = React.createContext<ThreadLog | null>(null)

/** The log of the thread view around the caller. Null outside one. */
export function useThreadViewLog(): ThreadLog | null {
  return React.use(ThreadLogContext)
}

/**
 * The stored entries of the log. A delta of a streamed text changes the log
 * and keeps its entries, so a row that reads only the entries does not draw
 * again at each delta.
 */
export const ThreadEntriesContext = React.createContext<
  readonly ThreadEntry[] | null
>(null)

/** The stored entries of the thread view around the caller. Null outside one. */
export function useThreadViewEntries(): readonly ThreadEntry[] | null {
  return React.use(ThreadEntriesContext)
}
