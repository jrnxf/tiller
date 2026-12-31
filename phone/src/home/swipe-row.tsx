// The swipe to the left on a row. A short one shows the actions, and a long
// one runs the last of them when the finger lifts. The row follows the finger
// one to one, and a finger can take it back at any time.
import {
  AlarmClock,
  AlarmClockOff,
  CircleCheck,
  Undo2,
} from "lucide-react-native"
import { useLayoutEffect, useRef, type ReactNode } from "react"
import { StyleSheet, useWindowDimensions, View } from "react-native"
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable"
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated"
import { scheduleOnRN } from "react-native-worklets"

import { haptic } from "../ui/haptics"
import { Icon } from "../ui/icon"
import { Press } from "../ui/press"
import { Text } from "../ui/text"
import { color, space } from "../ui/theme"
import { useStage } from "./stage"

import type { LucideIcon } from "lucide-react-native"

import type { CommandId } from "../commands"
import type { ColorName } from "../ui/tokens"

export type SwipeAction = {
  kind: "settle" | "unsettle" | "snooze" | "wake"
  /** `done`: an action that asks more first calls it at the end. */
  run: (done: () => void) => void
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

export function SwipeRow({
  rowKey,
  isShort,
  actions,
  children,
}: {
  rowKey: string
  /** The row has no work line, so the pills are lower. */
  isShort: boolean
  actions: readonly SwipeAction[]
  children: ReactNode
}) {
  const stage = useStage()
  const { width } = useWindowDimensions()
  const row = useRef<SwipeableMethods>(null)
  const isOpen = useRef(false)
  const isFull = useRef(false)
  const last = actions.at(-1)
  const canAct = actsAlone(last)

  // The list gives the view of a row that left to another row.
  const shownKey = useRef(rowKey)
  useLayoutEffect(() => {
    if (shownKey.current === rowKey) return
    shownKey.current = rowKey
    isOpen.current = false
    isFull.current = false
    row.current?.reset()
  }, [rowKey])

  const setFull = (isNow: boolean) => {
    if (isFull.current === isNow) return
    isFull.current = isNow
    haptic("act")
  }

  return (
    <View>
      <ReanimatedSwipeable
        ref={row}
        enabled={actions.length > 0}
        friction={1}
        overshootFriction={canAct ? 1 : 8}
        rightThreshold={panelWidth(actions.length) / 2}
        dragOffsetFromRight={-12}
        animationOptions={{ duration: 350, dampingRatio: 1 }}
        containerStyle={styles.container}
        onSwipeableOpenStartDrag={() => stage.hold("swipe")}
        onSwipeableCloseStartDrag={() => stage.hold("swipe")}
        onSwipeableWillOpen={() => {
          stage.release("swipe")
          if (isFull.current && last !== undefined) {
            isFull.current = false
            row.current?.close()
            last.run(() => undefined)
            return
          }
          if (isOpen.current) return
          isOpen.current = true
          stage.swiped(() => {
            if (isOpen.current) row.current?.close()
          })
        }}
        onSwipeableWillClose={() => {
          stage.release("swipe")
          isOpen.current = false
          isFull.current = false
        }}
        renderRightActions={(_progress, shift) => (
          <Actions
            actions={actions}
            shift={shift}
            fullAt={canAct ? width * FULL : null}
            onFull={setFull}
            isShort={isShort}
            onRun={(action) => action.run(() => stage.closeSwiped())}
            onClose={() => stage.closeSwiped()}
          />
        )}
      >
        {children}
      </ReanimatedSwipeable>
      {/* It stays when the row moves. */}
      <View style={styles.under} pointerEvents="none" />
    </View>
  )
}

function Actions({
  actions,
  shift,
  fullAt,
  onFull,
  isShort,
  onRun,
  onClose,
}: {
  actions: readonly SwipeAction[]
  shift: SharedValue<number>
  fullAt: number | null
  onFull: (isFull: boolean) => void
  isShort: boolean
  onRun: (action: SwipeAction) => void
  onClose: () => void
}) {
  useAnimatedReaction(
    () => fullAt !== null && -shift.value > fullAt,
    (isFull, was) => {
      if (was !== null && isFull !== was) scheduleOnRN(onFull, isFull)
    },
  )
  const panel = panelWidth(actions.length)
  return (
    <View style={[styles.panel, { width: panel }]}>
      {actions.map((action, at) => (
        <Pill
          key={action.kind}
          action={action}
          shift={shift}
          panel={panel}
          isShort={isShort}
          grows={fullAt !== null && at === actions.length - 1}
          onPress={() => {
            onRun(action)
            if (action.kind !== "snooze") onClose()
          }}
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
