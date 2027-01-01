import { useFocusEffect } from "expo-router"
import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import { AppState } from "react-native"

import { alerts, machines, threads } from "../machines"
import { useMachines } from "../machines/use-machines"
import { FirstRun } from "../screens/first-run"
import { Home } from "../screens/home"
import { endSplash } from "../splash"

/**
 * Home, once the saved copies are read: some ms at the start, under the splash.
 * After that it stays. A new machine is not read at first, and Home would lose
 * the words of its search.
 */
function Threads() {
  const isRead = useSyncExternalStore(threads.subscribe, threads.isRead)
  const [isShown, setShown] = useState(isRead)
  if (isRead && !isShown) setShown(true)
  return isShown ? <Home /> : null
}

/**
 * The question of iOS after a new install. It comes only while Home is in
 * front, so it never covers a pairing: a link can open the app too.
 */
function useAskAgain() {
  useFocusEffect(
    useCallback(() => {
      const ask = (state?: string | null) => {
        if (state !== "active") return
        machines.wake()
        void alerts.askAgain()
      }
      ask(AppState.currentState)
      const listener = AppState.addEventListener("change", ask)
      return () => listener.remove()
    }, []),
  )
}

export default function Index() {
  useAskAgain()
  const isFirst = useMachines().length === 0
  useEffect(() => {
    if (isFirst) endSplash()
  }, [isFirst])
  return isFirst ? <FirstRun /> : <Threads />
}
