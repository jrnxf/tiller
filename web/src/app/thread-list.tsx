import { hubRefusedDevice, titleOf } from "@jrnxf/tiller/chat/client"
import * as React from "react"

import { appThreadList } from "@/api/thread-sources"
import { readsHost } from "@/lib/shell"

// The thread list of the page (desktop shell spec 5.22) for React: the one
// list of the window, `appThreadList()` of `@/api/thread-sources`, which
// also picks its sources. The thin sidebar reads it here, the alerts of the
// shell read the same list, and the full list, the filter and the palette
// read it later.
import type {
  OpenCard,
  ThreadList,
  ThreadListSnapshot,
} from "@jrnxf/tiller/chat/client"

const ThreadListContext = React.createContext<{
  list: ThreadList
  titles: () => ReadonlyMap<string, string>
  /** Sets the open card of a thread that the page follows, or null. */
  reportOpenCard: (thread: string, card: OpenCard | null) => void
  /** Sets the rows in view of one list of the page (the sidebar, the sheet). */
  reportInView: (view: object, ids: readonly string[] | null) => void
} | null>(null)

export function ThreadListProvider({
  children,
}: {
  children: React.ReactNode
}) {
  // The list starts once for the window and outlives this provider.
  const [value] = React.useState(() => {
    const list = appThreadList()
    // The open card of each thread that the page follows (spec 5.10), so
    // its row says "Question" or "Approval" as the card does.
    const cards = new Map<string, OpenCard>()
    const reportOpenCard = (thread: string, card: OpenCard | null) => {
      const had = cards.get(thread) ?? null
      if (had?.kind === card?.kind && had?.id === card?.id) return
      if (card === null) cards.delete(thread)
      else cards.set(thread, card)
      list.setOpenCards(new Map(cards))
    }
    // The rows in view of each list of the page: the sidebar and the sheet
    // each have one. The list gets them all (spec 5.10).
    const views = new Map<object, readonly string[]>()
    const reportInView = (view: object, ids: readonly string[] | null) => {
      if (ids === null) views.delete(view)
      else views.set(view, ids)
      list.setInView([...views.values()].flat())
    }
    return {
      list,
      titles: titleReader(list),
      reportOpenCard,
      reportInView,
    }
  })
  return (
    <ThreadListContext.Provider value={value}>
      {children}
    </ThreadListContext.Provider>
  )
}

function useThreadListContext() {
  const value = React.useContext(ThreadListContext)
  if (value === null) throw new Error("No ThreadListProvider above.")
  return value
}

/** The store, for its actions: seen, snooze, wake. */
export function useThreadList(): ThreadList {
  return useThreadListContext().list
}

/**
 * Gives the list the open card of a thread that the page follows, until the
 * page leaves it. Outside the shell, it does nothing.
 */
export function useReportOpenCard(thread: string, card: OpenCard | null) {
  const report = React.useContext(ThreadListContext)?.reportOpenCard
  React.useEffect(() => {
    report?.(thread, card)
  }, [report, thread, card])
  React.useEffect(() => () => report?.(thread, null), [report, thread])
}

/** How long the rows in view stay the same before the list hears of them. */
const IN_VIEW_SETTLE_MS = 200

/**
 * Gives the list the ids of the rows in view of the list in `root`: each
 * `[data-thread]` row that shows in it. A row in view gets its tail stream
 * first (spec 5.10). `rows` changes when the rows change.
 */
export function useReportInView(
  root: React.RefObject<HTMLElement | null>,
  rows: readonly string[],
) {
  const report = React.useContext(ThreadListContext)?.reportInView
  // One view for the life of the list.
  const [view] = React.useState(() => ({}))
  // The ids, not the array: a new snapshot with the same rows observes
  // nothing again.
  const rowsKey = rows.join(" ")
  const rowsRef = React.useRef(rowsKey)
  React.useEffect(() => {
    rowsRef.current = rowsKey
  }, [rowsKey])
  /** Observes the rows of a key: the observer of the list, while it runs. */
  const sync = React.useRef<((key: string) => void) | null>(null)
  // One observer for the life of the list. A change of the rows observes
  // only the rows that are new, and stops on the rows that left: a new
  // event moves a row to the top, and the list must not observe each row
  // again for it.
  React.useEffect(() => {
    const element = root.current
    if (report === undefined || element === null) return
    const shown = new Set<string>()
    const observed = new Map<Element, string>()
    // A scroll passes many rows: the list hears of the rows where it stops,
    // not of each row on the way, so the streams do not open and close.
    let timer: ReturnType<typeof setTimeout> | null = null
    const settle = () => {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        report(view, [...shown])
      }, IN_VIEW_SETTLE_MS)
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = observed.get(entry.target)
          if (id === undefined) continue
          if (entry.isIntersecting) shown.add(id)
          else shown.delete(id)
        }
        settle()
      },
      { root: element },
    )
    sync.current = (key) => {
      // No rows: none is in view, and no observer reports it.
      if (key === "") {
        observer.disconnect()
        observed.clear()
        shown.clear()
        report(view, [])
        return
      }
      const ids = new Set(key.split(" "))
      const present = new Set<Element>()
      for (const row of element.querySelectorAll<HTMLElement>(
        "[data-thread]",
      )) {
        const id = row.dataset.thread ?? ""
        if (!ids.has(id)) continue
        present.add(row)
        if (observed.get(row) === id) continue
        observed.set(row, id)
        observer.observe(row)
      }
      let left = false
      for (const [row, id] of observed) {
        if (present.has(row)) continue
        observer.unobserve(row)
        observed.delete(row)
        if (shown.delete(id)) left = true
      }
      if (left) settle()
    }
    sync.current(rowsRef.current)
    return () => {
      if (timer !== null) clearTimeout(timer)
      observer.disconnect()
      sync.current = null
    }
  }, [report, root, view])
  React.useEffect(() => {
    sync.current?.(rowsKey)
  }, [rowsKey])
  React.useEffect(() => () => report?.(view, null), [report, view])
}

/**
 * Gives the list the ids of the rows in view of a virtual list, which knows
 * them without an observer: its rows outside the view are not in the page.
 * As with `useReportInView`, the list hears of the rows where a scroll stops.
 */
export function useReportShown(ids: readonly string[]) {
  const report = React.useContext(ThreadListContext)?.reportInView
  const [view] = React.useState(() => ({}))
  const key = ids.join(" ")
  React.useEffect(() => {
    if (report === undefined) return
    if (key === "") {
      report(view, [])
      return
    }
    const timer = setTimeout(
      () => report(view, key.split(" ")),
      IN_VIEW_SETTLE_MS,
    )
    return () => clearTimeout(timer)
  }, [report, key, view])
  React.useEffect(() => () => report?.(view, null), [report, view])
}

/**
 * True when the hub source of the browser build answers: the service of the
 * page, whose host API the screens may read (its marks can have an image).
 * The shell reads no host path, also with a paired hub (desktop shell spec
 * 5.4).
 */
export function useHasHub(): boolean {
  const snapshot = useThreadListSnapshot()
  return (
    readsHost &&
    snapshot.sources.some(
      (source) => source.config.kind === "hub" && source.connection === "open",
    )
  )
}

/**
 * True when the hub refused this device with a 401 (sign-in spec 5.11): the
 * owner removed it, or its credential expired. False with no list above, as
 * a screen outside the shell has no hub source.
 */
export function useHubRefusedDevice(): boolean {
  const context = React.useContext(ThreadListContext)
  const list = context?.list ?? null
  const subscribe = React.useCallback(
    (listener: () => void) => list?.subscribe(listener) ?? (() => undefined),
    [list],
  )
  return React.useSyncExternalStore(subscribe, () =>
    list === null ? false : hubRefusedDevice(list.snapshot().sources),
  )
}

/** The snapshot of the list. It changes when a source changes. */
export function useThreadListSnapshot(): ThreadListSnapshot {
  const { list } = useThreadListContext()
  return React.useSyncExternalStore(
    list.subscribe,
    list.snapshot,
    list.snapshot,
  )
}

/**
 * One value of the snapshot, such as whether a thread is snoozed. The
 * component draws again only when the value changes, not on each new
 * snapshot, so it must compare with `Object.is`.
 */
export function useThreadListValue<T extends string | number | boolean | null>(
  select: (snapshot: ThreadListSnapshot) => T,
): T {
  const { list } = useThreadListContext()
  const get = () => select(list.snapshot())
  return React.useSyncExternalStore(list.subscribe, get, get)
}

// A change to marks or open cards also makes a new snapshot. Share one map
// across the picker and message chips until the titles or their order change.
function titleReader(list: ThreadList) {
  let previous: ThreadListSnapshot["all"] = []
  let titles = new Map<string, string>()
  return () => {
    const { all } = list.snapshot()
    if (all === previous) return titles
    if (
      all.length !== previous.length ||
      all.some(({ summary }, index) => {
        const old = previous[index]?.summary
        return old?.id !== summary.id || old.title !== summary.title
      })
    ) {
      titles = new Map(all.map(({ summary }) => [summary.id, titleOf(summary)]))
    }
    previous = all
    return titles
  }
}

export function useThreadTitles() {
  const { list, titles } = useThreadListContext()
  return React.useSyncExternalStore(list.subscribe, titles, titles)
}
