import { useClockValue } from "@/lib/clock"

const MINUTE = 60_000

/**
 * The start of the minute now, for words that change once a minute ("in 16h
 * 38m"). The clock of the page looks at the time each second, so it is right
 * a second after the computer wakes. A timer of a minute does not count the
 * time that the computer sleeps, so its words stayed old for up to a minute.
 */
export const useMinute = (): number =>
  useClockValue((now) => Math.floor(now / MINUTE)) * MINUTE
