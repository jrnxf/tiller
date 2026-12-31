// What the list shares with its cards and rows, and the rule that nothing in
// the list moves under a finger: while something holds the list, it shows what
// it showed, and the newest items come when the hold ends.
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { motion } from "../ui/theme"
import { createGuard, type Guard } from "./guard"

import type { HomeItem, ThreadItem } from "./rows"

/** An item that left. It fades while the items below it take its place. */
export type LeavingItem = { kind: "leaving"; key: string; item: ThreadItem }
export type ShownItem = HomeItem | LeavingItem

type Hold = "touch" | "drag" | "swipe" | "menu"

export type Stage = {
  guard: Guard
  hold(why: Hold): void
  release(why: Hold): void
  /** True for an item that came while the list was on the screen. */
  isNew(key: string): boolean
  /** One row is open by a swipe. This closes the one before it. */
  swiped(close: () => void): void
  /** The row left by a swipe already, so it does not fade as well. */
  swept(key: string): void
  /** Closes the open row. False when there was none, so a press can go on. */
  closeSwiped(): boolean
}

export const StageContext = createContext<Stage | null>(null)

export function useStage(): Stage {
  const stage = use(StageContext)
  if (stage === null) throw new Error("This part belongs in the list of Home.")
  return stage
}

/** More than this many at once is a new list, not a card that left. */
const MOST_LEAVING = 3
const LEAVE_MS = motion.listMove.spring.duration + 20
const NEW_MS = 400
/** A menu opens some ms after the system takes the touch away. */
const HANDOVER_MS = 120

type View = {
  from: readonly HomeItem[]
  of: string
  items: readonly ShownItem[]
  swept: readonly string[]
}

function withLeaving(view: View, next: readonly HomeItem[], of: string): View {
  const keys = new Set(next.map(({ key }) => key))
  const gone = view.items.flatMap((item): LeavingItem[] => {
    if (keys.has(item.key) || view.swept.includes(item.key)) return []
    if (item.kind === "leaving") return [item]
    if (!("section" in item) || item.kind === "label") return []
    return [{ kind: "leaving", key: item.key, item }]
  })
  const swept = view.swept.filter((key) => keys.has(key))
  if (of !== view.of || gone.length === 0 || gone.length > MOST_LEAVING) {
    return { from: next, of, items: next, swept }
  }
  // Each one stays after the item that was before it.
  const leaving = new Set(gone.map(({ key }) => key))
  const after = new Map<string, LeavingItem[]>()
  let last = ""
  for (const item of view.items) {
    if (keys.has(item.key)) last = item.key
    const one = leaving.has(item.key)
      ? gone.find(({ key }) => key === item.key)
      : undefined
    if (one !== undefined) after.set(last, [...(after.get(last) ?? []), one])
  }
  return {
    from: next,
    of,
    swept,
    items: [
      ...(after.get("") ?? []),
      ...next.flatMap((item) => [item, ...(after.get(item.key) ?? [])]),
    ],
  }
}

/** `of`: what the list is about. Another list replaces it with no motion. */
export function useStageOf(latest: readonly HomeItem[], of: string) {
  const [view, setView] = useState<View>({
    from: latest,
    of,
    items: latest,
    swept: [],
  })
  const [isHeld, setHeld] = useState(false)
  if (view.of !== of || (!isHeld && view.from !== latest)) {
    setView(withLeaving(view, latest, of))
  }

  const hasLeaving = view.items.some(({ kind }) => kind === "leaving")
  const { from } = view
  useEffect(() => {
    if (!hasLeaving) return
    const timer = setTimeout(
      () =>
        setView((now) => (now.from === from ? { ...now, items: from } : now)),
      LEAVE_MS,
    )
    return () => clearTimeout(timer)
  }, [hasLeaving, from])

  const holds = useRef(new Map<Hold, ReturnType<typeof setTimeout> | null>())
  const closeSwiped = useRef<(() => void) | null>(null)
  const born = useRef(new Map<string, number>())
  const [guard] = useState(() => createGuard())

  const stage = useMemo<Stage>(
    () => ({
      guard,
      hold(why) {
        clearTimeout(holds.current.get(why) ?? undefined)
        holds.current.set(why, null)
        setHeld(true)
      },
      release(why) {
        // The next hold starts before this one ends: a touch becomes a drag.
        if (!holds.current.has(why)) return
        clearTimeout(holds.current.get(why) ?? undefined)
        holds.current.set(
          why,
          setTimeout(() => {
            holds.current.delete(why)
            setHeld(holds.current.size > 0)
          }, HANDOVER_MS),
        )
      },
      isNew: (key) => Date.now() - (born.current.get(key) ?? 0) < NEW_MS,
      swiped(close) {
        if (closeSwiped.current !== close) closeSwiped.current?.()
        closeSwiped.current = close
      },
      swept(key) {
        closeSwiped.current = null
        setView((now) => ({ ...now, swept: [...now.swept, key] }))
      },
      closeSwiped() {
        const close = closeSwiped.current
        closeSwiped.current = null
        close?.()
        return close !== null
      },
    }),
    [guard],
  )

  const shownOf = useRef("")
  useLayoutEffect(() => {
    guard.shown(view.from)
    const old = born.current
    const isFirst = shownOf.current !== view.of || old.has("skeleton")
    shownOf.current = view.of
    const at = isFirst ? 0 : Date.now()
    born.current = new Map(
      view.from.map(({ key }) => [key, old.get(key) ?? at]),
    )
  }, [guard, view.from, view.of])

  return { items: view.items, stage }
}
