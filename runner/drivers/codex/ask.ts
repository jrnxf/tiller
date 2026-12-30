// One question to Codex outside a thread (`Ask`): an app-server process of
// its own, one ephemeral Codex thread, and one turn whose answer has the
// shape of a JSON schema. The process ends with the answer or the abort.
//
// The thread is isolated, so the model has no tool. As a second lock, the call
// answers each request of Codex with an error, and ends the read at the first
// item that is not text.
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { checkCodex, installCodex } from "../../providers/codex"
import { NoReader, type Ask } from "../ask"
import { startCodex } from "./rpc"
import {
  agentMessageItem,
  isolatedOpened,
  itemNotice,
  turnNotice,
  turnStarted,
} from "./schema"

/** The first Codex CLI with an isolated thread. */
const MIN_ISOLATED_VERSION = "0.179.0"

/** The items of a turn that reads and answers. Each other one is a tool. */
const TEXT_ITEMS: ReadonlySet<string> = new Set([
  "userMessage",
  "agentMessage",
  "reasoning",
  "contextCompaction",
])

export function makeCodexAsk(options: {
  /** The path of the Codex CLI, or null when it is not installed. */
  path: () => string | null
  /**
   * The model of the question. With none, Codex takes its default. When it
   * gives null, the account has no such model, and nobody answers.
   */
  model?: () => string | null
  log?: (line: string) => void
}): Ask {
  return async ({ prompt, schema, signal }) => {
    signal.throwIfAborted()
    const path = options.path()
    if (path === null) throw new NoReader(installCodex)
    const model = options.model?.()
    if (model === null) throw new NoReader("Codex has no small model.")
    const cwd = await mkdtemp(join(tmpdir(), "tiller-codex-ask-"))
    const answer = Promise.withResolvers<string>()
    // The start can fail first, and then nobody waits for the answer.
    answer.promise.catch(() => undefined)
    let text = ""
    let rpc: ReturnType<typeof startCodex> | null = null
    const stop = () => {
      answer.reject(new Error("The read was stopped."))
      void rpc?.close()
    }
    try {
      signal.throwIfAborted()
      const live = startCodex(path, {
        cwd,
        env: { ...process.env, TMPDIR: cwd },
        // The default log prints the method only, never the text.
        ...(options.log === undefined ? {} : { log: options.log }),
        handle(message) {
          // A request of Codex, such as an approval: `startCodex` refuses it.
          if (message.id !== undefined) return false
          if (message.method === "turn/completed") {
            const done = turnNotice.safeParse(message.params)
            if (done.success && done.data.turn.status === "completed") {
              answer.resolve(text)
            } else answer.reject(new Error("The Codex turn failed."))
            return true
          }
          if (!message.method.startsWith("item/")) return true
          const notice = itemNotice.safeParse(message.params)
          if (!notice.success) return true
          const { item } = notice.data
          if (!TEXT_ITEMS.has(item.type)) {
            answer.reject(new Error("Codex started a tool."))
          } else if (
            message.method === "item/completed" &&
            item.type === "agentMessage"
          ) {
            text = agentMessageItem.safeParse(item).data?.text ?? text
          }
          return true
        },
      })
      rpc = live
      signal.addEventListener("abort", stop, { once: true })
      void live.exited.then(() => answer.reject(new Error("Codex exited.")))
      if (live.pid === undefined) throw new Error("Codex CLI did not start.")
      const { refused } = await checkCodex(live, { experimentalApi: true })
      if (refused !== null) throw new NoReader(refused.reason)
      // Only an isolated thread has no tool, no MCP server and none of the
      // owner's instructions. Codex takes it with these fields and no config.
      const opened = await live.read(
        "thread/start",
        {
          cwd,
          ...(model === undefined ? {} : { model }),
          ephemeral: true,
          isolatedDynamicTools: true,
          environments: [],
          sandbox: "read-only",
          approvalPolicy: "never",
          baseInstructions: "You answer one question with JSON.",
          developerInstructions: "Call no tool.",
        },
        isolatedOpened,
      )
      // An older Codex drops the field with no word, and the thread has tools.
      if (opened.isolatedDynamicTools !== true) {
        throw new NoReader(
          `Update Codex CLI to ${MIN_ISOLATED_VERSION} or later, or fill in the fields.`,
        )
      }
      await live.read(
        "turn/start",
        {
          threadId: opened.thread.id,
          input: [{ type: "text", text: prompt, text_elements: [] }],
          effort: "low",
          outputSchema: schema,
        },
        turnStarted,
      )
      return JSON.parse(await answer.promise) as unknown
    } finally {
      signal.removeEventListener("abort", stop)
      await rpc?.close()
      await rm(cwd, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
