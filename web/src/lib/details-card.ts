// The layout of the details card of a thread (thread screens spec 5.18): its
// parts, the lines of each part, and the form of each line. The owner edits
// it on the card, and this device keeps it.
import * as React from "react"

import { recall, remember } from "./remember"

export const cardParts = [
  { id: "work", label: "Work" },
  { id: "place", label: "Runs on" },
  { id: "kids", label: "Child threads" },
  { id: "usage", label: "Usage" },
] as const

export type CardPart = (typeof cardParts)[number]["id"]

/** The place of a line: a part, or the last line of the card. */
export type CardPlace = CardPart | "foot"

type LineDef = {
  id: string
  place: CardPlace
  label: string
  /** The forms of the line, the first one by default. None: one form. */
  forms?: readonly string[]
  /** The line does not show until the owner adds it. */
  spare?: true
}

/** Each line, in the order of the first card and of the "+" menus. */
export const cardLines = [
  {
    id: "branch",
    place: "work",
    label: "Branch",
    forms: ["With changes", "Branch only"],
  },
  {
    id: "pr",
    place: "work",
    label: "Pull request",
    forms: ["With checks", "Short"],
  },
  {
    id: "machine",
    place: "place",
    label: "Machine",
    forms: ["With Open in", "Machine only"],
  },
  {
    id: "server",
    place: "place",
    label: "Server",
    forms: ["With command", "Address only"],
  },
  { id: "folder", place: "place", label: "Folder", spare: true },
  {
    id: "kids",
    place: "kids",
    label: "Child threads",
    forms: ["Needs you", "All"],
  },
  {
    id: "meters",
    place: "usage",
    label: "Context and limits",
    forms: ["All three", "Context only", "Limits only"],
  },
  { id: "model", place: "usage", label: "Model", spare: true },
  {
    id: "spent",
    place: "foot",
    label: "Spent",
    forms: ["Money and steps", "Money"],
  },
] as const satisfies readonly LineDef[]

export type CardLine = (typeof cardLines)[number]["id"]

const LINES: readonly (LineDef & { id: CardLine })[] = cardLines

export function lineOf(id: CardLine): LineDef {
  return LINES.find((line) => line.id === id) ?? cardLines[0]
}

export type CardLayout = {
  /** The parts from top to bottom. The last line stays last. */
  order: readonly CardPart[]
  lines: Readonly<Record<CardPlace, readonly CardLine[]>>
  /** The index of the form of each line. None: the first form. */
  forms: Readonly<Partial<Record<CardLine, number>>>
}

const linesFrom = (
  of: (place: CardPlace) => readonly CardLine[],
): CardLayout["lines"] => ({
  work: of("work"),
  place: of("place"),
  kids: of("kids"),
  usage: of("usage"),
  foot: of("foot"),
})

export const firstCard: CardLayout = {
  order: cardParts.map(({ id }) => id),
  lines: linesFrom((place) =>
    LINES.filter((line) => line.place === place && line.spare !== true).map(
      ({ id }) => id,
    ),
  ),
  forms: {},
}

/** The lines of a place that do not show. */
export function spareLines(layout: CardLayout, place: CardPlace): CardLine[] {
  return LINES.filter(
    ({ id, place: own }) => own === place && !layout.lines[place].includes(id),
  ).map(({ id }) => id)
}

function putAt<T>(list: readonly T[], item: T, index: number | null): T[] {
  const rest = list.filter((each) => each !== item)
  return index === null
    ? rest
    : [...rest.slice(0, index), item, ...rest.slice(index)]
}

/** Puts a line at an index of its own place, or takes it out with null. */
export function putLine(
  layout: CardLayout,
  line: CardLine,
  index: number | null,
): CardLayout {
  const { place } = lineOf(line)
  return {
    ...layout,
    lines: {
      ...layout.lines,
      [place]: putAt(layout.lines[place], line, index),
    },
  }
}

export function putPart(
  layout: CardLayout,
  part: CardPart,
  index: number,
): CardLayout {
  return { ...layout, order: putAt(layout.order, part, index) }
}

export const sameCard = (a: CardLayout, b: CardLayout): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

const CARD_KEY = "tiller:details-card"

/**
 * The kept layout. A line or a part that this version does not know goes, and
 * a part that the kept layout does not name comes last.
 */
export function readCard(kept: unknown): CardLayout {
  if (typeof kept !== "object" || kept === null) return firstCard
  const from = kept as Partial<Record<keyof CardLayout, unknown>>
  const order = Array.isArray(from.order) ? (from.order as unknown[]) : []
  const lines = (from.lines ?? {}) as Partial<Record<CardPlace, unknown>>
  const forms = (from.forms ?? {}) as Partial<Record<CardLine, unknown>>
  const known = [...new Set(order)].filter((each): each is CardPart =>
    firstCard.order.some((part) => part === each),
  )
  return {
    order: [
      ...known,
      ...firstCard.order.filter((part) => !known.includes(part)),
    ],
    lines: linesFrom((place) => {
      const own: unknown = lines[place]
      if (!Array.isArray(own)) return firstCard.lines[place]
      return [...new Set<unknown>(own)].flatMap((each) => {
        const line = LINES.find(({ id }) => id === each)
        return line?.place === place ? [line.id] : []
      })
    }),
    forms: Object.fromEntries(
      LINES.flatMap(({ id, forms: names }) => {
        const form = forms[id]
        return typeof form === "number" && names?.[form] !== undefined
          ? [[id, form]]
          : []
      }),
    ),
  }
}

/** The layout of the card on this device, and its change. */
export function useCardLayout() {
  const [layout, setLayout] = React.useState(() =>
    readCard(recall<unknown>(CARD_KEY)),
  )
  const change = React.useCallback((next: CardLayout) => {
    setLayout(next)
    remember(CARD_KEY, next)
  }, [])
  return [layout, change] as const
}

const OPEN_KEY = "tiller:details-card-open"

/** The owner did not close the card on this device. */
export const cardKeptOpen = (): boolean => recall<unknown>(OPEN_KEY) !== false

/** The width of the card with the space at its two sides, in px. */
export const CARD_ROOM = 312

/**
 * Whether the card shows, and its toggle. With room beside the conversation,
 * it shows until the owner closes it, and this device keeps that. With no
 * room, it starts closed in each thread and opens over the conversation.
 */
export function useCardOpen(roomy: boolean) {
  const [pick, setPick] = React.useState(cardKeptOpen)
  const [over, setOver] = React.useState(false)
  // More room ends the card over the conversation.
  if (roomy && over) setOver(false)
  const open = roomy ? pick : over
  const toggle = React.useCallback(() => {
    if (!roomy) {
      setOver(!open)
      return
    }
    setPick(!open)
    remember(OPEN_KEY, !open)
  }, [roomy, open])
  // `kept` does not wait for the measure of the room, so the first layout can
  // use it.
  return { open, toggle, over: !roomy && over, kept: pick }
}
