// The first file of the app: the stand-ins, then the router.
import "./polyfills"
import "expo-router/entry"
import { LogBox } from "react-native"

// The header of expo-router stops its listener before the last native event.
// The warning covers the lower part of each screen in a debug build.
LogBox.ignoreLogs(["Sending `onAnimatedValueUpdate` with no listeners"])
