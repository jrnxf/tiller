// "Try again" shows that it tries. A machine that is off can refuse in some
// milliseconds, and the same message would come back with no change to see.
import { useCallback, useEffect, useState } from "react"

const TRY_MS = 2000

/** True for a short time after `start`: show the skeleton, not the message. */
export function useTry() {
  const [startedAt, setStartedAt] = useState<number | null>(null)
  useEffect(() => {
    if (startedAt === null) return
    const timer = setTimeout(() => setStartedAt(null), TRY_MS)
    return () => clearTimeout(timer)
  }, [startedAt])
  return {
    isTrying: startedAt !== null,
    start: useCallback(() => setStartedAt(Date.now()), []),
  }
}
