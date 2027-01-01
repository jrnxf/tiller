import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type RefObject,
} from "react"
import {
  KeyboardController,
  KeyboardEvents,
} from "react-native-keyboard-controller"
import { useReducedMotion } from "react-native-reanimated"

import type { LegendListRef } from "@legendapp/list/react-native"

/** The time of the scroll that shows what came while the keyboard moved. */
const SETTLE_MS = 400
/** A finger that left the list so short ago still moves it. */
const TOUCH_MS = 500
/** A message that waits in the queue adds no row. */
const ROW_MS = 100

/** React Native needs about two frames to put a draw on the screen. */
const QUIET_MS = 50

const SETTLE = { animated: true }

function wait(ms: number) {
  const end = performance.now() + ms
  while (performance.now() < end);
}

/**
 * Closes the keyboard while React draws nothing. Reanimated moves nothing in
 * the time from a draw of React until it is on the screen. When the keyboard
 * starts to close in that time, the text and the box miss its animation and
 * jump. The machine often accepts a message at this moment, so JavaScript
 * waits here on purpose. Scrolls and touches are native and go on.
 */
function closeInQuiet() {
  wait(QUIET_MS)
  void KeyboardController.dismiss()
  wait(QUIET_MS)
}

/**
 * At its end, a thread moves with the keyboard, in one native animation. The
 * scroll with which the list keeps its end in view stops that animation, and
 * the text then jumps by the height of the keyboard. So the list does not
 * follow its end while the keyboard moves, and goes there after it.
 */
export function useKeyboardRide(
  list: RefObject<LegendListRef | null>,
  rows: readonly unknown[],
  isAtEnd: boolean,
) {
  const [ride, setRide] = useState<"still" | "moving" | "settling">("still")
  const isReduced = useReducedMotion()
  const touchedAt = useRef(-Infinity)

  const start = useEffectEvent(() => {
    // A swipe on the list closes the keyboard too, and that swipe leads.
    if (isAtEnd && Date.now() - touchedAt.current > TOUCH_MS) setRide("moving")
  })
  useEffect(() => {
    const end = () => setRide((was) => (was === "moving" ? "settling" : was))
    const events = [
      KeyboardEvents.addListener("keyboardWillShow", () => start()),
      KeyboardEvents.addListener("keyboardWillHide", () => start()),
      KeyboardEvents.addListener("keyboardDidShow", end),
      KeyboardEvents.addListener("keyboardDidHide", end),
    ]
    return () => {
      for (const event of events) event.remove()
    }
  }, [])
  useEffect(() => {
    if (ride !== "settling") return
    void list.current?.scrollToEnd({ animated: !isReduced })
    const timer = setTimeout(() => {
      // When a lot of text came in that scroll, the list ended it short of its
      // end, and does not follow the end now.
      void list.current?.scrollToEnd({ animated: false })
      setRide("still")
    }, SETTLE_MS)
    return () => clearTimeout(timer)
  }, [ride, list, isReduced])

  // The rows at a send. The keyboard goes when the list shows the new one.
  const [sentAt, setSentAt] = useState<readonly unknown[] | null>(null)
  const [leaves, setLeaves] = useState(0)
  const leave = useEffectEvent(() => {
    setSentAt(null)
    void list.current
      ?.scrollToEnd({ animated: !isAtEnd && !isReduced })
      .then(() => {
        if (!KeyboardController.isVisible()) return
        setRide("moving")
        setLeaves((count) => count + 1)
      })
  })
  useEffect(() => {
    if (sentAt === null) return
    const timer = setTimeout(() => leave(), sentAt === rows ? ROW_MS : 0)
    return () => clearTimeout(timer)
  }, [sentAt, rows])
  useEffect(() => {
    if (leaves > 0) requestAnimationFrame(closeInQuiet)
  }, [leaves])

  return {
    /** After a send: goes to the end, and closes the keyboard. */
    showEnd: useCallback(() => setSentAt(rows), [rows]),
    isRiding: ride !== "still",
    /** The props of the list. */
    follow: {
      maintainScrollAtEnd:
        ride === "moving"
          ? false
          : ride === "settling" && !isReduced
            ? SETTLE
            : true,
      onScrollBeginDrag: () => {
        touchedAt.current = Infinity
        setRide("still")
      },
      onScrollEndDrag: () => {
        touchedAt.current = Date.now()
      },
    },
  }
}
