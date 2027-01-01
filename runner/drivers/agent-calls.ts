// The id of a tool call comes from the agent. The page shows a step as a line
// of the runner by the id alone, with no command and no row, so an agent with
// such an id could hide a command that ran. Each driver gives the calls of its
// agent to this one place, and its own lines to the sink behind it. The driver
// itself keeps the id of the agent: it needs it for its answers, and the Codex
// driver finds the processes of a call by it.

import { agentCallId } from "@jrnxf/tiller/chat/protocol"

import type { DriverSink } from "../queue/types"

type Ids = { toolUseId?: string; parentToolUseId?: string }

function named<T extends object>(value: T): T {
  const { toolUseId, parentToolUseId }: Ids = value
  const ids: Ids = {}
  if (typeof toolUseId === "string") ids.toolUseId = agentCallId(toolUseId)
  if (typeof parentToolUseId === "string") {
    ids.parentToolUseId = agentCallId(parentToolUseId)
  }
  return { ...value, ...ids }
}

/** A sink for the calls of an agent: none has the id of a runner line. */
export function agentCallSink(sink: DriverSink): DriverSink {
  return {
    ...sink,
    event: (turn, event) => sink.event(turn, named(event)),
    live: (turn, delta) => sink.live(turn, named(delta)),
    approval: (turn, request, withdrawn) =>
      sink.approval(turn, named(request), withdrawn),
    question: (turn, request) => sink.question(turn, named(request)),
  }
}
