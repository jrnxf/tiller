import * as React from "react"

/** True once the component waited this long. It stays true. */
export function useLate(ms: number): boolean {
  const [late, setLate] = React.useState(false)
  React.useEffect(() => {
    const timer = setTimeout(() => setLate(true), ms)
    return () => clearTimeout(timer)
  }, [ms])
  return late
}
