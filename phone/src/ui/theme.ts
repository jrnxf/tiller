// The colors as iOS takes them. iOS picks light or dark itself, so a style is
// a constant and a change of the appearance draws no component again.
import { DynamicColorIOS, useColorScheme, type ColorValue } from "react-native"

import { colors, type ColorName } from "./tokens"

function dynamic(name: ColorName): ColorValue {
  const [light, dark] = colors[name]
  return DynamicColorIOS({ light, dark })
}

export const color = Object.fromEntries(
  (Object.keys(colors) as ColorName[]).map((name) => [name, dynamic(name)]),
) as Record<ColorName, ColorValue>

const plain = (at: 0 | 1) =>
  Object.fromEntries(
    Object.entries(colors).map(([name, pair]) => [name, pair[at]]),
  ) as Record<ColorName, string>

const light = plain(0)
/** For a screen that is dark in each appearance, such as the scanner. */
export const dark = plain(1)

/** The colors as text, for a part that does not take the colors of iOS. */
export const usePlainColors = () => (useColorScheme() === "dark" ? dark : light)

export { BAR, height, motion, radius, space, TOUCH } from "./tokens"
