import { useEffect, useSyncExternalStore } from "react"

import { threads } from "../machines"
import { useMachines } from "../machines/use-machines"
import { FirstRun } from "../screens/first-run"
import { Home } from "../screens/home"
import { endSplash } from "../splash"

export default function Index() {
  const isFirst = useMachines().length === 0
  // Some ms at the start, under the splash.
  const isRead = useSyncExternalStore(threads.subscribe, threads.isRead)
  useEffect(() => {
    if (isFirst) endSplash()
  }, [isFirst])
  if (isFirst) return <FirstRun />
  return isRead ? <Home /> : null
}
