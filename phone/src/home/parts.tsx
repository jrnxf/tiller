// The small parts of the list: the label of a group, the line about a machine
// that is off, "Show more", and the words of a list with nothing in it.
import { Inbox, WifiOff } from "lucide-react-native"
import { useLayoutEffect, type ReactNode } from "react"
import { StyleSheet, useWindowDimensions, View } from "react-native"
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated"

import { Button } from "../ui/button"
import { Icon } from "../ui/icon"
import { PressRow } from "../ui/press"
import { Text } from "../ui/text"
import { color, motion, space } from "../ui/theme"
import { useStage } from "./stage"

import type { HomeItem } from "./rows"

type Of<Kind extends HomeItem["kind"]> = Extract<HomeItem, { kind: Kind }>

export function Label({ item }: { item: Of<"label"> }) {
  const needsYou = item.section === "needs-you"
  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLabel={`${item.label}, ${item.count}`}
      style={styles.label}
    >
      {needsYou ? <Icon as={Inbox} size={14} tone="attn" /> : null}
      <Text look="label" tone={needsYou ? "attn" : "mutedFg"}>
        {item.label}
      </Text>
      <Text look="age" tone={needsYou ? "attn" : "mutedFg"}>
        {item.count}
      </Text>
    </View>
  )
}

export function Banner({
  item,
  onPress,
}: {
  item: Of<"banner">
  onPress: () => void
}) {
  return (
    <PressRow
      testID="open-machines"
      accessibilityHint="Opens Machines"
      onPress={onPress}
      style={styles.banner}
    >
      <Icon as={WifiOff} size={15} />
      <Text look="step" tone="softFg" style={styles.grow}>
        {item.text}
      </Text>
    </PressRow>
  )
}

export function More({
  item,
  onPress,
}: {
  item: Of<"more">
  onPress: () => void
}) {
  return (
    <PressRow
      testID="show-more-settled"
      accessibilityLabel={`Show more, ${item.left} left`}
      onPress={onPress}
      style={styles.more}
    >
      <Text look="button" tone="mutedFg">
        Show more
      </Text>
      <Text look="age" tone="mutedFg">
        {item.left}
      </Text>
    </PressRow>
  )
}

export function None({
  item,
  onStart,
}: {
  item: Of<"none">
  onStart: () => void
}) {
  const { height } = useWindowDimensions()
  // A search has the keyboard under it, so its words sit higher.
  const paddingTop = height * (item.isSearch ? 0.2 : 0.243)
  return (
    <View style={[styles.none, { paddingTop }]}>
      <Text look="rowTitleStrong" style={styles.center}>
        {item.title}
      </Text>
      {item.text === "" ? null : (
        <Text look="note" tone="mutedFg" style={styles.center}>
          {item.text}
        </Text>
      )}
      {item.isSearch || item.text === "" ? null : (
        <View style={styles.start}>
          <Button
            id="new-thread"
            label="New thread"
            look="primary"
            alone
            onPress={onStart}
          />
        </View>
      )}
    </View>
  )
}

const easeOut = Easing.bezier(...motion.easeOut)

/** Fades an item in when it came while the owner looks at the list. */
export function Arrive({
  itemKey,
  children,
}: {
  itemKey: string
  children: ReactNode
}) {
  const stage = useStage()
  const shown = useSharedValue(1)
  useLayoutEffect(() => {
    if (!stage.isNew(itemKey)) return shown.set(1)
    shown.set(0)
    shown.set(withTiming(1, { duration: 200, easing: easeOut }))
  }, [itemKey, shown, stage])
  const look = useAnimatedStyle(() => ({ opacity: shown.value }))
  return <Animated.View style={look}>{children}</Animated.View>
}

/**
 * An item that left. It takes no space, so the items below it close the gap
 * while it fades.
 */
export function Leaving({ children }: { children: ReactNode }) {
  const still = useReducedMotion()
  const gone = useSharedValue(0)
  useLayoutEffect(() => {
    gone.set(withTiming(1, { duration: motion.cardLeave.ms, easing: easeOut }))
  }, [gone])
  const look = useAnimatedStyle(() => ({
    opacity: 1 - gone.value,
    transform: [
      { scale: still ? 1 : 1 - gone.value * (1 - motion.cardLeave.scale) },
    ],
  }))
  return (
    <View
      style={styles.leaving}
      pointerEvents="none"
      accessibilityElementsHidden
    >
      <Animated.View style={[styles.over, look]}>{children}</Animated.View>
    </View>
  )
}

const styles = StyleSheet.create({
  label: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 32,
    paddingVertical: 8,
    paddingHorizontal: space.screen,
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    marginHorizontal: space.screen,
    marginTop: 2,
    marginBottom: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderCurve: "continuous",
    overflow: "hidden",
    backgroundColor: color.fill,
  },
  grow: { flex: 1 },
  more: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 48,
    paddingHorizontal: space.screen,
  },
  none: { alignItems: "center", gap: 6, paddingHorizontal: 32 },
  start: { marginTop: 18 },
  center: { textAlign: "center" },
  leaving: { height: 0 },
  over: { position: "absolute", top: 0, left: 0, right: 0 },
})
