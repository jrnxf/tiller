// The rows that a person builds for the sidebar (thread sections spec 4.11):
// the lines of a row, the place and the form of each field, the groups of the
// list, and the form of a thread that needs the owner. The device keeps them.
import * as React from "react"

import type { ChildSetting } from "@jrnxf/tiller/chat/client"

/**
 * The facts that a row can show. The title and the state always show. `forms`
 * names the small form and the full one, for a field that has two.
 */
export const rowFields = [
  { id: "project", label: "Project", forms: ["icon", "name"] },
  { id: "machine", label: "Machine", forms: ["icon", "name"] },
  { id: "agent", label: "Agent", forms: ["icon", "name"] },
  { id: "pull-request", label: "Pull request", forms: ["icon", "number"] },
  { id: "branch", label: "Branch", forms: ["icon", "name"] },
  { id: "changes", label: "Changes", forms: null },
  { id: "latest", label: "Latest activity", forms: null },
  { id: "time", label: "Time", forms: ["age", "state"] },
] as const

export type RowField = (typeof rowFields)[number]["id"]

/** Where a field shows in a row: on the line of the title, or over or under it. */
export type RowPlace = "above" | "title" | "below"

/** The lines of a row at the most. With 3, the title is in the middle. */
export const rowLines = ["1", "2", "3"] as const

export type RowLines = (typeof rowLines)[number]

/** The places of a row of so many lines, from the top. */
export const linePlaces: Readonly<
  Record<RowLines, readonly { id: RowPlace; label: string }[]>
> = {
  "1": [{ id: "title", label: "Title" }],
  "2": [
    { id: "title", label: "Title" },
    { id: "below", label: "Below" },
  ],
  "3": [
    { id: "above", label: "Above" },
    { id: "title", label: "Title" },
    { id: "below", label: "Below" },
  ],
}

/** The latest activity is a long text, so it never shows beside the title. */
export function fits(field: RowField, place: RowPlace): boolean {
  return field !== "latest" || place !== "title"
}

/** The fields of a row: the place of each one, and the ones in their full form. */
export type RowSet = {
  /** Null: the field shows only in the hover card. */
  places: Readonly<Record<RowField, RowPlace | null>>
  full: Readonly<Record<RowField, boolean>>
}

function rowSet(
  places: Partial<Record<RowField, RowPlace>>,
  full: readonly RowField[],
): RowSet {
  const each = <T>(of: (field: RowField) => T) =>
    Object.fromEntries(rowFields.map(({ id }) => [id, of(id)])) as Record<
      RowField,
      T
    >
  return {
    places: each((field) => places[field] ?? null),
    full: each((field) => full.includes(field)),
  }
}

/** The fields before the owner changes one, for each number of lines. */
export const defaultSets: Readonly<Record<RowLines, RowSet>> = {
  "1": rowSet(
    {
      project: "title",
      machine: "title",
      agent: "title",
      "pull-request": "title",
      time: "title",
    },
    [],
  ),
  "2": rowSet(
    {
      project: "title",
      machine: "title",
      agent: "title",
      time: "title",
      latest: "below",
      "pull-request": "below",
    },
    ["pull-request"],
  ),
  "3": rowSet(
    {
      project: "above",
      machine: "above",
      time: "above",
      branch: "below",
      "pull-request": "below",
      agent: "below",
    },
    ["project", "machine", "time", "branch", "pull-request"],
  ),
}

export function sameSet(a: RowSet, b: RowSet): boolean {
  return rowFields.every(
    ({ id }) => a.places[id] === b.places[id] && a.full[id] === b.full[id],
  )
}

export const groupings = [
  { value: "project", label: "Project" },
  { value: "none", label: "None" },
  { value: "state", label: "State" },
  { value: "day", label: "Day" },
] as const

export type Grouping = (typeof groupings)[number]["value"]

/** A thread that needs the owner: a row in its place, or a card on top. */
export const needsForms = [
  { value: "rows", label: "Rows" },
  { value: "cards", label: "Cards" },
] as const

export type NeedsForm = (typeof needsForms)[number]["value"]

/** When a child thread has a row under its parent. */
export const childSettings = [
  { value: "needs", label: "Needs you", title: "When they need you" },
  { value: "always", label: "Always" },
  { value: "never", label: "Never" },
] as const satisfies readonly {
  value: ChildSetting
  label: string
  title?: string
}[]

/** The room at the start of a row outside a project, in px. */
export const ROW_START = 10

/** The step of the threads under the name of their project, in px. */
export const indents = [
  { value: "none", label: "None", px: ROW_START },
  { value: "small", label: "Small", px: 18 },
  { value: "large", label: "Large", px: 26 },
] as const

export type Indent = (typeof indents)[number]["value"]

/** The icon of the project at the start of a row of two lines. */
export const iconSizes = [
  { value: "small", label: "Small" },
  { value: "large", label: "Large" },
] as const

export type IconSize = (typeof iconSizes)[number]["value"]

/** Where the buttons of a row show on hover. */
export const buttonPlaces = [
  { value: "over", label: "Over fields" },
  { value: "beside", label: "Beside fields" },
] as const

export type ButtonPlace = (typeof buttonPlaces)[number]["value"]

export type SidebarRows = {
  groupBy: Grouping
  needsYou: NeedsForm
  children: ChildSetting
  indent: Indent
  lines: RowLines
  icon: IconSize
  buttons: ButtonPlace
  /** Each number of lines keeps its own fields. */
  sets: Readonly<Record<RowLines, RowSet>>
}

const DEFAULT: SidebarRows = {
  groupBy: "project",
  needsYou: "rows",
  children: "needs",
  indent: "small",
  lines: "2",
  icon: "small",
  buttons: "over",
  sets: defaultSets,
}

/**
 * The lines that the list shows. The group header names the project, so a row
 * under it has 2 lines at the most. A kept 3 comes back in the other groups.
 */
export function linesOf(rows: SidebarRows): RowLines {
  return rows.groupBy === "project" && rows.lines === "3" ? "2" : rows.lines
}

/** What a row needs to draw itself. */
export type RowLayout = {
  lines: RowLines
  set: RowSet
  /** The icon of the project is 26px in a row of two lines. */
  largeIcon: boolean
  buttons: ButtonPlace
}

export function layoutOf(rows: SidebarRows): RowLayout {
  const lines = linesOf(rows)
  return {
    lines,
    set: rows.sets[lines],
    largeIcon: rows.icon === "large",
    buttons: rows.buttons,
  }
}

/** The rows of the "Needs you" filter: one line, over the line of the owner. */
export const filterLayout: RowLayout = {
  lines: "1",
  set: defaultSets["1"],
  largeIcon: false,
  buttons: "over",
}

const ROWS_KEY = "tiller:sidebar-rows"

const known = <T>(values: readonly T[], value: unknown, fallback: T): T =>
  values.find((each) => each === value) ?? fallback

const oneOf = <T extends string>(
  choices: readonly { value: T }[],
  value: unknown,
  fallback: T,
): T =>
  known(
    choices.map((choice) => choice.value),
    value,
    fallback,
  )

type Kept<T> = Partial<Record<keyof T, unknown>> | null | undefined

function readSet(lines: RowLines, value: unknown): RowSet {
  const from = value as Kept<RowSet>
  const places = (from?.places ?? {}) as Kept<RowSet["places"]>
  const full = (from?.full ?? {}) as Kept<RowSet["full"]>
  const fallback = defaultSets[lines]
  const place = (field: RowField): RowPlace | null => {
    const kept = places?.[field]
    if (kept === null) return null
    const allowed = linePlaces[lines]
      .map(({ id }) => id)
      .filter((id) => fits(field, id))
    return allowed.find((id) => id === kept) ?? fallback.places[field]
  }
  return {
    places: Object.fromEntries(
      rowFields.map(({ id }) => [id, place(id)]),
    ) as RowSet["places"],
    full: Object.fromEntries(
      rowFields.map(({ id }) => [
        id,
        known([true, false], full?.[id], fallback.full[id]),
      ]),
    ) as RowSet["full"],
  }
}

/** The kept choice. A part that this app does not know gives its default. */
function readRows(text: string | null): SidebarRows {
  try {
    const from = JSON.parse(text ?? "{}") as Kept<SidebarRows>
    const sets = (from?.sets ?? {}) as Kept<SidebarRows["sets"]>
    return {
      groupBy: oneOf(groupings, from?.groupBy, DEFAULT.groupBy),
      needsYou: oneOf(needsForms, from?.needsYou, DEFAULT.needsYou),
      children: oneOf(childSettings, from?.children, DEFAULT.children),
      indent: oneOf(indents, from?.indent, DEFAULT.indent),
      lines: known(rowLines, from?.lines, DEFAULT.lines),
      icon: oneOf(iconSizes, from?.icon, DEFAULT.icon),
      buttons: oneOf(buttonPlaces, from?.buttons, DEFAULT.buttons),
      sets: {
        "1": readSet("1", sets?.["1"]),
        "2": readSet("2", sets?.["2"]),
        "3": readSet("3", sets?.["3"]),
      },
    }
  } catch {
    return DEFAULT
  }
}

export function useSidebarRows() {
  const [rows, setRows] = React.useState<SidebarRows>(() => {
    try {
      return readRows(localStorage.getItem(ROWS_KEY))
    } catch {
      return DEFAULT
    }
  })
  const change = React.useCallback((next: SidebarRows) => {
    setRows(next)
    try {
      localStorage.setItem(ROWS_KEY, JSON.stringify(next))
    } catch {
      // No storage: the choice lasts until a reload.
    }
  }, [])
  return [rows, change] as const
}

/** The keys kept on this device under `key`, each once, in their order. */
export function readKeys(key: string): readonly string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(key) ?? "[]")
    if (!Array.isArray(kept)) return []
    return [
      ...new Set(
        kept.filter((each): each is string => typeof each === "string"),
      ),
    ]
  } catch {
    return []
  }
}

/** Keeps `keys` on this device. With no storage, they last until a reload. */
export function writeKeys(key: string, keys: readonly string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(keys))
  } catch {
    // No storage.
  }
}

/** The key of the pinned threads of this device, in the order of the pins. */
const PINS_KEY = "tiller:sidebar-pins"
/** The most pins that the device keeps: the oldest one goes first. */
const PINS_MAX = 200

const pinStore = (() => {
  const listeners = new Set<() => void>()
  let pins: readonly string[] | null = null
  const read = () => (pins ??= readKeys(PINS_KEY))
  return {
    read,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    toggle(id: string) {
      const before = read()
      pins = before.includes(id)
        ? before.filter((other) => other !== id)
        : [...before, id].slice(-PINS_MAX)
      writeKeys(PINS_KEY, pins)
      for (const each of listeners) each()
    },
  }
})()

/** Pins the thread on this device, or takes its pin away. */
export const togglePin = pinStore.toggle

/** The ids of the pinned threads. The list and the row menu read one set. */
export function usePins(): readonly string[] {
  return React.useSyncExternalStore(
    pinStore.subscribe,
    pinStore.read,
    pinStore.read,
  )
}
