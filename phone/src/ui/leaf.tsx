import Svg, { Path } from "react-native-svg"

import { color } from "./theme"

/** The leaf of tiller, from web/icons/app-icon.svg. */
export function Leaf({ size = 52 }: { size?: number }) {
  return (
    // The leaf starts 32 units inside its box. The box keeps only the leaf.
    <Svg
      width={(size * 192) / 256}
      height={(size * 192) / 256}
      viewBox="32 32 192 192"
      accessibilityElementsHidden
    >
      <Path
        fill={color.brand}
        d="M32 224V128A96 96 0 0 1 128 32H224A116.063291139 116.063291139 0 0 1 144.08 114.56A114 114 0 0 0 62 224Z"
      />
      <Path
        fill={color.brand}
        d="M90 224A86 86 0 0 1 151.92 141.44A144.063291139 144.063291139 0 0 0 224 93.23079251V128A96 96 0 0 1 128 224Z"
      />
    </Svg>
  )
}
