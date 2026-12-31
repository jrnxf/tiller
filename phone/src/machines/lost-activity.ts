// Tells a swipe from a Live Activity that vanished. The runner holds an activity
// open, and this phone does not have it. A swipe must stay a swipe: no new one
// comes for the same work. But a new install or an update of the app, or a
// restart of the phone, takes the activity away with no word, and then the
// runner must start another one (phone app spec 5.6).

/** What `modules/tiller-live` knows of one activity. The times are in ms. */
export type ActivityTrace = {
  /** It is on this phone now. */
  isHere: boolean
  /** When the app last saw it. Null: never since the install. */
  seenAt: number | null
  isSwiped: boolean
  /** The app got another build since it last saw it. */
  isUpdated: boolean
  /** When its machine last heard "lost". Null: an activity came since then. */
  saidLostAt: number | null
  /** When the phone started. Null: iOS does not say. */
  bootedAt: number | null
}

export type ActivityFate = "here" | "swiped" | "lost" | "unknown"

/** `trace` is about an activity whose start had the time to arrive. */
export function activityFate(trace: ActivityTrace): ActivityFate {
  const { bootedAt, isHere, isSwiped, isUpdated, saidLostAt, seenAt } = trace
  if (isHere) return "here"
  if (isSwiped) return "swiped"
  // With no time of the start, a restart explains nothing.
  const isSinceStart = (time: number) => bootedAt === null || time >= bootedAt
  if (seenAt !== null && !isUpdated && isSinceStart(seenAt)) return "swiped"
  // The machine heard it, and nothing came. iOS or Apple holds the activities
  // back, and one more start for each open of the app would not help.
  if (saidLostAt !== null && isSinceStart(saidLostAt)) return "unknown"
  return "lost"
}
