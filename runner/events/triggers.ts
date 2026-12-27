// The last list of the hub: what this runner must read on GitHub (event
// triggers spec 5.13). The line sets it, and the loop of the reads follows it.
import type { GitHubTriggers } from "@jrnxf/tiller/chat/protocol"

/**
 * The list, or null while no hub gave one: before the first `triggers` frame,
 * and once the line stopped for good. With null the runner reads nothing and
 * forgets nothing, as the list can come back. With an empty list no
 * automation wants an event, so what the runner remembers of its reads goes.
 */
export type TriggerListValue = readonly GitHubTriggers[] | null

export type TriggerList = {
  current(): TriggerListValue
  set(list: TriggerListValue): void
  /** Calls `listener` after each change. The answer removes it. */
  onChange(listener: (list: TriggerListValue) => void): () => void
}

export function makeTriggerList(): TriggerList {
  let current: TriggerListValue = null
  const listeners = new Set<(list: TriggerListValue) => void>()
  return {
    current: () => current,
    set(list) {
      // Each new line sends the list again.
      if (Bun.deepEquals(current, list)) return
      current = list
      for (const listener of listeners) listener(list)
    },
    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
