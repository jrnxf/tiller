import { clockTime, localDay, shortDay } from "@jrnxf/tiller/chat/client"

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
