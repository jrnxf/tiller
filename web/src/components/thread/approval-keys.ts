// The keys of the approval card (desktop shell spec 5.16): ⌘↵ approves once
// and ⌘⌫ denies. A key must never answer a card that the owner did not read,
// so a press does only what a click on the button would do now, and only on a
// card that stood in view for `SETTLE_MS`.
import * as React from "react"

import { useFieldEmpty } from "./thread-actions"
import { matchesKey } from "@/lib/keys"
import { isTextTarget, openLayer } from "@/lib/shortcut"

/**
 * How long a card stands before its keys work. Firefox holds the buttons of
 * its own prompts for the same time (`security.dialog_enable_delay`).
 */
export const SETTLE_MS = 1000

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
  /** Where the focus is. `text` is each text field except the composer. */
  focus: "card" | "composer" | "text" | "page"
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
  // On a button of the card, the browser would press that button, and it can
  // be the one that gives a lasting grant.
  if (watch.mark === null) return press.focus === "card" ? "stop" : "pass"
  if (press.repeat || press.at - watch.since < SETTLE_MS) return "stop"
  return "answer"
}

/** Whether a click in the middle of the button would press it now. */
function takesClick(button: HTMLButtonElement): boolean {
  if (button.disabled || button.closest("[inert]") !== null) return false
  const { left, top, width, height } = button.getBoundingClientRect()
  const hit = document.elementFromPoint(left + width / 2, top + height / 2)
  return button.contains(hit)
}

/**
 * Binds the keys of an open approval card. `mark` names the card and its
 * content. Gives true while a press would answer the card.
 */
export function useApprovalKeys({
  mark,
  on,
  composer,
  card,
  approve,
  deny,
}: {
  mark: string
  on: boolean
  /** The field of the composer. */
  composer: React.RefObject<HTMLElement | null> | undefined
  card: React.RefObject<HTMLElement | null>
  approve: React.RefObject<HTMLButtonElement | null>
  deny: React.RefObject<HTMLButtonElement | null>
}): boolean {
  const empty = useFieldEmpty()
  const [live, setLive] = React.useState(false)
  const watch = React.useRef<Watch>({ mark: null, since: 0, at: 0 })
  React.useLayoutEffect(() => {
    if (!on) return
    const now = () => {
      const buttons = [approve.current, deny.current].filter((b) => b !== null)
      const shows =
        empty &&
        buttons.length > 0 &&
        document.visibilityState === "visible" &&
        document.querySelector(openLayer) === null &&
        buttons.every(takesClick)
      const at = performance.now()
      watch.current = look(watch.current, shows ? mark : null, at)
      setLive(shows && at - watch.current.since >= SETTLE_MS)
    }
    // A window that comes to the front can show a card that came behind it.
    const rest = () => {
      watch.current = { mark: null, since: 0, at: 0 }
      now()
    }
    const onKey = (event: KeyboardEvent) => {
      const button = matchesKey(event, "approve")
        ? approve.current
        : matchesKey(event, "deny")
          ? deny.current
          : undefined
      if (button === undefined || event.defaultPrevented) return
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
                : card.current?.contains(target) === true
                  ? "card"
                  : "page",
        },
        watch.current,
      )
      if (does === "pass") return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (does === "answer") button?.click()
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
  }, [mark, on, empty, composer, card, approve, deny])
  return on && live
}
