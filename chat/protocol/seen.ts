// The seen mark (thread protocol spec 5.16): the `seq` of the last entry
// that the owner saw in a thread. It only grows. The runner stores
// it. It is not an entry of the log (rule 1).
import { z } from "zod"

/** The longest time that one `quiet` holds the push of a thread. */
export const QUIET_MAX_MS = 10 * 60 * 1000

/**
 * The body of `PUT /v1/threads/:thread/seen`, and its answer: the mark,
 * a whole number from 0. The answer gives the mark that the source holds
 * after the write.
 *
 * With `quiet` the write moves no mark. The thread is open in a window in
 * front, on a computer whose owner made no input since `seq` came. They can
 * read it, or they left a moment ago. After `ms` with no input they count as
 * away, so the push of the thread waits that long for the mark. 0 ends the
 * wait: the owner is away now.
 */
export const seenBodySchema = z.looseObject({
  seq: z.number().int().nonnegative(),
  quiet: z
    .object({
      /** The id of the window: two computers can have the thread open. */
      window: z.string().min(1).max(64),
      ms: z.number().int().nonnegative().max(QUIET_MAX_MS),
    })
    .optional(),
})
export type SeenBody = z.infer<typeof seenBodySchema>

/**
 * The mark after a write of a device: the larger of the mark that the
 * runner holds and the mark that it got, with the new mark no higher than the
 * last entry of the log. It never lowers the held mark, so a drop, a repeat
 * or any order of the writes ends at the same mark. The runner calls it for
 * `PUT /seen` and for the owner's own message.
 */
export function raiseSeen(
  held: number,
  wanted: number,
  lastSeq: number,
): number {
  return Math.max(held, Math.min(wanted, lastSeq), 0)
}
