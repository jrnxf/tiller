// For the driver tests: the real tool server and token registry, with one
// tool `whoami` that names the calling thread, as the server knows it from
// the token. Each thread has a live turn, so no call meets the turn gate.
import { z } from "zod"

import { makeTokenRegistry } from "../mcp/registry"
import { startToolServer, type ToolServerRunner } from "../mcp/server"
import { defineTool, ok } from "../tools/tool"

export function startFakeToolServer() {
  const registry = makeTokenRegistry()
  const whoami = defineTool({
    name: "whoami",
    description: "Names the calling thread.",
    input: z.object({}),
    changes: false,
    async handler(_input, { caller }) {
      return ok({ thread: caller.thread })
    },
  })
  const lines: string[] = []
  const server = startToolServer({
    registry,
    tools: { thread: [whoami], pr: [], chat: [], automations: [] },
    log: (line) => lines.push(line),
  })
  // The tool reads only the caller, so the rest of the runner stays out.
  const runner = {
    caller: (thread: string) => ({
      thread,
      turn: "turn-1",
      signal: new AbortController().signal,
      mode: "auto",
      modes: null,
      parent: null,
    }),
  } as unknown as ToolServerRunner
  server.bind(runner)
  return { server, registry, lines }
}

/** The thread that a `whoami` answer of `tool-calls.jsonl` names. */
export function calledAs(call: Record<string, unknown> | undefined): unknown {
  const content = call?.["result"] as { text?: string }[] | undefined
  const text = content?.[0]?.text
  return text === undefined
    ? call
    : (JSON.parse(text) as { thread: string }).thread
}
