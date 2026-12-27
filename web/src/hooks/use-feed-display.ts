// How the thread feed shows: its groups, its order and two switches. It is a
// choice of this browser, so it stays in local storage. The storage can be
// empty or blocked: the feed then shows the default.
import * as React from "react"

import { defaultDisplay, type FeedDisplay } from "@/api/feed-view"

const storageKey = "tiller:feed-display"
const groupings = ["status", "day", "agent", "none"] as const
const orders = ["newest", "oldest"] as const

/** The display that this browser keeps, or the default. */
export function readFeedDisplay(): FeedDisplay {
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (raw === null) return defaultDisplay
    const value: unknown = JSON.parse(raw)
    if (typeof value !== "object" || value === null) return defaultDisplay
    const found = value as Record<string, unknown>
    return {
      groupBy:
        groupings.find((item) => item === found.groupBy) ??
        defaultDisplay.groupBy,
      order:
        orders.find((item) => item === found.order) ?? defaultDisplay.order,
      cost: typeof found.cost === "boolean" ? found.cost : defaultDisplay.cost,
      summary:
        typeof found.summary === "boolean"
          ? found.summary
          : defaultDisplay.summary,
    }
  } catch {
    return defaultDisplay
  }
}

function writeFeedDisplay(display: FeedDisplay) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(display))
  } catch {
    // A blocked storage keeps the choice for this page only.
  }
}

export function useFeedDisplay(): [FeedDisplay, (next: FeedDisplay) => void] {
  const [display, setDisplay] = React.useState(readFeedDisplay)
  const set = React.useCallback((next: FeedDisplay) => {
    setDisplay(next)
    writeFeedDisplay(next)
  }, [])
  return [display, set]
}
