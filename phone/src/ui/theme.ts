// The colors as iOS takes them. iOS picks light or dark itself, so a style is
// a constant and a change of the appearance draws no component again.
import { DynamicColorIOS, type ColorValue } from "react-native"

import { colors, type ColorName } from "./tokens"

function dynamic(name: ColorName): ColorValue {
  const [light, dark] = colors[name]
  return DynamicColorIOS({ light, dark })
}

export const color = Object.fromEntries(
  (Object.keys(colors) as ColorName[]).map((name) => [name, dynamic(name)]),
) as Record<ColorName, ColorValue>

/** For a screen that is dark in each appearance, such as the scanner. */
export const dark = Object.fromEntries(
  Object.entries(colors).map(([name, [, value]]) => [name, value]),
) as Record<ColorName, string>

export { height, motion, radius, space, TOUCH } from "./tokens"
