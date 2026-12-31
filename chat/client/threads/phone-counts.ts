// The two counts of the phone home list, from the summaries of one runner: the
// Live Activity of the phone app says what Home says (phone app spec 5.6). The
// runner reads this file, so it has no DOM and no React.
import { isVisible, joinLists } from "./join"
import { NO_MARKS } from "./marks"
import { needsYouSet } from "./needs-you"
import { phoneGroupsOf } from "./phone"

import type { ThreadRow } from "./gaps"

export type PhoneCounts = {
  /** The ids of the threads under "Needs you", in the order of Home. */
  needsYou: string[]
  /** How many rows "Working" has. */
  working: number
}

export function phoneCountsOf(
  summaries: Iterable<ThreadRow>,
  now: number,
): PhoneCounts {
  const threads = joinLists([{ source: "runner", summaries }], null).filter(
    isVisible,
  )
  const needsYou = needsYouSet(threads, { marks: NO_MARKS, now })
  const groups = phoneGroupsOf(threads, needsYou, now)
  return {
    needsYou: groups.needsYou.map(({ summary }) => summary.id),
    working: groups.working.length,
  }
}
