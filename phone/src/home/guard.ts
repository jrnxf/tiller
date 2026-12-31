// The guard of a button that answers for the owner. A list that follows its
// machines can move a card under a finger that is on its way down. So a card
// that just came, moved or changed its request takes no answer for a moment.
// The touch counts from its start, not from its end.
import { markOf } from "@shared/thread/approval-view"

import { motion } from "../ui/tokens"

import type { OpenCard } from "@jrnxf/tiller/chat/client"

import type { HomeItem } from "./rows"

/** How long a card must stand still. */
export const STILL_MS = 500
const MOVE_MS = motion.listMove.spring.duration

/**
 * What a card asks. An approval can come again with the same id and another
 * command, and then its `seq` is another one. The web app has the same rule.
 */
export const askMark = (card: OpenCard | null) =>
  card?.kind === "approval" ? markOf(card) : (card?.id ?? null)

type Place = { before: string; asks: string | null }

export type Guard = {
  /** The list shows these items from now. */
  shown(items: readonly HomeItem[]): void
  /** The buttons of a card. Approve can come in the place of Open. */
  offers(key: string, buttons: string): void
  /** The item grew or shrank: its buttons and each card below it moved. */
  resized(key: string): void
  isOpen(key: string): boolean
}

export function createGuard(now: () => number = Date.now): Guard {
  let places = new Map<string, Place>()
  const closedUntil = new Map<string, number>()
  const buttons = new Map<string, string>()
  const close = (key: string) =>
    closedUntil.set(key, now() + MOVE_MS + STILL_MS)

  return {
    shown(items) {
      const next = new Map<string, Place>()
      let before = ""
      for (const item of items) {
        if (item.kind === "card") {
          const asks = askMark(item.openCard)
          const old = places.get(item.key)
          if (old?.before !== before || old.asks !== asks) close(item.key)
          next.set(item.key, { before, asks })
        }
        before += `\n${item.key}`
      }
      places = next
      for (const key of closedUntil.keys()) {
        if (next.has(key)) continue
        closedUntil.delete(key)
        buttons.delete(key)
      }
    },
    offers(key, given) {
      if (buttons.get(key) === given) return
      buttons.set(key, given)
      close(key)
    },
    resized(key) {
      if (places.has(key)) close(key)
      for (const [card, { before }] of places) {
        if (`${before}\n`.includes(`\n${key}\n`)) close(card)
      }
    },
    isOpen: (key) => places.has(key) && now() >= (closedUntil.get(key) ?? 0),
  }
}
