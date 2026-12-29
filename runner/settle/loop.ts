// The loop that settles threads by itself (thread sections spec 4.6): each
// minute, and at once after the watch finds the end of a pull request.
import { autoSettleAt, type SettleSettings, type SettleThread } from "./rule"

/** The time between two sweeps. */
export const SETTLE_SWEEP_MS = 60_000

export type SettleLoopOptions = {
  /** The ids of each thread that can settle, with those of its children. */
  trees: () => [string, ...string[]][]
  /** A thread now, or null when it is gone. */
  thread: (id: string) => SettleThread | null
  settings: () => SettleSettings
  settle: (thread: string, at: number) => Promise<unknown>
  now: () => number
  /** The time between two sweeps. A test makes it short. */
  sweepMs?: number
}

export type SettleLoop = {
  /** Sweeps soon, not at the next minute. */
  poke(): void
  stop(): void
}

export function startSettleLoop(options: SettleLoopOptions): SettleLoop {
  let stopped = false
  let running = false
  /** A poke came while a sweep ran: it can have passed that thread. */
  let again = false

  async function sweep() {
    const { settleAfterDays, settleOnPullRequestEnd } = options.settings()
    if (settleAfterDays === null && !settleOnPullRequestEnd) return
    for (const [id, ...children] of options.trees()) {
      if (stopped) return
      // Read each thread just before its settle: the sweep waits between.
      const thread = options.thread(id)
      if (thread === null) continue
      const at = autoSettleAt(
        [thread, ...children.flatMap((child) => options.thread(child) ?? [])],
        options.settings(),
        options.now(),
      )
      if (at === null) continue
      try {
        await options.settle(id, at)
      } catch (error) {
        // One thread that cannot settle holds up no other. A host that
        // stops refuses its command, and the next sweep tries again.
        if (!stopped) console.error(`The thread ${id} did not settle.`, error)
      }
    }
  }

  async function run() {
    if (stopped) return
    if (running) {
      again = true
      return
    }
    running = true
    try {
      do {
        again = false
        await sweep()
      } while (again && !stopped)
    } catch (error) {
      if (!stopped) console.error("The automatic settling failed.", error)
    } finally {
      running = false
    }
  }

  const timer = setInterval(
    () => void run(),
    options.sweepMs ?? SETTLE_SWEEP_MS,
  )
  timer.unref()

  return {
    poke: () => queueMicrotask(() => void run()),
    stop() {
      stopped = true
      clearInterval(timer)
    },
  }
}
