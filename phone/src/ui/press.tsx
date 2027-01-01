// What a press looks like. A button gets smaller at once, and comes back a bit
// slower. A new press in the middle starts from where the button is. With
// Reduce Motion it dims and does not move.
import { Pressable, StyleSheet, type PressableProps } from "react-native"
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated"

import { color, motion } from "./theme"

import type { ReactNode } from "react"
import type { StyleProp, ViewStyle } from "react-native"

const easeOut = Easing.bezier(...motion.easeOut)
const DIM = 0.7

type PressProps = Omit<PressableProps, "style" | "children"> & {
  children: ReactNode
  style?: StyleProp<ViewStyle>
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/** A button of any look. The caller gives the box and what is in it. */
export function Press({ children, style, ...props }: PressProps) {
  const down = useSharedValue(0)
  const still = useReducedMotion()
  // The dim of Reduce Motion goes on top of the opacity of the caller.
  const own = StyleSheet.flatten(style)?.opacity
  const full = typeof own === "number" ? own : 1
  const look = useAnimatedStyle(() =>
    still
      ? { opacity: full * (1 - down.value * (1 - DIM)) }
      : { transform: [{ scale: 1 - down.value * (1 - motion.press.scale) }] },
  )
  return (
    <AnimatedPressable
      accessibilityRole="button"
      {...props}
      onPressIn={(event) => {
        down.set(
          withTiming(1, {
            duration: motion.press.inMs,
            easing: easeOut,
          }),
        )
        props.onPressIn?.(event)
      }}
      onPressOut={(event) => {
        down.set(
          withTiming(0, {
            duration: motion.press.outMs,
            easing: easeOut,
          }),
        )
        props.onPressOut?.(event)
      }}
      style={[style, look]}
    >
      {children}
    </AnimatedPressable>
  )
}

/** A row of a list. It fills at once, and the fill fades after the press. */
export function PressRow({ children, style, ...props }: PressProps) {
  const down = useSharedValue(0)
  const fill = useAnimatedStyle(() => ({ opacity: down.value }))
  return (
    <Pressable
      accessibilityRole="button"
      {...props}
      onPressIn={(event) => {
        down.set(1)
        props.onPressIn?.(event)
      }}
      onPressOut={(event) => {
        down.set(
          withTiming(0, {
            duration: motion.rowPress.outMs,
            easing: easeOut,
          }),
        )
        props.onPressOut?.(event)
      }}
      style={style}
    >
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: color.fill }, fill]}
      />
      {children}
    </Pressable>
  )
}
