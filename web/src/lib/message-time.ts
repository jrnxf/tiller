const pad = (n: number) => String(n).padStart(2, "0")

/** The calendar day of a time, in the zone of the browser. */
export const localDay = (at: Date) =>
  `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`

/** "9:00 AM", in the form of the browser. */
export const clockTime = (at: Date) =>
  at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })

/** "Jun 3", with its year when that is not the year of `near`. */
export const shortDay = (at: Date, near: Date) =>
  at.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    ...(at.getFullYear() === near.getFullYear() ? {} : { year: "numeric" }),
  })

/**
 * The time of a message or a row: "10:36 PM" for today, "yesterday at
 * 10:36 PM", then "Jun 3, 10:36 PM", as T3 Code writes it.
 */
export function messageTime(at: number, now: number): string {
  const time = new Date(at)
  const today = new Date(now)
  if (localDay(time) === localDay(today)) return clockTime(time)
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  return localDay(time) === localDay(yesterday)
    ? `yesterday at ${clockTime(time)}`
    : `${shortDay(time, today)}, ${clockTime(time)}`
}
