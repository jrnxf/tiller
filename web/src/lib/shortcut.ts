// The checks of a one-key shortcut, such as N for a new run and F for the
// filter menu of the feed, and the two-key chord G then D.

/** True when a key press belongs to a field, so it is text and not a command. */
export function isTextTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  )
}

/**
 * The mark of a popup that takes no keys, such as the "Add note" button by a
 * selection: the role is dialog, but the page keeps its keys.
 */
export const KEYLESS = "data-keyless"

/**
 * The mark of a link to the page that already shows, on the row of the open
 * thread. A click on the row leaves the focus there, so a key of the page works
 * on it as if nothing had the focus.
 */
export const OPEN_ROW = "data-open-row"

/** True in a link to another page, where the browser has keys of its own. */
export function isLinkTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  const link = target.closest("a[href]")
  return link !== null && !link.hasAttribute(OPEN_ROW)
}

/**
 * A dialog, a sheet, a menu or a list that takes the keys while it is open.
 * A toast has the role dialog or alertdialog too, but it does not take the
 * keys.
 */
export const openLayer = `[role=dialog]:not([data-slot=toast],[${KEYLESS}]),[role=alertdialog]:not([data-slot=toast]),[role=menu],[role=listbox]`

/**
 * The key of a plain key press that is a shortcut, in lower case: no
 * modifier, not from a field, and no open layer takes the keys. Else null.
 */
export function shortcutKey(event: KeyboardEvent): string | null {
  if (event.defaultPrevented || event.repeat) return null
  if (event.metaKey || event.ctrlKey || event.altKey) return null
  if (isTextTarget(event.target)) return null
  if (document.querySelector(openLayer) !== null) return null
  return event.key.toLowerCase()
}

/** The time of the second key of a chord after the first (app shape spec 6.8). */
export const chordMs = 1000

/**
 * Follows a two-key chord, such as G then D. Give it each key press, with the
 * key from `shortcutKey` (null for a press that is no shortcut) and the time
 * of the press in milliseconds. The first key alone does nothing. Any other
 * press cancels the chord, and that key keeps its own meaning.
 */
export function chord(first: string, second: string, withinMs = chordMs) {
  let since: number | null = null
  return {
    /** True when this press ends the chord. */
    press(key: string | null, at: number): boolean {
      const started = since
      since = key === first ? at : null
      return key === second && started !== null && at - started <= withinMs
    },
  }
}
