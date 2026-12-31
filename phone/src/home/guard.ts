// The guard of a button that answers for the owner. A list that follows its
// machines can move a card under a finger that is on its way down. So a card
// that just came, moved or changed its request takes no answer for a moment.
// The touch counts from its start, not from its end.
import { motion } from "../ui/tokens"

import type { HomeItem } from "./rows"

/** How long a card must stand still. */
export const STILL_MS = 500
const MOVE_MS = motion.listMove.spring.duration

type Place = { before: string; asks: string | null }

export type Guard = {
  /** The list shows these items from now. */
  shown(items: readonly HomeItem[]): void
  /** The item grew or shrank, and each card below it moved. */
  resized(key: string): void
  isOpen(key: string): boolean
}

export function createGuard(now: () => number = Date.now): Guard {
  let places = new Map<string, Place>()
  const closedUntil = new Map<string, number>()
  const close = (key: string) =>
    closedUntil.set(key, now() + MOVE_MS + STILL_MS)

  return {
    shown(items) {
      const next = new Map<string, Place>()
      let before = ""
      for (const item of items) {
        if (item.kind === "card") {
          const asks = item.openCard?.id ?? null
          const old = places.get(item.key)
          if (old?.before !== before || old.asks !== asks) close(item.key)
          next.set(item.key, { before, asks })
        }
        before += `\n${item.key}`
      }
      places = next
      for (const key of closedUntil.keys()) {
        if (!next.has(key)) closedUntil.delete(key)
      }
    },
    resized(key) {
      for (const [card, { before }] of places) {
        if (`${before}\n`.includes(`\n${key}\n`)) close(card)
      }
    },
    isOpen: (key) => places.has(key) && now() >= (closedUntil.get(key) ?? 0),
  }
}
