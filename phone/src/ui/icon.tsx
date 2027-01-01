import { useWindowDimensions, View } from "react-native"

import { color } from "./theme"

import type { LucideIcon } from "lucide-react-native"
import type { ReactNode } from "react"

import type { ColorName } from "./tokens"

/** An icon next to a text. It grows with the text size of iOS, to 1.6 times. */
export function Icon({
  as: Glyph,
  size = 14,
  tone = "mutedFg",
  stroke = 2,
}: {
  as: LucideIcon
  size?: number
  tone?: ColorName
  stroke?: number
}) {
  const { fontScale } = useWindowDimensions()
  const side = Math.round(size * Math.min(Math.max(fontScale, 1), 1.6))
  return (
    <Glyph
      size={side}
      strokeWidth={stroke}
      // The type of the icon takes a string. The value goes to
      // react-native-svg, which takes each color of iOS.
      color={color[tone] as string}
      accessibilityElementsHidden
    />
  )
}

/**
 * What stands beside the first line of a text that wraps. `height` is the line
 * height of that text. The box grows with it.
 */
export function FirstLine({
  height,
  children,
}: {
  height: number
  children: ReactNode
}) {
  const { fontScale } = useWindowDimensions()
  return (
    <View style={{ height: height * fontScale, justifyContent: "center" }}>
      {children}
    </View>
  )
}
