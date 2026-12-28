const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** A run starts at most this long after its due time (spec 5.3). */
export const CATCH_UP_MS = 12 * HOUR

/** A start later than this after its due time has a late mark. */
export const LATE_AFTER_MS = MINUTE

/** A delay as the UI writes it: `18m`, `3h`, `2d`. */
export function lateWords(ms: number): string {
  if (ms >= DAY) return `${Math.floor(ms / DAY)}d`
  if (ms >= HOUR) return `${Math.floor(ms / HOUR)}h`
  return `${Math.max(1, Math.floor(ms / MINUTE))}m`
}
