// The first file of the app: the stand-ins, then the router.
import "./polyfills"
import "expo-router/entry"
import { LogBox } from "react-native"

import { holdSplash } from "./splash"

holdSplash()

// Two warnings that ask for nothing and cover the lower part of the screen in a
// debug build. The header of expo-router stops its listener before the last
// native event. The list of Home makes a view more than it had, once.
LogBox.ignoreLogs([
  "Sending `onAnimatedValueUpdate` with no listeners",
  "[legend-list] No unused container",
])
