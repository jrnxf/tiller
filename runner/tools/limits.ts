// The limits of the child thread tools (tools for threads spec, section 5.6
// and section 6, item 1, and build plan gap 16). Each one is a constant that
// can change later. The child counts come from the summaries of the runner,
// which the store fills at start, so a restart resets none of them.

import type { ThreadSummary } from "@jrnxf/tiller/chat/protocol"

/** A child thread starts no child: `thread.start` is not in its list. */
export const MAX_DEPTH = 1
/** The children of one parent that have a turn (running or waiting). */
export const MAX_RUNNING_CHILDREN = 6
/** The children of one parent that are not archived. */
export const MAX_OPEN_CHILDREN = 20
/**
 * The `thread.send` calls of one turn. No data gives the number: it stops a
 * runaway loop inside one turn, and a constant can grow (build plan, gap 16).
 */
export const MAX_SENDS_PER_TURN = 20
/**
 * The turns in a row that an agent message started, with no message of the
 * owner between them. Two threads that send to each other start one turn
 * each time, so a limit for each turn alone never stops them. Kept in memory:
 * a restart of the runner starts the count again. `thread.send` and
 * `thread.start` check it. A notice of a child is never refused: it counts
 * one more place, so the next send or start of the parent sees it.
 */
export const MAX_CHAIN = 20
/** The threads of one `thread.wait`. */
export const MAX_WAIT_THREADS = 6
export const DEFAULT_WAIT_SEC = 600
export const MAX_WAIT_SEC = 3600
/** The final answer of a thread in the result of `thread.wait`. */
export const WAIT_ANSWER_CHARS = 4000
/** The answer of a child in a notice to its parent. */
export const NOTICE_ANSWER_CHARS = 2000
/** A title that an agent gives goes into the prompt of other agents. */
export const TITLE_CHARS = 120

/**
 * The secret cards of one turn (secret prompt spec 5.2). No data gives the
 * number: it stops an agent that asks again after each decline.
 */
export const MAX_SECRET_REQUESTS_PER_TURN = 5

/**
 * The longest wait of a secret card (secret prompt spec 6.3): the longest
 * under the 65m limit of an MCP call. The card then closes as `cancelled`.
 */
export const SECRET_WAIT_MS = 3_600_000

export const LIMIT_REFUSAL = {
  busy: "children_busy",
  full: "children_full",
} as const

/** A thread that runs a turn: the agent works, or waits for the owner. */
export function hasTurn(summary: ThreadSummary): boolean {
  return summary.state === "running" || summary.state === "waiting"
}

/** A thread as a refusal names it: its id and its title. */
function nameOf(one: ThreadSummary): string {
  return `${one.id} (${JSON.stringify(one.title ?? "")})`
}

/**
 * The refusal of a new child of `parent`, or null when it may start one.
 * The message names the threads, so the agent can wait for or stop one.
 */
export function childLimit(
  summaries: readonly ThreadSummary[],
  parent: string,
): { code: string; message: string } | null {
  const children = summaries.filter((one) => one.parent === parent)
  const running = children.filter(hasTurn)
  if (running.length >= MAX_RUNNING_CHILDREN) {
    return {
      code: LIMIT_REFUSAL.busy,
      message: `${LIMIT_REFUSAL.busy}: ${running.length} child threads run, and the limit is ${MAX_RUNNING_CHILDREN}. Wait for one or stop one first: ${running.map(nameOf).join(", ")}.`,
    }
  }
  const open = children.filter((one) => !one.archived)
  if (open.length >= MAX_OPEN_CHILDREN) {
    return {
      code: LIMIT_REFUSAL.full,
      message: `${LIMIT_REFUSAL.full}: this thread has ${open.length} child threads that are not archived, and the limit is ${MAX_OPEN_CHILDREN}. Ask the owner to archive some: ${open.map(nameOf).join(", ")}.`,
    }
  }
  return null
}

/** One line of at most `TITLE_CHARS`, so a title adds no line to a prompt. */
export function oneLine(text: string, limit = TITLE_CHARS): string {
  const line = text.replaceAll(/\s+/g, " ").trim()
  return line.length <= limit ? line : `${line.slice(0, limit - 1)}…`
}
