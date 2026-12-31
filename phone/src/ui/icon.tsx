import { useWindowDimensions } from "react-native"

import { color } from "./theme"

import type { LucideIcon } from "lucide-react-native"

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
