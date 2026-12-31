// The swipe to the left on a row. A short one shows the actions, and a long
// one runs the last of them when the finger lifts. The row follows the finger
// one to one, and a finger can take it back at any time.
import {
  AlarmClock,
  AlarmClockOff,
  CircleCheck,
  Undo2,
} from "lucide-react-native"
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { StyleSheet, useWindowDimensions, View } from "react-native"
import { GestureDetector, useManualGesture } from "react-native-gesture-handler"
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable"
import Animated, {
  Easing,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated"
import { scheduleOnRN } from "react-native-worklets"

import { haptic } from "../ui/haptics"
import { Icon } from "../ui/icon"
import { Press } from "../ui/press"
import { Text } from "../ui/text"
import { color, motion, space } from "../ui/theme"
import { useStage } from "./stage"

import type { LucideIcon } from "lucide-react-native"

import type { CommandId } from "../commands"
import type { ColorName } from "../ui/tokens"

export type SwipeAction = {
  kind: "settle" | "unsettle" | "snooze" | "wake"
  /** An action that asks more first calls `done` with what the owner chose. */
  run: (done: (isGo: boolean) => void) => void
}

export const swipeWords: Record<SwipeAction["kind"], string> = {
  settle: "Settle",
  unsettle: "Un-settle",
  snooze: "Snooze",
  wake: "Wake",
}

const looks: Record<
  SwipeAction["kind"],
  { id: CommandId; icon: LucideIcon; back: ColorName; tone: ColorName }
> = {
  settle: {
    id: "settle-thread",
    icon: CircleCheck,
    back: "primary",
    tone: "onPrimary",
  },
  unsettle: {
    id: "unsettle-thread",
    icon: Undo2,
    back: "primary",
    tone: "onPrimary",
  },
  snooze: { id: "snooze-thread", icon: AlarmClock, back: "fill", tone: "fg" },
  wake: { id: "wake-thread", icon: AlarmClockOff, back: "fill", tone: "fg" },
}

const PILL = 62
const GAP = 10
/** The part of the width after which the swipe acts by itself. */
const FULL = 0.6

const panelWidth = (count: number) =>
  count * PILL + (count - 1) * GAP + space.screen + 2

/** Only these act at the end of a long swipe. A snooze asks for a time. */
const actsAlone = (action: SwipeAction | undefined) =>
  action?.kind === "settle" || action?.kind === "unsettle"

const easeOut = Easing.bezier(...motion.easeOut)
const SWEEP_MS = 220
/** A row that is still here after this time was not taken: it comes back. */
const BACK_MS = 1500

type SwipeRowProps = {
  rowKey: string
  /** The row keeps its place after each action, as in a search. */
  stays: boolean
  /** The row has no work line, so the pills are lower. */
  isShort: boolean
  actions: readonly SwipeAction[]
  children: ReactNode
}

/**
 * The list gives the view of a row that left to another row. A view that moved
 * is made new for it: a reset arrives a frame late, and the frame shows.
 */
export function SwipeRow(props: SwipeRowProps) {
  const { rowKey } = props
  const [view, setView] = useState({ rowKey, count: 0, hasMoved: false })
  if (view.rowKey !== rowKey) {
    setView({
      rowKey,
      count: view.count + (view.hasMoved ? 1 : 0),
      hasMoved: false,
    })
  }
  return (
    <View style={styles.row}>
      <Swipe
        key={view.count}
        {...props}
        onMove={() => {
          if (!view.hasMoved) setView({ ...view, hasMoved: true })
        }}
      />
      {/* It stays when the row moves. */}
      <View style={styles.under} pointerEvents="none" />
    </View>
  )
}

function Swipe({
  rowKey,
  stays,
  isShort,
  actions,
  children,
  onMove,
}: SwipeRowProps & { onMove: () => void }) {
  const stage = useStage()
  const { width } = useWindowDimensions()
  const row = useRef<SwipeableMethods>(null)
  const isOpen = useRef(false)
  /** The buttons are behind a closed row, where VoiceOver must not find them. */
  const [canReach, setReach] = useState(false)
  const isFull = useRef(false)
  const last = actions.at(-1)
  const canAct = actsAlone(last)
  const still = useReducedMotion()
  const swept = useSharedValue(0)
  const back = useRef<ReturnType<typeof setTimeout>>(undefined)

  useLayoutEffect(() => () => clearTimeout(back.current), [])

  /** A row that leaves in the middle of a swipe gives no end of it. */
  const isHolding = useRef(false)
  const hold = () => {
    isHolding.current = true
    stage.hold("swipe")
  }
  const release = useCallback(() => {
    if (!isHolding.current) return
    isHolding.current = false
    stage.release("swipe")
  }, [stage])
  useLayoutEffect(() => release, [release])

  /** The thread goes to another group, so its row leaves this one. */
  const leave = () => {
    if (stays) {
      row.current?.close()
      return
    }
    stage.swept(rowKey)
    swept.set(withTiming(1, { duration: SWEEP_MS, easing: easeOut }))
    clearTimeout(back.current)
    back.current = setTimeout(() => {
      row.current?.reset()
      isOpen.current = false
      swept.set(withTiming(0, { duration: SWEEP_MS, easing: easeOut }))
    }, BACK_MS)
  }
  const act = (action: SwipeAction) => {
    if (action.kind !== "snooze") leave()
    action.run((isGo) => {
      if (isGo) leave()
      else stage.closeSwiped()
    })
  }
  const away = useAnimatedStyle(() =>
    still
      ? { opacity: 1 - swept.value, transform: [] }
      : { opacity: 1, transform: [{ translateX: -width * swept.value }] },
  )

  /**
   * The library ends a swipe the same way when the system takes the touch. A
   * long swipe acts only after both are here: its end, and the last finger that
   * went up. The two can come in either order.
   */
  const isLifted = useRef(false)
  const waiting = useRef<SwipeAction>(undefined)
  const actWhenLifted = () => {
    const action = waiting.current
    if (action === undefined || !isLifted.current) return
    waiting.current = undefined
    act(action)
  }
  const touch = useManualGesture({
    runOnJS: true,
    onTouchesDown: () => {
      isLifted.current = false
      waiting.current = undefined
    },
    onTouchesUp: (event) => {
      if (event.numberOfTouches > 0) return
      isLifted.current = true
      actWhenLifted()
    },
    onTouchesCancel: () => {
      isLifted.current = false
      isFull.current = false
      if (waiting.current === undefined) return
      waiting.current = undefined
      row.current?.close()
    },
  })

  const setFull = (isNow: boolean) => {
    if (isFull.current === isNow) return
    isFull.current = isNow
    haptic("act")
  }

  return (
    <GestureDetector gesture={touch}>
      <Animated.View style={away}>
        <ReanimatedSwipeable
          ref={row}
          simultaneousWith={touch}
          enabled={actions.length > 0}
          friction={1}
          overshootFriction={canAct ? 1 : 8}
          rightThreshold={panelWidth(actions.length) / 2}
          dragOffsetFromRight={-12}
          animationOptions={{ duration: 350, dampingRatio: 1 }}
          containerStyle={styles.container}
          onSwipeableOpenStartDrag={() => {
            hold()
            onMove()
          }}
          onSwipeableCloseStartDrag={hold}
          onSwipeableWillOpen={() => {
            release()
            if (isFull.current && last !== undefined) {
              isFull.current = false
              waiting.current = last
              actWhenLifted()
              return
            }
            if (isOpen.current) return
            isOpen.current = true
            setReach(true)
            stage.swiped(() => {
              if (isOpen.current) row.current?.close()
            })
          }}
          onSwipeableWillClose={() => {
            release()
            isOpen.current = false
            isFull.current = false
            setReach(false)
          }}
          renderRightActions={(_progress, shift) => (
            <Actions
              actions={actions}
              isHidden={!canReach}
              shift={shift}
              fullAt={canAct ? width * FULL : null}
              onFull={setFull}
              isShort={isShort}
              onRun={act}
            />
          )}
        >
          {children}
        </ReanimatedSwipeable>
      </Animated.View>
    </GestureDetector>
  )
}

function Actions({
  actions,
  isHidden,
  shift,
  fullAt,
  onFull,
  isShort,
  onRun,
}: {
  actions: readonly SwipeAction[]
  isHidden: boolean
  shift: SharedValue<number>
  fullAt: number | null
  onFull: (isFull: boolean) => void
  isShort: boolean
  onRun: (action: SwipeAction) => void
}) {
  useAnimatedReaction(
    () => fullAt !== null && -shift.value > fullAt,
    (isFull, was) => {
      if (was !== null && isFull !== was) scheduleOnRN(onFull, isFull)
    },
  )
  const panel = panelWidth(actions.length)
  return (
    <View
      style={[styles.panel, { width: panel }]}
      accessibilityElementsHidden={isHidden}
    >
      {actions.map((action, at) => (
        <Pill
          key={action.kind}
          action={action}
          shift={shift}
          panel={panel}
          isShort={isShort}
          grows={fullAt !== null && at === actions.length - 1}
          onPress={() => onRun(action)}
        />
      ))}
    </View>
  )
}

function Pill({
  action,
  shift,
  panel,
  isShort,
  grows,
  onPress,
}: {
  action: SwipeAction
  shift: SharedValue<number>
  panel: number
  isShort: boolean
  grows: boolean
  onPress: () => void
}) {
  const { id, icon, back, tone } = looks[action.kind]
  // Past the panel, the last pill gets longer and covers the other one.
  const wide = useAnimatedStyle(() => ({
    width: grows ? PILL + Math.max(0, -shift.value - panel) : PILL,
  }))
  return (
    <View style={[styles.slot, grows && styles.front]}>
      <Press
        testID={id}
        accessibilityLabel={swipeWords[action.kind]}
        onPress={onPress}
        style={styles.press}
      >
        <Animated.View
          style={[
            styles.pill,
            isShort && styles.short,
            { backgroundColor: color[back] },
            wide,
          ]}
        >
          <Icon as={icon} size={20} tone={tone} />
        </Animated.View>
        <Text
          look="meta"
          tone="mutedFg"
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.words, isShort && styles.shortWords]}
        >
          {swipeWords[action.kind]}
        </Text>
      </Press>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { overflow: "hidden" },
  under: {
    position: "absolute",
    left: space.screen,
    right: space.screen,
    bottom: 0,
    height: 1,
    backgroundColor: color.border,
  },
  container: { backgroundColor: color.bg },
  panel: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: GAP,
    paddingRight: space.screen,
  },
  slot: { width: PILL },
  front: { zIndex: 1 },
  press: { alignItems: "center" },
  pill: {
    height: 46,
    // The right side stays, so the pill grows to the left.
    alignSelf: "flex-end",
    borderRadius: 23,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
  },
  short: { height: 36 },
  words: { marginTop: 4, fontFamily: "Geist-Medium" },
  shortWords: { marginTop: 2 },
})
