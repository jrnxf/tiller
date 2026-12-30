// The rows that a person builds for the sidebar (thread sections spec 4.11):
// the lines of a row, the place and the form of each field, the groups of the
// list, and the form of a thread that needs the owner. The device keeps them.
import * as React from "react"

import type { ChildSetting } from "@jrnxf/tiller/chat/client"

/**
 * The facts that a row can show. The title, the project and the state always
 * show, so they are not here. `forms` names the small form and the full one,
 * for a field that has two.
 */
export const rowFields = [
  { id: "machine", label: "Machine", forms: ["Icon", "Name"] },
  { id: "agent", label: "Agent", forms: ["Icon", "Name"] },
  { id: "pull-request", label: "Pull request", forms: ["Icon", "Number"] },
  { id: "branch", label: "Branch", forms: ["Icon", "Name"] },
  { id: "changes", label: "Changes", forms: null },
  { id: "latest", label: "Latest activity", forms: null },
  { id: "time", label: "Time", forms: ["Age", "State"] },
] as const

export type RowField = (typeof rowFields)[number]["id"]

/** The lines of a row at the most. */
export const rowLines = ["1", "2", "3"] as const

export type RowLines = (typeof rowLines)[number]

/** A line of a row: the project over the title, or the details under it. */
export type RowLine = "project" | "title" | "details"

/** The end of a line that a field is at. The title takes the left of its line. */
export type RowSide = "left" | "right"

/**
 * The rows that keep fields of their own: one for each number of lines, and
 * the two lines of a row under the header of its project.
 */
export type RowKind = RowLines | "grouped"

/** The lines of each kind of row, from the top. */
export const linesOfKind: Readonly<Record<RowKind, readonly RowLine[]>> = {
  "1": ["title"],
  "2": ["project", "title"],
  "3": ["project", "title", "details"],
  grouped: ["title", "details"],
}

type LineFields = Readonly<Record<RowSide, readonly RowField[]>>

/** The fields of a row in their order, and the ones in their full form. */
export type RowSet = {
  /** A field on no line shows only in the hover card. */
  lines: Readonly<Record<RowLine, LineFields>>
  full: Readonly<Record<RowField, boolean>>
}

/** The sides of a line that take fields. */
export function sidesOf(line: RowLine): readonly RowSide[] {
  return line === "title" ? ["right"] : ["left", "right"]
}

/** The latest activity is a long text, so it needs the left of the details. */
export function fits(field: RowField, line: RowLine, side: RowSide): boolean {
  if (!sidesOf(line).includes(side)) return false
  return field !== "latest" || (line === "details" && side === "left")
}

const NONE: LineFields = { left: [], right: [] }

function fullOf(of: (field: RowField) => boolean): RowSet["full"] {
  return Object.fromEntries(rowFields.map(({ id }) => [id, of(id)])) as Record<
    RowField,
    boolean
  >
}

function rowSet(
  lines: Partial<Record<RowLine, Partial<LineFields>>>,
  full: readonly RowField[],
): RowSet {
  return {
    lines: {
      project: { ...NONE, ...lines.project },
      title: { ...NONE, ...lines.title },
      details: { ...NONE, ...lines.details },
    },
    full: fullOf((field) => full.includes(field)),
  }
}

/** The fields before the owner changes one. Three lines are as in T3 Code. */
export const defaultSets: Readonly<Record<RowKind, RowSet>> = {
  "1": rowSet(
    { title: { right: ["pull-request", "agent", "machine", "time"] } },
    [],
  ),
  "2": rowSet(
    {
      project: { left: ["machine"], right: ["time"] },
      title: { right: ["pull-request", "agent"] },
    },
    ["machine", "time"],
  ),
  "3": rowSet(
    {
      project: { right: ["time"] },
      details: { left: ["machine"], right: ["pull-request", "agent"] },
    },
    ["machine", "time"],
  ),
  grouped: rowSet(
    {
      title: { right: ["agent", "machine", "time"] },
      details: { left: ["latest"], right: ["pull-request"] },
    },
    ["pull-request"],
  ),
}

/** Where a field is in a row. `index` counts the other fields of the side. */
export type FieldPlace = { line: RowLine; side: RowSide; index: number }

const allLines = linesOfKind["3"]

/** The place of a field, or null for one that does not show. */
export function placeOfField(set: RowSet, field: RowField): FieldPlace | null {
  for (const line of allLines) {
    for (const side of sidesOf(line)) {
      const index = set.lines[line][side].indexOf(field)
      if (index !== -1) return { line, side, index }
    }
  }
  return null
}

/** The set with the field at the place, or with no such field for null. */
export function placeField(
  set: RowSet,
  field: RowField,
  place: FieldPlace | null,
): RowSet {
  const side = (line: RowLine, at: RowSide): readonly RowField[] => {
    const others = set.lines[line][at].filter((each) => each !== field)
    return place?.line === line && place.side === at
      ? others.toSpliced(place.index, 0, field)
      : others
  }
  const line = (id: RowLine): LineFields => ({
    left: side(id, "left"),
    right: side(id, "right"),
  })
  return {
    ...set,
    lines: {
      project: line("project"),
      title: line("title"),
      details: line("details"),
    },
  }
}

export function sameSet(a: RowSet, b: RowSet): boolean {
  return (
    rowFields.every(({ id }) => a.full[id] === b.full[id]) &&
    allLines.every((line) =>
      sidesOf(line).every(
        (side) => a.lines[line][side].join() === b.lines[line][side].join(),
      ),
    )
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
  buttons: ButtonPlace
  /** Each kind of row keeps its own fields. */
  sets: Readonly<Record<RowKind, RowSet>>
}

const DEFAULT: SidebarRows = {
  groupBy: "project",
  needsYou: "rows",
  children: "needs",
  indent: "small",
  lines: "2",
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

/** The kind of the rows that the list shows. */
export function kindOf(rows: SidebarRows): RowKind {
  const lines = linesOf(rows)
  return rows.groupBy === "project" && lines === "2" ? "grouped" : lines
}

/** What a row needs to draw itself. */
export type RowLayout = {
  kind: RowKind
  set: RowSet
  buttons: ButtonPlace
}

export function layoutOf(rows: SidebarRows): RowLayout {
  const kind = kindOf(rows)
  return { kind, set: rows.sets[kind], buttons: rows.buttons }
}

/** The rows of the "Needs you" filter: one line, over the line of the owner. */
export const filterLayout: RowLayout = {
  kind: "1",
  set: defaultSets["1"],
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

/** The kept fields of a kind of row: each known field once, where it fits. */
function readSet(kind: RowKind, value: unknown): RowSet {
  const from = value as Kept<RowSet>
  const fallback = defaultSets[kind]
  if (typeof from?.lines !== "object" || from.lines === null) return fallback
  const lines = from.lines as Kept<RowSet["lines"]>
  const full = from.full as Kept<RowSet["full"]>
  const seen = new Set<RowField>()
  const side = (line: RowLine, at: RowSide): readonly RowField[] => {
    if (!linesOfKind[kind].includes(line)) return []
    const kept = (lines?.[line] as Kept<LineFields>)?.[at]
    if (!Array.isArray(kept)) return []
    return kept.flatMap((each: unknown) => {
      const field = rowFields.find(({ id }) => id === each)?.id
      if (field === undefined || seen.has(field) || !fits(field, line, at)) {
        return []
      }
      seen.add(field)
      return [field]
    })
  }
  const line = (id: RowLine): LineFields => ({
    left: side(id, "left"),
    right: side(id, "right"),
  })
  return {
    lines: {
      project: line("project"),
      title: line("title"),
      details: line("details"),
    },
    full: fullOf((id) => known([true, false], full?.[id], fallback.full[id])),
  }
}

/** The kept choice. A part that this app does not know gives its default. */
export function readRows(text: string | null): SidebarRows {
  try {
    const from = JSON.parse(text ?? "{}") as Kept<SidebarRows>
    const sets = (from?.sets ?? {}) as Kept<SidebarRows["sets"]>
    return {
      groupBy: oneOf(groupings, from?.groupBy, DEFAULT.groupBy),
      needsYou: oneOf(needsForms, from?.needsYou, DEFAULT.needsYou),
      children: oneOf(childSettings, from?.children, DEFAULT.children),
      indent: oneOf(indents, from?.indent, DEFAULT.indent),
      lines: known(rowLines, from?.lines, DEFAULT.lines),
      buttons: oneOf(buttonPlaces, from?.buttons, DEFAULT.buttons),
      sets: {
        "1": readSet("1", sets?.["1"]),
        "2": readSet("2", sets?.["2"]),
        "3": readSet("3", sets?.["3"]),
        grouped: readSet("grouped", sets?.grouped),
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
