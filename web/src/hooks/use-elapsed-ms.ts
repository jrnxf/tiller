import * as React from "react"

/**
 * The clock of the runner less the clock of the browser, for the run on the
 * page (`RunView.clockOffsetMs`). The times of a run stream are times of the
 * runner, so a clock that runs now counts to the browser time plus this.
 */
export const ClockOffsetContext = React.createContext(0)

/**
 * The milliseconds since `startedAt`, for the clock of a step that runs now.
 * `startedAt` is a time of the runner. The stream sends no time while a step
 * is open, so the browser counts on, with the offset of its connection. Null
 * when the start is not known.
 */
export function useElapsedMs(startedAt: number | null): number | null {
  const offset = React.useContext(ClockOffsetContext)
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (startedAt === null) return
    const timer = setInterval(() => setNow(Date.now()), 100)
    return () => clearInterval(timer)
  }, [startedAt])
  return startedAt === null ? null : Math.max(0, now + offset - startedAt)
}

/**
 * The whole seconds since `startedAt`, for a timer that shows seconds. It
 * wakes at the turn of each second of the count, so the text changes once a
 * second and no tick shows a value twice or skips one. `useElapsedMs` redraws
 * ten times a second, for a bar that fills. Null when the start is not known.
 */
export function useElapsedSecs(startedAt: number | null): number | null {
  const offset = React.useContext(ClockOffsetContext)
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (startedAt === null) return
    let timer: ReturnType<typeof setTimeout> | undefined
    // A few ms past the turn, so a timer that fires early still reads the
    // new second.
    const wake = () => {
      const at = Date.now()
      setNow(at)
      const into = (((at + offset - startedAt) % 1000) + 1000) % 1000
      timer = setTimeout(wake, 1000 - into + 5)
    }
    wake()
    return () => clearTimeout(timer)
  }, [startedAt, offset])
  return startedAt === null
    ? null
    : Math.floor(Math.max(0, now + offset - startedAt) / 1000)
}
