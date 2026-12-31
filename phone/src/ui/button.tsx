import { useEffect, useState, type ReactNode } from "react"
import { StyleSheet, View, type ColorValue } from "react-native"

import { Press } from "./press"
import { Ring } from "./ring"
import { Text } from "./text"
import { color, dark, height, motion, radius } from "./theme"

import type { CommandId } from "../commands"
import type { ColorName } from "./tokens"

const looks = (from: Record<ColorName, ColorValue>) => ({
  primary: { box: { backgroundColor: from.primary }, tone: from.onPrimary },
  outline: {
    box: {
      backgroundColor: from.card,
      borderWidth: 1,
      borderColor: from.borderStrong,
    },
    tone: from.fg,
  },
  plain: { box: {}, tone: from.mutedFg },
})

/**
 * A button. `large`: the main one of a screen, as wide as its column. `card`:
 * one of a pair at the end of a card, which share its width. `alone`: the one
 * button of an empty screen. While it is `busy`, it takes no press and keeps its size, and a ring takes the place
 * of the label when the answer needs a moment.
 */
export function Button({
  id,
  label,
  children = label,
  onPress,
  onPressIn,
  onPressOut,
  minWidth,
  look = "outline",
  large = false,
  card = false,
  alone = false,
  busy = false,
  disabled = false,
  onDark = false,
}: {
  id: CommandId
  label: string
  /** The label with marks in it, in place of the plain one. */
  children?: ReactNode
  onPress: () => void
  onPressIn?: () => void
  onPressOut?: () => void
  /** So that a short label still gives a wide target. */
  minWidth?: number
  look?: "primary" | "outline" | "plain"
  large?: boolean
  card?: boolean
  alone?: boolean
  busy?: boolean
  disabled?: boolean
  /** On a screen that is dark in each appearance. */
  onDark?: boolean
}) {
  const { box, tone } = looks(
    onDark ? { ...dark, mutedFg: dark.softFg } : color,
  )[look]
  const isSlow = useSlow(busy)
  return (
    <Press
      testID={id}
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled: busy || disabled }}
      disabled={busy || disabled}
      hitSlop={large ? 0 : 4}
      onPress={onPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      style={[
        styles.box,
        large ? styles.large : card ? styles.card : styles.small,
        alone && styles.alone,
        box,
        { minWidth },
        disabled && styles.off,
      ]}
    >
      <Text
        look={large && look !== "plain" ? "primaryButton" : "button"}
        style={[
          { color: tone },
          large && styles.largeText,
          isSlow && styles.hidden,
        ]}
      >
        {children}
      </Text>
      {isSlow ? (
        <View style={styles.ring}>
          <Ring color={tone} />
        </View>
      ) : null}
    </Press>
  )
}

/** True when `busy` holds for longer than a fast answer takes. */
function useSlow(busy: boolean): boolean {
  const [isSlow, setSlow] = useState(false)
  useEffect(() => {
    if (!busy) return
    const timer = setTimeout(() => setSlow(true), motion.waitRingAfterMs)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [busy])
  return isSlow
}

const styles = StyleSheet.create({
  box: {
    alignItems: "center",
    justifyContent: "center",
    borderCurve: "continuous",
  },
  small: {
    minHeight: height.buttonOnHome,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: radius.button,
    alignSelf: "flex-start",
  },
  large: {
    minHeight: height.primaryButton,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radius.card,
  },
  card: {
    flex: 1,
    minHeight: height.buttonInThread,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
  },
  alone: { minHeight: height.buttonInThread, paddingHorizontal: 18 },
  largeText: { fontSize: 16, lineHeight: 22 },
  off: { opacity: 0.4 },
  hidden: { opacity: 0 },
  ring: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
})
