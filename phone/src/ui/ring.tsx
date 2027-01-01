import { useEffect } from "react"
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated"
import Svg, { Circle } from "react-native-svg"

import { color as theme, motion } from "./theme"

import type { ColorValue } from "react-native"

/** The ring of a tap that waits for its answer. */
export function Ring({
  size = 15,
  color = theme.mutedFg,
}: {
  size?: number
  color?: ColorValue
}) {
  const turn = useSharedValue(0)
  useEffect(() => {
    turn.set(
      withRepeat(
        withTiming(360, {
          duration: motion.waitRingTurnMs,
          easing: Easing.linear,
        }),
        -1,
      ),
    )
    return () => cancelAnimation(turn)
  }, [turn])
  const look = useAnimatedStyle(() => ({
    transform: [{ rotate: `${turn.value}deg` }],
  }))
  return (
    <Animated.View style={[{ width: size, height: size }, look]}>
      <Svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <Circle
          cx={8}
          cy={8}
          r={6.75}
          stroke={color}
          strokeWidth={2}
          strokeOpacity={0.25}
        />
        <Circle
          cx={8}
          cy={8}
          r={6.75}
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
          strokeDasharray="12 40"
        />
      </Svg>
    </Animated.View>
  )
}
