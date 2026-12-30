// When the runner checks an agent again for its row in Settings (more
// drivers spec 5.7). A read never waits for a check. It gives the last result
// and starts a check when that result is old, so an owner who fixed an agent
// sees it with no restart. One check of an agent runs at a time.
import type { AgentStatus } from "@jrnxf/tiller/chat/protocol"

/** What a check found. A result with no `problem` is good. */
export type AgentFacts = Omit<AgentStatus, "checked" | "checking">

/** A good result this old is checked again. */
const GOOD_MS = 60_000
/** A problem is checked again after this time: the owner may fix it now. */
const PROBLEM_MS = 4_000
/** A result this old says nothing of now, so the row waits for the check. */
const OLD_MS = 600_000

/** An ended check. `took` and `endedAt` are in ms. */
export type Ended = { good: boolean; endedAt: number; took: number }

/**
 * Whether a check is due. A slow check of a problem waits two times as long
 * as it took, so an agent that hangs does not run all the time.
 */
export function isDue(last: Ended | null, now: number): boolean {
  if (last === null) return true
  const wait = last.good ? GOOD_MS : Math.max(PROBLEM_MS, 2 * last.took)
  return now - last.endedAt >= wait
}

/** The status of a row: the facts of a result that is not too old. */
export function statusOf(
  last: Ended | null,
  facts: AgentFacts,
  checking: boolean,
  now: number,
): AgentStatus {
  const checked = last !== null && !(checking && now - last.endedAt >= OLD_MS)
  return checked ? { ...facts, checked, checking } : { checked, checking }
}

export type Recheck<T> = {
  /** The last result, or null before the first one. */
  last(): (Ended & { result: T }) | null
  /** Starts a check, or joins the one that runs. */
  start(): Promise<T>
  /** Starts a check when one is due. True while one runs. */
  poke(): boolean
}

export function makeRecheck<T>(options: {
  /** It must not reject. */
  run: () => Promise<T>
  good: (result: T) => boolean
  /** Runs when `last` holds the result. */
  onEnd?: (result: T) => void
  now?: () => number
}): Recheck<T> {
  const now = options.now ?? Date.now
  let last: (Ended & { result: T }) | null = null
  let running: Promise<T> | null = null
  function start(): Promise<T> {
    if (running !== null) return running
    const startedAt = now()
    const run = options.run().then((result) => {
      const endedAt = now()
      last = {
        result,
        good: options.good(result),
        endedAt,
        took: endedAt - startedAt,
      }
      running = null
      options.onEnd?.(result)
      return result
    })
    running = run
    return run
  }
  return {
    last: () => last,
    start,
    poke() {
      if (running === null && isDue(last, now())) void start()
      return running !== null
    },
  }
}
