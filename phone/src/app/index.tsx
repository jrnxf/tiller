import { useEffect, useState, useSyncExternalStore } from "react"

import { threads } from "../machines"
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

export default function Index() {
  const isFirst = useMachines().length === 0
  useEffect(() => {
    if (isFirst) endSplash()
  }, [isFirst])
  return isFirst ? <FirstRun /> : <Threads />
}
