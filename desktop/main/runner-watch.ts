// The state of the runner socket, as the main process knows it from the
// socket alone (desktop shell spec 5.5, issue 03 item 1). The bridge tells
// it each answer and asks it for the reason of each 503. In a package, the
// launch agent of runner issue 07 knows more (issue 15): runner.ts sets its
// reason, such as `stopping`, `updating` or `removed`, and that reason wins
// over the timers of the socket.
//
// No Electron here, so a unit test runs it with its own clock.

import { type RunnerReason } from "@jrnxf/tiller/chat/protocol"

/**
 * From the start of the app, how long a socket that does not answer counts
 * as `starting`: a login agent can take a moment to bind it. The window
 * must show "The runner is not running." within 10s (issue 03).
 */
export const START_GRACE_MS = 5000

/**
 * After the runner answered once, how long a socket that does not answer
 * counts as `starting`: a crash and a launchd restart (spec 5.5, the
 * Restarting row: the socket answers again within 30s).
 */
export const RESTART_GRACE_MS = 30_000

export type RunnerWatch = {
  /** The runner answered a request. */
  answered(): void
  /**
   * Calls the listener each time the runner answers after it did not, also for
   * the first answer. At once when it answers already.
   */
  onUp(listener: () => void): void
  /** The socket did not answer: why, for the body of the 503. */
  reason(): RunnerReason
  /**
   * The reason that the launch agent gives, or null when it says that the
   * runner is up: the timers of the socket then decide again.
   */
  set(reason: RunnerReason | null): void
}

export function runnerWatch(now: () => number = Date.now): RunnerWatch {
  const startedAt = now()
  let everAnswered = false
  /** The first failure after the last answer. */
  let downSince: number | null = null
  let known: RunnerReason | null = null
  let up = false
  const listeners: (() => void)[] = []
  return {
    answered() {
      everAnswered = true
      downSince = null
      if (up) return
      up = true
      for (const listener of listeners) listener()
    },
    onUp(listener) {
      listeners.push(listener)
      if (up) listener()
    },
    set(reason) {
      known = reason
    },
    reason() {
      up = false
      if (known !== null) return known
      const at = now()
      if (!everAnswered) {
        return at - startedAt < START_GRACE_MS ? "starting" : "not-running"
      }
      downSince ??= at
      return at - downSince < RESTART_GRACE_MS ? "starting" : "not-running"
    },
  }
}
