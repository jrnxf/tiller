// The result of `thread.wait` (tools for threads spec 5.6): the tool builds it
// here, and the runner reads it back here at start, to know whether a stored
// wait of a parent gave the end of a child (build plan, gap 15). One shape in
// one file, so a change of the result cannot break the read.

import { z } from "zod"

import type { Entry } from "@jrnxf/tiller/chat/protocol"

/** The name of `thread.wait` in a log, as Claude Code names a tool of MCP. */
export const WAIT_TOOL_NAME = "mcp__thread__wait"

export type WaitedThread = {
  thread: string
  title: string | null
  state: string
  /** Why the thread does not run, when it has a reason. */
  reason?: string
  /** The last turn of the thread that ended, or null for none. */
  turn: string | null
  answer: string | null
}

export type WaitResult = { timedOut: boolean; threads: WaitedThread[] }

export function waitResult(
  timedOut: boolean,
  threads: WaitedThread[],
): WaitResult {
  return { timedOut, threads }
}

const storedSchema = z.object({
  timedOut: z.boolean(),
  threads: z.array(
    z.object({ thread: z.string(), turn: z.string().nullable().optional() }),
  ),
})

type Waited = z.infer<typeof storedSchema>["threads"][number]

/** The threads whose state a stored wait result gave, or none. */
function threadsOf(output: string): Waited[] {
  let value: unknown
  try {
    value = JSON.parse(output)
  } catch {
    return []
  }
  const parsed = storedSchema.safeParse(value)
  return parsed.success ? parsed.data.threads : []
}

/**
 * True when a stored wait gave the end of `ended`. A wait names the last
 * turn that ended, so the turn decides, in log order. A wait that a runner
 * stored before it named the turn falls back to the time of its result.
 */
function gaveEnd(
  waited: Waited,
  ended: { turn: string; at: number },
  at: number,
): boolean {
  if (waited.turn !== undefined) return waited.turn === ended.turn
  return at > ended.at
}

/**
 * True when a call of `thread.wait` in this log gave the end of the turn
 * `ended` of `thread`. The call is found by the tool name of its step, so
 * the output of another tool that holds the same text never counts.
 */
export function waitGave(
  entries: readonly Entry[],
  thread: string,
  ended: { turn: string; at: number },
): boolean {
  const waits = new Set<string>()
  for (const entry of entries) {
    // A log event is loose: read each field as unknown.
    const event = entry.event as Record<string, unknown>
    if (
      event.type === "step.start" &&
      event.toolName === WAIT_TOOL_NAME &&
      typeof event.toolUseId === "string"
    ) {
      waits.add(event.toolUseId)
      continue
    }
    if (
      event.type === "tool.result" &&
      event.isError !== true &&
      typeof event.toolUseId === "string" &&
      typeof event.output === "string" &&
      waits.has(event.toolUseId) &&
      threadsOf(event.output).some(
        (one) => one.thread === thread && gaveEnd(one, ended, entry.at),
      )
    ) {
      return true
    }
  }
  return false
}
