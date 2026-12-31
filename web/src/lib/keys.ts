// The key table of the app (desktop shell spec 5.16): one row per key. The
// shell binds the keys from it, and the menus, the key list (⌘/) and the
// palette read it. A later task adds its own rows here; it does not bind a
// key anywhere else. The main process cannot import this file, so the shell
// sends it the menu keys (`menuKeys`, through `setMenuKeys`).

import { shell } from "./shell"

import type { MenuCommand, MenuKeys } from "../../../desktop/contract"

export const isMac =
  typeof navigator !== "undefined" &&
  /mac|iphone|ipad/i.test(navigator.platform)

/** Where a key works. The key list groups the rows by it. */
export type KeyPlace =
  | "anywhere"
  | "thread"
  | "review"
  | "full-list"
  | "palette"

/**
 * A key: `mod` is ⌘ on a Mac and Ctrl elsewhere. A key with no modifier is
 * a one-key key: it works only outside a text field and with no open layer
 * (`shortcutKey` of `./shortcut`).
 */
export type KeyChord = {
  /** `KeyboardEvent.key` in lower case, such as `k` or `,`. */
  key: string
  mod?: boolean
  /** The Control key on every system, also on a Mac, as ⌃` of VS Code. */
  ctrl?: boolean
  shift?: boolean
  alt?: boolean
}

export type KeyRow = {
  id: string
  chord: KeyChord
  /** More keys that do the same, such as j for ↓ in the full list. */
  also?: readonly KeyChord[]
  /** What the key does, as the key list and a menu name it. */
  action: string
  places: readonly KeyPlace[]
  /** The command of the menu item of the main process with this key. */
  menu?: MenuCommand
  /** Only the browser app binds it: the shell has a menu key in its place. */
  browserOnly?: boolean
  /** Only the shell binds it: the browser has its own key for it. */
  shellOnly?: boolean
}

/** The rows, in the order of the key list. */
export const keyTable = [
  {
    id: "palette",
    chord: { key: "k", mod: true },
    action: "Open the palette",
    places: ["anywhere"],
  },
  {
    id: "new-thread",
    chord: { key: "n", mod: true },
    action: "New thread",
    places: ["anywhere"],
    menu: "new-thread",
  },
  // A browser keeps ⌘N for a new window, so the browser app keeps the N of
  // the app shape spec too. The shell binds ⌘N only. In the chat of a thread
  // a letter goes to the field, so N types there.
  {
    id: "new-thread-key",
    chord: { key: "n" },
    action: "New thread, outside the chat of a thread",
    places: ["anywhere"],
    browserOnly: true,
  },
  // A thread with no folder (no-folder threads spec 4.1). Codex and T3
  // Code have a chat with no project too, and T3 Code puts it on ⌥⌘N.
  {
    id: "new-thread-no-folder",
    chord: { key: "n", mod: true, alt: true },
    action: "New thread with no project",
    places: ["anywhere"],
    menu: "new-thread-no-folder",
  },
  {
    id: "settings",
    chord: { key: ",", mod: true },
    action: "Open Settings",
    places: ["anywhere"],
    menu: "settings",
  },
  {
    id: "sidebar",
    chord: { key: "b", mod: true },
    action: "Hide or show the sidebar",
    places: ["anywhere"],
    menu: "sidebar",
  },
  {
    id: "full-list",
    chord: { key: "l", mod: true, shift: true },
    action: "Show or hide the full list",
    places: ["anywhere"],
    menu: "full-list",
  },
  {
    id: "next-thread",
    chord: { key: "]", mod: true, shift: true },
    action: "Next thread in the list",
    places: ["anywhere"],
    menu: "next-thread",
  },
  {
    id: "previous-thread",
    chord: { key: "[", mod: true, shift: true },
    action: "Previous thread in the list",
    places: ["anywhere"],
    menu: "previous-thread",
  },
  // The browser has its own back and forward on these keys.
  {
    id: "back",
    chord: { key: "[", mod: true },
    action: "Back",
    places: ["anywhere"],
    menu: "back",
    shellOnly: true,
  },
  {
    id: "forward",
    chord: { key: "]", mod: true },
    action: "Forward",
    places: ["anywhere"],
    menu: "forward",
    shellOnly: true,
  },
  {
    id: "needs-you",
    chord: { key: "a", mod: true, alt: true },
    action: "Show the “Needs you” filter",
    places: ["anywhere"],
    menu: "needs-you",
  },
  // Beside ⌘⌥A, as its row is beside Needs you (automations spec 5.15).
  {
    id: "automations",
    chord: { key: "s", mod: true, alt: true },
    action: "Open Automations",
    places: ["anywhere"],
    menu: "automations",
  },
  {
    id: "key-list",
    chord: { key: "/", mod: true },
    action: "Show the list of keys",
    places: ["anywhere"],
    menu: "key-list",
  },
  {
    id: "escape",
    chord: { key: "escape" },
    action: "Close the top layer",
    places: ["anywhere"],
  },
  // Only a thread with child threads has more than one view (thread family
  // spec 5.7). In the chat a letter goes to the field, so V types there.
  {
    id: "thread-view-next",
    chord: { key: "v" },
    action: "Next view of the thread, from Tree or Timeline",
    places: ["thread"],
  },
  // The review of the changes (review screen spec 3.8). Claude Code desktop
  // has this chord for its diff pane. The shell binds it and Escape, and the
  // review binds the others.
  {
    id: "review",
    chord: { key: "d", mod: true, shift: true },
    action: "Open or close the review of the changes",
    places: ["thread", "review"],
  },
  // A chord, not a letter: it works from the field of the chat too.
  {
    id: "review-expand",
    chord: { key: "e", mod: true, shift: true },
    action: "Expand or collapse the review of the changes",
    places: ["thread", "review"],
  },
  {
    id: "review-next-file",
    chord: { key: "j" },
    action: "Next open file",
    places: ["review"],
  },
  {
    id: "review-previous-file",
    chord: { key: "k" },
    action: "Previous open file",
    places: ["review"],
  },
  {
    id: "review-viewed",
    chord: { key: "v" },
    action: "Mark the file as viewed, or take the mark off",
    places: ["review"],
  },
  {
    id: "review-fold",
    chord: { key: "x" },
    action: "Fold or open the file",
    places: ["review"],
  },
  {
    id: "review-filter",
    chord: { key: "t" },
    action: "Filter the files",
    places: ["review"],
  },
  {
    id: "review-rail",
    chord: { key: "f" },
    action: "Show or hide the files",
    places: ["review"],
  },
  // The field of a thread binds it while a turn runs that takes a message:
  // there, Enter sends the message into the turn.
  {
    id: "queue-message",
    chord: { key: "enter", mod: true },
    action: "Queue the message for the next turn",
    places: ["thread"],
  },
  // The field of a thread binds it. An open layer takes its Esc first.
  {
    id: "stop-turn",
    chord: { key: "escape" },
    action: "Stop the turn, from the field",
    places: ["thread"],
  },
  // The approval card binds them while the field is empty
  // (`thread/approval-keys`). With a draft, ⌘↵ queues it and ⌘⌫ edits it.
  {
    id: "approve",
    chord: { key: "enter", mod: true },
    action: "Approve once, with an empty field",
    places: ["thread"],
  },
  {
    id: "deny",
    chord: { key: "backspace", mod: true },
    action: "Deny, with an empty field",
    places: ["thread"],
  },
  // Linear, Notion and Gmail take back the act of an Undo toast with ⌘Z.
  // `Toaster` binds it while such a toast shows.
  {
    id: "undo-toast",
    chord: { key: "z", mod: true },
    action: "Undo, while a toast offers it",
    places: ["anywhere"],
  },
  // A letter in an open thread goes to its field, so the open thread has
  // chords. The shell binds them. ⌘⌥S is Automations.
  {
    id: "thread-settle",
    chord: { key: "e", mod: true, alt: true },
    action: "Settle the thread",
    places: ["thread", "review"],
  },
  {
    id: "thread-unsettle",
    chord: { key: "e", mod: true, alt: true },
    action: "Un-settle a settled thread",
    places: ["thread", "review"],
  },
  {
    id: "thread-snooze",
    chord: { key: "z", mod: true, alt: true },
    action: "Snooze until tomorrow",
    places: ["thread", "review"],
  },
  {
    id: "thread-wake",
    chord: { key: "z", mod: true, alt: true },
    action: "Wake a snoozed thread",
    places: ["thread", "review"],
  },
  // The full list (desktop shell issue 06): `useFullListKeys` binds them.
  {
    id: "snooze",
    chord: { key: "s" },
    action: "Snooze until tomorrow",
    places: ["full-list"],
  },
  // One key for both ways: S wakes a snoozed thread.
  {
    id: "wake",
    chord: { key: "s" },
    action: "Wake a snoozed thread",
    places: ["full-list"],
  },
  // One key for both ways: E settles a thread, and takes a settled one back.
  {
    id: "settle",
    chord: { key: "e" },
    action: "Settle the thread",
    places: ["full-list"],
  },
  {
    id: "unsettle",
    chord: { key: "e" },
    action: "Un-settle a settled thread",
    places: ["full-list"],
  },
  // "Open in" of the thread view (desktop shell issue 17): the split button
  // binds it. A browser has no way to start an editor.
  {
    id: "open-in-editor",
    chord: { key: "o", mod: true },
    action: "Open the folder in the editor",
    places: ["thread"],
    shellOnly: true,
  },
  {
    id: "review-send",
    chord: { key: "enter", mod: true },
    action: "Send the notes of the review",
    places: ["thread"],
  },
  // The terminal drawer of a thread of this Mac (thread screens issue 17).
  // VS Code, Cursor and Zed use ⌃` on a Mac too. The browser has no drawer.
  {
    id: "terminal",
    chord: { key: "`", ctrl: true },
    action: "Show or hide the terminal",
    places: ["thread"],
    menu: "terminal",
    shellOnly: true,
  },
  {
    id: "list-up",
    chord: { key: "arrowup" },
    also: [{ key: "k" }],
    action: "Move the mark up",
    places: ["full-list"],
  },
  {
    id: "list-down",
    chord: { key: "arrowdown" },
    also: [{ key: "j" }],
    action: "Move the mark down",
    places: ["full-list"],
  },
  {
    id: "list-open",
    chord: { key: "enter" },
    action: "Open the marked row",
    places: ["full-list"],
  },
  // The palette (issue 08). Base UI moves the mark and opens the item: these
  // rows name the keys for the key list.
  {
    id: "palette-up",
    chord: { key: "arrowup" },
    action: "Move the mark up",
    places: ["palette"],
  },
  {
    id: "palette-down",
    chord: { key: "arrowdown" },
    action: "Move the mark down",
    places: ["palette"],
  },
  {
    id: "palette-open",
    chord: { key: "enter" },
    action: "Open the marked row",
    places: ["palette"],
  },
  {
    id: "palette-close",
    chord: { key: "escape" },
    action: "Close the palette",
    places: ["palette"],
  },
] as const satisfies readonly KeyRow[]

export type KeyId = (typeof keyTable)[number]["id"]

/** The row of a key. */
export function keyRow(id: KeyId): KeyRow {
  const row = keyTable.find((r) => r.id === id)
  if (row === undefined) throw new Error(`No key ${id}.`)
  return row
}

/** The key of New thread here: a browser keeps ⌘N for its own window. */
export const newThreadKey: KeyId = shell ? "new-thread" : "new-thread-key"

const NAMES: Record<string, string> = {
  ",": ",",
  "[": "[",
  "]": "]",
  "/": "/",
  arrowup: "↑",
  arrowdown: "↓",
  enter: "↵",
  backspace: "⌫",
  escape: "Esc",
}

/** The key as the app shows it: "⌘K" on a Mac, "Ctrl K" elsewhere. */
export function keyLabel(chord: KeyChord): string {
  const name = NAMES[chord.key] ?? chord.key.toUpperCase()
  if (isMac) {
    return `${chord.ctrl === true ? "⌃" : ""}${chord.mod === true ? "⌘" : ""}${chord.alt === true ? "⌥" : ""}${chord.shift === true ? "⇧" : ""}${name}`
  }
  return [
    chord.mod === true || chord.ctrl === true ? "Ctrl" : null,
    chord.alt === true ? "Alt" : null,
    chord.shift === true ? "Shift" : null,
    name,
  ]
    .filter((part) => part !== null)
    .join(" ")
}

/** The key as `aria-keyshortcuts` names it: "Meta+K". */
export function keyAria(chord: KeyChord): string {
  return [
    chord.ctrl === true ? "Control" : null,
    chord.mod === true ? (isMac ? "Meta" : "Control") : null,
    chord.alt === true ? "Alt" : null,
    chord.shift === true ? "Shift" : null,
    chord.key.toUpperCase(),
  ]
    .filter((part) => part !== null)
    .join("+")
}

/** The letters of the physical keys in the keyboard layout, by `code`. */
type LayoutMap = { get(code: string): string | undefined }

/** The layout of the keyboard, once the browser gives it, or null. */
let layout: LayoutMap | null = null

/**
 * Reads the keyboard layout (Chromium has `navigator.keyboard`; Safari and
 * Firefox do not), and again when it changes.
 */
function readLayout() {
  if (typeof navigator === "undefined") return
  const keyboard = (
    navigator as Navigator & {
      keyboard?: Partial<EventTarget> & {
        getLayoutMap?: () => Promise<LayoutMap>
      }
    }
  ).keyboard
  const getLayoutMap = keyboard?.getLayoutMap?.bind(keyboard)
  if (getLayoutMap === undefined) return
  const read = () => {
    getLayoutMap()
      .then((map) => {
        layout = map
      })
      .catch(() => undefined)
  }
  read()
  // Not every browser with the map tells of a new layout.
  if (typeof keyboard?.addEventListener === "function") {
    keyboard.addEventListener("layoutchange", read)
  }
}
readLayout()

type ChordEvent = Pick<KeyboardEvent, "key" | "code"> & {
  getModifierState?: (key: string) => boolean
}

/**
 * The key of a press as a chord names it, or null for a press that is no
 * chord. ⌥ with a letter types another character on a Mac (⌥A gives "å"),
 * so a chord with ⌥ takes the letter of the physical key from the layout:
 * on a French Mac the A key has the code `KeyQ`. AltGr types a character
 * off the Mac (AltGr+A gives "ą" in Polish), and is no chord.
 */
export function chordKeyOf(
  event: ChordEvent,
  alt: boolean,
  map: LayoutMap | null = layout,
): string | null {
  const key = event.key.toLowerCase()
  if (!alt) return key
  if (event.getModifierState?.("AltGraph") === true) return null
  if (/^[a-z]$/.test(key)) return key
  const letter = map?.get(event.code)?.toLowerCase()
  if (letter !== undefined && /^[a-z]$/.test(letter)) return letter
  if (map === null && /^Key[A-Z]$/.test(event.code)) {
    return event.code.slice(3).toLowerCase()
  }
  return key
}

/**
 * The physical key of a chord key. With ⌥ or ⇧ held, `event.key` is
 * another letter (⌥A gives "å" on a Mac, ⇧] gives "}"), so a chord with
 * them matches the physical key too.
 */
const CODES: Record<string, string> = {
  ",": "Comma",
  ".": "Period",
  "/": "Slash",
  "[": "BracketLeft",
  "]": "BracketRight",
}

function codeOf(key: string): string | null {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`
  if (/^[0-9]$/.test(key)) return `Digit${key}`
  return CODES[key] ?? null
}

/**
 * True when a key press is the chord. A chord with a modifier works from a
 * text field too. A one-key chord needs the caller to check `shortcutKey`.
 */
export function matchesChord(event: KeyboardEvent, chord: KeyChord): boolean {
  // AltGr types a character off the Mac: it is no chord with ⌥.
  if (chord.alt === true && event.getModifierState?.("AltGraph") === true) {
    return false
  }
  const altLetter = chord.alt === true && /^[a-z]$/.test(chord.key)
  const changed = chord.alt === true || chord.shift === true
  const same =
    event.key.toLowerCase() === chord.key ||
    (altLetter && chordKeyOf(event, true) === chord.key) ||
    (changed && !altLetter && event.code === codeOf(chord.key))
  if (!same) return false
  const mod = isMac
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey
  const plain = !event.metaKey && !event.ctrlKey
  const ctrl = event.ctrlKey && !event.metaKey
  return (
    (chord.ctrl === true ? ctrl : chord.mod === true ? mod : plain) &&
    event.shiftKey === (chord.shift === true) &&
    event.altKey === (chord.alt === true)
  )
}

/** True when a key press is the key of a row, or one of its other keys. */
export function matchesKey(event: KeyboardEvent, id: KeyId): boolean {
  const row = keyRow(id)
  return [row.chord, ...(row.also ?? [])].some((chord) =>
    matchesChord(event, chord),
  )
}

/** True when a one-key key (from `shortcutKey`) is a key of the row. */
export function isKey(key: string | null, id: KeyId): boolean {
  if (key === null) return false
  const row = keyRow(id)
  return [row.chord, ...(row.also ?? [])].some(
    (chord) =>
      chord.key === key &&
      chord.mod !== true &&
      chord.alt !== true &&
      chord.shift !== true,
  )
}

const ACCELERATOR_NAMES: Record<string, string> = {
  arrowup: "Up",
  arrowdown: "Down",
  enter: "Enter",
  escape: "Escape",
}

/** The chord as an Electron accelerator: "CmdOrCtrl+Shift+L". */
export function accelerator(chord: KeyChord): string {
  return [
    chord.ctrl === true ? "Ctrl" : null,
    chord.mod === true ? "CmdOrCtrl" : null,
    chord.alt === true ? "Alt" : null,
    chord.shift === true ? "Shift" : null,
    ACCELERATOR_NAMES[chord.key] ?? chord.key.toUpperCase(),
  ]
    .filter((part) => part !== null)
    .join("+")
}

/** The key of each menu command, for the menus of the main process. */
export function menuKeys(): MenuKeys {
  const keys: MenuKeys = {}
  for (const row of keyTable as readonly KeyRow[]) {
    if (row.menu !== undefined) keys[row.menu] = accelerator(row.chord)
  }
  return keys
}
