// What a Codex process runs for each turn: its commands, and the turns of its
// sub-agents.
//
// A sub-agent of Codex is a thread of its own in the same process, with turns
// and commands of its own (measured on Codex CLI 0.167.1 and 0.172.0). A stop
// of the parent turn does not reach it: it runs on and starts new commands.
// So each turn and each command of a sub-agent counts as work of the turn of
// the main thread that gave it the task, at any depth.
//
// Codex names a sub-agent in a `subAgentActivity` item of the turn that starts
// it or writes to it, and the `turn/started` of the sub-agent follows. A
// message to a sub-agent that works joins the turn that it has, so that turn
// stays the work of the turn that started it.

import { activityItem, itemNotice, turnNotice } from "./schema"

/**
 * An item by its thread. The id alone can be the one of another thread: for a
 * command that the model calls directly, it is the call id of the model, and
 * a local model can count from 0 (measured on Codex CLI 0.172.0).
 */
export const itemKey = (threadId: string, itemId: string) =>
  `${threadId}:${itemId}`

type AgentTurn = { id: string; interrupted: boolean }

/** The work of one turn of the main thread. */
export type Work = {
  /** The turn was cut: what starts for it from now on ends at once. */
  cut: boolean
  /** The driver ends the work now. */
  ending: boolean
  /** The turns of sub-agents that are open, by thread id. */
  agents: Map<string, AgentTurn>
  /** The commands that run, by `itemKey`, with the thread id. */
  commands: Map<string, string>
  /** The `itemKey` of each command that started, also of one that ended. */
  items: Set<string>
}

export const isIdle = (work: Work) =>
  work.agents.size === 0 && work.commands.size === 0

export function makeWorkLog() {
  // By the id of the turn of the main thread.
  const works = new Map<string, Work>()
  // The turn of the main thread behind each turn of a sub-agent.
  const roots = new Map<string, string>()
  // The turn of the main thread that wrote to each sub-agent last.
  const asked = new Map<string, string>()
  let last: string | null = null

  function of(turn: string): Work {
    const known = works.get(turn)
    if (known !== undefined) return known
    const work: Work = {
      cut: false,
      ending: false,
      agents: new Map(),
      commands: new Map(),
      items: new Set(),
    }
    works.set(turn, work)
    return work
  }

  function onTurn(method: string, params: unknown, main: string | null) {
    const one = turnNotice.safeParse(params)
    if (!one.success) return null
    const { threadId, turn } = one.data
    if (threadId === main) {
      if (method === "turn/started") last = turn.id
      return null
    }
    if (method === "turn/completed") {
      for (const { agents } of works.values()) {
        if (agents.get(threadId)?.id === turn.id) agents.delete(threadId)
      }
      return null
    }
    // A sub-agent that starts at the moment of a stop can have no item in
    // the turn that started it. It is the work of the last turn.
    const root = asked.get(threadId) ?? last
    if (root === null) return null
    roots.set(turn.id, root)
    const work = of(root)
    work.agents.set(threadId, { id: turn.id, interrupted: false })
    return work
  }

  function onItem(method: string, params: unknown, main: string | null) {
    const one = itemNotice.safeParse(params)
    if (!one.success) return null
    const { threadId, turnId, item } = one.data
    const root = threadId === main ? turnId : roots.get(turnId)
    if (item.type === "subAgentActivity") {
      const activity = activityItem.safeParse(item)
      if (!activity.success || root === undefined) return null
      const { kind, agentThreadId } = activity.data
      if (kind === "started" || kind === "interacted") {
        asked.set(agentThreadId, root)
      }
      return null
    }
    if (item.type !== "commandExecution") return null
    // A command in the background has no `item/completed` when its turn ends
    // (measured on Codex CLI 0.180.0).
    const key = itemKey(threadId, item.id)
    if (method === "item/completed") {
      for (const { commands } of works.values()) commands.delete(key)
      return null
    }
    if (root === undefined) return null
    const work = of(root)
    work.commands.set(key, threadId)
    work.items.add(key)
    return work
  }

  return {
    of,
    /**
     * Reads a notification. `main` is the id of the main thread. It gives the
     * work that got a new turn of a sub-agent or a new command, or null.
     */
    note(method: string, params: unknown, main: string | null): Work | null {
      if (method === "turn/started" || method === "turn/completed") {
        return onTurn(method, params, main)
      }
      if (method === "item/started" || method === "item/completed") {
        return onItem(method, params, main)
      }
      return null
    },
    /** Whether a turn has work that runs, other than `except`. */
    runs(except?: Work): boolean {
      return [...works.values()].some(
        (work) => work !== except && !isIdle(work),
      )
    },
  }
}

export type WorkLog = ReturnType<typeof makeWorkLog>
