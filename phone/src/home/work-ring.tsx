import { memo } from "react"
import Animated, { useReducedMotion } from "react-native-reanimated"
import Svg, { Circle } from "react-native-svg"

import { color, motion } from "../ui/theme"

import type { ColorName } from "../ui/tokens"

/** The dashed ring of a thread that works. It turns slowly. */
export const WorkRing = memo(function WorkRing({
  size = 11,
  tone,
}: {
  size?: number
  tone: ColorName
}) {
  const still = useReducedMotion()
  return (
    <Animated.View
      style={[
        { width: size, height: size },
        still
          ? null
          : {
              animationName: { to: { transform: [{ rotate: "360deg" }] } },
              animationDuration: motion.workRingTurnMs,
              animationIterationCount: "infinite",
              animationTimingFunction: "linear",
            },
      ]}
    >
      <Svg width={size} height={size} viewBox="0 0 12 12" fill="none">
        <Circle
          cx={6}
          cy={6}
          r={5}
          stroke={color[tone]}
          strokeWidth={1.4}
          strokeDasharray="2.6 1.89"
        />
      </Svg>
    </Animated.View>
  )
})
