// The "Updated" mark (review screen spec 3.5): a file whose content changed
// keeps it until the owner has the file at the top of the view for a moment.
import * as React from "react"

/** The time that the mark stays after the owner reaches the file. */
const STAY_MS = 2500

export function useUpdatedMarks({
  updated,
  current,
  onSeen,
}: {
  /** The count of the changes of each marked file. */
  updated: ReadonlyMap<string, number>
  /** The file at the top of the view. */
  current: string | null
  onSeen: (path: string) => void
}): void {
  const timers = React.useRef(new Map<string, ReturnType<typeof setTimeout>>())
  // A change while the owner reads the file starts its time again.
  const count = current === null ? undefined : updated.get(current)
  React.useEffect(() => {
    if (current === null || count === undefined) return
    const running = timers.current
    clearTimeout(running.get(current))
    running.set(
      current,
      setTimeout(() => {
        running.delete(current)
        onSeen(current)
      }, STAY_MS),
    )
  }, [current, count, onSeen])
  React.useEffect(() => {
    const running = timers.current
    return () => {
      for (const timer of running.values()) clearTimeout(timer)
      running.clear()
    }
  }, [])
}
