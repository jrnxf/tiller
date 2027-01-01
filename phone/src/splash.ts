// The splash stays until the first screen has its rows, so a cold start goes
// from the splash to the threads with no empty screen between them.
import * as SplashScreen from "expo-splash-screen"

/** A screen that never says that it is there must not hold the app. */
const LONGEST_MS = 1500

let isOver = false

export function holdSplash(): void {
  void SplashScreen.preventAutoHideAsync().catch(() => undefined)
  setTimeout(endSplash, LONGEST_MS)
}

/** The first screen is there. A later call does nothing. */
export function endSplash(): void {
  if (isOver) return
  isOver = true
  SplashScreen.hide()
}
