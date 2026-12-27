// One question to Claude Code outside a thread (`Ask`), through the Agent
// SDK: the owner's sign-in, no tool, no setting source, no saved session, and
// a private folder in the data folder as its working folder.
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk"
import { mkdir } from "node:fs/promises"

import type { Ask } from "../ask"

/** The model of each question outside a thread (owner git spec 6.1). */
export const CLAUDE_ASK_MODEL = "claude-haiku-5-5"

/**
 * `claude` gets the JSON answer through its StructuredOutput tool, and a
 * model that answers in text first takes one more turn (model pick spec 5).
 */
const MAX_TURNS = 3

export function makeClaudeAsk(options: {
  /** The working folder. The call makes it. */
  cwd: string
  /** The Claude Code of the runner, when it has its own copy. */
  executable?: string
  /** Runs before each call: puts a removed copy of Claude Code back. */
  before?: () => Promise<void>
  query?: typeof sdkQuery
}): Ask {
  const query = options.query ?? sdkQuery
  return async ({ prompt, schema, signal }) => {
    await mkdir(options.cwd, { recursive: true, mode: 0o700 })
    await options.before?.()
    const abortController = new AbortController()
    const abort = () => abortController.abort()
    if (signal.aborted) abort()
    signal.addEventListener("abort", abort, { once: true })
    try {
      const messages = query({
        prompt,
        options: {
          model: CLAUDE_ASK_MODEL,
          maxTurns: MAX_TURNS,
          cwd: options.cwd,
          settingSources: [],
          strictMcpConfig: true,
          tools: [],
          permissionMode: "default",
          persistSession: false,
          abortController,
          outputFormat: { type: "json_schema", schema },
          ...(options.executable === undefined
            ? {}
            : { pathToClaudeCodeExecutable: options.executable }),
        },
      })
      for await (const message of messages) {
        if (message.type !== "result") continue
        if (message.subtype !== "success") {
          throw new Error(`Claude Code ended with ${message.subtype}.`)
        }
        return message.structured_output
      }
      throw new Error("Claude Code gave no answer.")
    } finally {
      signal.removeEventListener("abort", abort)
    }
  }
}
