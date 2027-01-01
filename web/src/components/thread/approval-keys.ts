// When an approval card takes an answer.
//
// The keys of the approval card (desktop shell spec 5.16): ⌘↵ approves once
// and ⌘⌫ denies. A key must never answer a card that the owner did not read,
// so a press does only what a click on the button would do now, and only on a
// card that stood in view for `SETTLE_MS`. The buttons stick to the end of the
// card while its text scrolls, so ⌘↵ also needs the start of what it approves.
import * as React from "react"

import { useFieldEmpty } from "./thread-actions"
import { matchesKey } from "@/lib/keys"
import { keysGoTo, useDrawer } from "@/lib/review-drawer"
import { isLinkTarget, isTextTarget, openLayer } from "@/lib/shortcut"

/**
 * How long a card stands before its keys work. Firefox holds the buttons of
 * its own prompts for the same time (`security.dialog_enable_delay`).
 */
export const SETTLE_MS = 1000

/**
 * How long a card stands before a click on it allows anything. A card can take
 * the place of another one under the pointer. A deny counts at once.
 */
export const ALLOW_DELAY_MS = 500

/**
 * When the page first showed each card, by its mark. It outlives the card, so
 * a card that comes back into view takes a click at once.
 */
const firstShown = new Map<string, number>()

/** Whether a click at the time `at` allows, on a card shown since `shown`. */
export function allowCounts(shown: number | undefined, at: number): boolean {
  return shown !== undefined && at - shown >= ALLOW_DELAY_MS
}

/**
 * Says for a click on an answer that allows if it counts. `mark` names the
 * card and its content.
 */
export function useAllowDelay(
  mark: string,
): (click: React.MouseEvent) => boolean {
  React.useLayoutEffect(() => {
    if (firstShown.has(mark)) return
    // A hidden page draws no frame, so the time starts when the owner is back.
    const frame = requestAnimationFrame(() => {
      firstShown.set(mark, performance.now())
    })
    return () => cancelAnimationFrame(frame)
  }, [mark])
  return (click) => allowCounts(firstShown.get(mark), click.timeStamp)
}

/** How often the card looks if it still shows. */
const LOOK_MS = 100

/**
 * A longer time between two looks: the page was hidden or stood still, and
 * nobody knows what showed.
 */
const GAP_MS = 500

/** What stood in view at the last look, and since when. */
export type Watch = { mark: string | null; since: number; at: number }

/**
 * The watch after a look at the time `at`. `mark` names the card and its
 * content, or is null while the keys must rest. The time starts again for
 * another mark and after a gap.
 */
export function look(last: Watch, mark: string | null, at: number): Watch {
  const same = last.mark === mark && at - last.at <= GAP_MS
  return { mark, since: same ? last.since : at, at }
}

export type KeyPress = {
  /** The time of the press itself, not of its handler. */
  at: number
  repeat: boolean
  /** An input method has the key. */
  composing: boolean
  /**
   * Where the focus is. `text` is each text field except the composer, and
   * `link` each link except the row of the open thread.
   */
  focus: "card" | "composer" | "text" | "link" | "page"
  /** The start of what the key answers for is in view. A deny needs none. */
  seen: boolean
}

/**
 * What a press of ⌘↵ or ⌘⌫ does. `answer` presses the button. `stop` does
 * nothing, and no other part gets the press. `pass` leaves it to the page.
 */
export function pressDoes(
  press: KeyPress,
  watch: Watch,
): "answer" | "stop" | "pass" {
  if (press.composing || press.focus === "text") return "pass"
  // The browser opens the link in a new tab.
  if (press.focus === "link") return "pass"
  // On a button of the card, the browser would press that button, and it can
  // be the one that gives a lasting grant.
  if (watch.mark === null) return press.focus === "card" ? "stop" : "pass"
  if (!press.seen || press.repeat || press.at - watch.since < SETTLE_MS)
    return "stop"
  return "answer"
}

/** Whether a click in the middle of the button would press it now. */
function takesClick(button: HTMLButtonElement): boolean {
  if (button.disabled || button.closest("[inert]") !== null) return false
  const { left, top, width, height } = button.getBoundingClientRect()
  const hit = document.elementFromPoint(left + width / 2, top + height / 2)
  return button.contains(hit)
}

/** The place of the first text that fits `start`, or null when none does. */
function placeOf(element: HTMLElement, start: RegExp): DOMRect | null {
  let from = element.textContent.search(start)
  if (from < 0) return null
  const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
    const { length } = node.textContent ?? ""
    if (from < length) {
      const range = document.createRange()
      range.setStart(node, from)
      range.setEnd(node, from + 1)
      return range.getBoundingClientRect()
    }
    from -= length
  }
  return null
}

/**
 * What a card asks to approve: its element, and the text in it that must be
 * in view. The first pattern that fits gives the place.
 */
export type Subject = {
  ref: React.RefObject<HTMLElement | null>
  starts: readonly RegExp[]
}

/** Whether the start of the subject shows, over the buttons and their fade. */
function startShows({ ref, starts }: Subject, row: HTMLElement | null) {
  const element = ref.current
  if (element === null || row === null) return false
  let place: DOMRect | null = null
  for (const start of starts) place ??= placeOf(element, start)
  if (place === null || place.height === 0) return false
  const { left, top, bottom, width } = place
  // The fade takes no pointer, so the hit test looks through it.
  const fade = getComputedStyle(row, "::before")
  const faded = fade.opacity === "0" ? 0 : Number.parseFloat(fade.height) || 0
  if (bottom > row.getBoundingClientRect().top - faded) return false
  return [top + 1, bottom - 1].every((y) =>
    element.contains(document.elementFromPoint(left + width / 2, y)),
  )
}

/**
 * Binds the keys of an open approval card. `mark` names the card and its
 * content. Gives, for each key, true while a press would answer the card, and
 * `off` while the review beside the chat has the keys.
 */
export function useApprovalKeys({
  mark,
  on,
  composer,
  card,
  approve,
  deny,
  subject,
  actions,
}: {
  mark: string
  on: boolean
  /** The field of the composer. */
  composer: React.RefObject<HTMLElement | null> | undefined
  card: React.RefObject<HTMLElement | null>
  approve: React.RefObject<HTMLButtonElement | null>
  deny: React.RefObject<HTMLButtonElement | null>
  subject: Subject
  /** The row of the buttons, which covers the end of the text. */
  actions: React.RefObject<HTMLElement | null>
}): { approve: boolean; deny: boolean; off: boolean } {
  const empty = useFieldEmpty()
  const off = useDrawer(() => keysGoTo() === "review")
  const [approves, setApproves] = React.useState(false)
  const [denies, setDenies] = React.useState(false)
  const { ref: subjectRef, starts } = subject
  React.useLayoutEffect(() => {
    if (!on) return
    const none: Watch = { mark: null, since: 0, at: 0 }
    // The time of ⌘↵ starts again when the subject comes into view.
    const watch = { approve: none, deny: none }
    let seen = false
    const now = () => {
      const buttons = [approve.current, deny.current].filter((b) => b !== null)
      const shows =
        empty &&
        buttons.length > 0 &&
        document.visibilityState === "visible" &&
        document.querySelector(openLayer) === null &&
        buttons.every(takesClick)
      const at = performance.now()
      seen = startShows({ ref: subjectRef, starts }, actions.current)
      watch.deny = look(watch.deny, shows ? mark : null, at)
      watch.approve = look(
        watch.approve,
        shows ? `${mark} ${seen ? "seen" : "hidden"}` : null,
        at,
      )
      const stood = (one: Watch) => shows && at - one.since >= SETTLE_MS
      setApproves(seen && stood(watch.approve))
      setDenies(stood(watch.deny))
    }
    // A window that comes to the front can show a card that came behind it.
    const rest = () => {
      watch.approve = none
      watch.deny = none
      now()
    }
    const onKey = (event: KeyboardEvent) => {
      const key = matchesKey(event, "approve")
        ? "approve"
        : matchesKey(event, "deny")
          ? "deny"
          : null
      if (key === null || event.defaultPrevented) return
      // A press for the review beside the chat approves nothing.
      if (keysGoTo() === "review") return
      now()
      const target = event.target instanceof Node ? event.target : null
      const does = pressDoes(
        {
          at: event.timeStamp,
          repeat: event.repeat,
          composing: event.isComposing || event.keyCode === 229,
          focus:
            composer?.current?.contains(target) === true
              ? "composer"
              : isTextTarget(target)
                ? "text"
                : isLinkTarget(target)
                  ? "link"
                  : card.current?.contains(target) === true
                    ? "card"
                    : "page",
          seen: key === "deny" || seen,
        },
        watch[key],
      )
      if (does === "pass") return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (does === "answer")
        (key === "approve" ? approve : deny).current?.click()
    }
    now()
    const timer = setInterval(now, LOOK_MS)
    window.addEventListener("focus", rest)
    // Before each other part of the page: the field and the card's buttons.
    window.addEventListener("keydown", onKey, { capture: true })
    return () => {
      clearInterval(timer)
      window.removeEventListener("focus", rest)
      window.removeEventListener("keydown", onKey, { capture: true })
    }
  }, [
    mark,
    on,
    empty,
    composer,
    card,
    approve,
    deny,
    subjectRef,
    starts,
    actions,
  ])
  return { approve: on && approves, deny: on && denies, off }
}
