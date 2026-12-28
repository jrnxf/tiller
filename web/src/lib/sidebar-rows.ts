// The rows that a person builds for the sidebar (thread sections spec 4.11):
// the place of each field, the groups of the list, and the form of a thread
// that needs the owner. The device keeps them.
import * as React from "react"

/** The facts that a row can show. The title and the state always show. */
export const rowFields = [
  { id: "pull-request", label: "Pull request" },
  { id: "time", label: "Time" },
  { id: "computer", label: "Computer" },
  { id: "agent", label: "Agent" },
  { id: "changes", label: "Changes" },
  { id: "branch", label: "Branch" },
  { id: "latest", label: "Latest activity" },
] as const

export type RowField = (typeof rowFields)[number]["id"]

/** Where a field shows: a line of the row, or only the card on hover. */
export const fieldPlaces = [
  { id: "line-1", label: "Line 1" },
  { id: "line-2", label: "Line 2" },
  { id: "hover", label: "Hover" },
] as const

export type FieldPlace = (typeof fieldPlaces)[number]["id"]

export type RowPlaces = Readonly<Record<RowField, FieldPlace>>

/** A long text has no small form, so it never shows beside the title. */
export function fits(field: RowField, place: FieldPlace): boolean {
  return field !== "latest" || place !== "line-1"
}

export const rowPresets = [
  {
    id: "clean",
    label: "Clean",
    places: {
      "pull-request": "line-1",
      time: "line-1",
      computer: "line-1",
      agent: "hover",
      changes: "hover",
      branch: "hover",
      latest: "hover",
    },
  },
  {
    id: "live",
    label: "Live",
    places: {
      "pull-request": "line-2",
      time: "line-1",
      computer: "line-1",
      agent: "hover",
      changes: "hover",
      branch: "hover",
      latest: "line-2",
    },
  },
  {
    id: "detailed",
    label: "Detailed",
    places: {
      "pull-request": "line-2",
      time: "line-1",
      computer: "line-2",
      agent: "line-1",
      changes: "line-2",
      branch: "line-2",
      latest: "hover",
    },
  },
] as const satisfies readonly {
  id: string
  label: string
  places: RowPlaces
}[]

/** The preset with these places, or null for a row of the owner's own. */
export function presetOf(places: RowPlaces): string | null {
  return (
    rowPresets.find((preset) =>
      rowFields.every(({ id }) => preset.places[id] === places[id]),
    )?.id ?? null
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

export type SidebarRows = {
  groupBy: Grouping
  needsYou: NeedsForm
  places: RowPlaces
}

const DEFAULT: SidebarRows = {
  groupBy: "project",
  needsYou: "rows",
  places: rowPresets[0].places,
}

const ROWS_KEY = "tiller:sidebar-rows"

const known = <T>(values: readonly T[], value: unknown, fallback: T): T =>
  values.find((each) => each === value) ?? fallback

/** The kept choice. A part that this app does not know gives its default. */
function readRows(text: string | null): SidebarRows {
  try {
    const kept: unknown = JSON.parse(text ?? "{}")
    const from = kept as Partial<Record<keyof SidebarRows, unknown>> | null
    const places = (from?.places ?? {}) as Record<string, unknown>
    return {
      groupBy: known(
        groupings.map(({ value }) => value),
        from?.groupBy,
        DEFAULT.groupBy,
      ),
      needsYou: known(
        needsForms.map(({ value }) => value),
        from?.needsYou,
        DEFAULT.needsYou,
      ),
      places: Object.fromEntries(
        rowFields.map(({ id }) => [
          id,
          known(
            fieldPlaces
              .map((place) => place.id)
              .filter((place) => fits(id, place)),
            places[id],
            DEFAULT.places[id],
          ),
        ]),
      ) as Record<RowField, FieldPlace>,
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
