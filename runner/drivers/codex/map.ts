// The map of Codex app-server notifications to the events of a turn (more
// drivers spec, section 5.4). It reads with loose schemas, and it skips a
// kind that it does not know, with one log line per kind (rule 4).

import { TOOL_SERVERS, type ToolServerName } from "../../tools/tool"
import {
  agentMessageItem,
  commandItem,
  deltaNotice,
  dynamicToolItem,
  fileChangeItem,
  itemNotice,
  mcpToolItem,
  planNotice,
  reasoningItem,
  tokenUsageNotice,
  webSearchItem,
} from "./schema"

import type {
  DeltaEvent,
  JsonObject,
  PlanEvent,
  StoredEventBody,
  TokenCounts,
} from "@jrnxf/tiller/chat/protocol"

export type MapOut =
  | { kind: "event"; event: StoredEventBody }
  | { kind: "live"; delta: DeltaEvent }

type Step = {
  step: number
  kind: "text" | "thinking" | "tool"
  toolUseId: string
  startedAt: number
  /** The live outputs that Codex sent for the step. */
  outputs: number
}

// Codex sends this many live outputs for one command, and then none until
// the command ends (measured with Codex 0.172.0).
const outputsMax = 10_000

/**
 * The Codex name of a server of the tools for threads. Codex merges a
 * `config` entry into the owner's own `[mcp_servers.<name>]` of the same
 * name, so a plain `pr` met an owner's stdio `pr` and Codex 0.167.1 refused
 * `thread/start` ("url is not supported for stdio"). T3 Code names its one
 * server after the product too (`t3-code`). The prefix stays
 * out of the stored events: a tool call reads as `mcp__thread__start`, as
 * it does for Claude.
 */
export function codexServerName(name: ToolServerName): string {
  return `tiller_${name}`
}

const runnerServers = new Map<string, string>(
  TOOL_SERVERS.map((name) => [codexServerName(name), name]),
)

/** The name of a tool of an MCP server in the events, as Claude has it. */
export const toolName = (server: string, tool: string) =>
  `mcp__${runnerServers.get(server) ?? server}__${tool}`

/** The notifications of a turn, each with the turn id it names. */
export const turnMethods = new Set([
  "item/started",
  "item/completed",
  "item/agentMessage/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
  "item/reasoning/summaryPartAdded",
  "item/commandExecution/outputDelta",
  "item/fileChange/outputDelta",
  "turn/plan/updated",
  "turn/diff/updated",
  "thread/tokenUsage/updated",
])

// The kinds that need no event: the message of the user is the entry of the
// queue, and the plan item holds the steps of `turn/plan/updated`.
const silent = new Set(["userMessage", "plan"])

const planStates: Record<string, PlanEvent["items"][number]["state"]> = {
  pending: "pending",
  inProgress: "in_progress",
  completed: "completed",
}

export const noTokens = (): TokenCounts => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
})

function asObject(value: unknown): JsonObject {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as JsonObject
  }
  return value === undefined || value === null
    ? {}
    : ({ arguments: value } as unknown as JsonObject)
}

// Codex runs each command as `<shell> -lc <script>`, with the script quoted
// as one shell word only where it needs quotes, and its own client shows the
// script.
const loginShell = /^(?:\/\S*\/)?(?:ba|z)?sh -lc (.+)$/s

/**
 * The script of a login shell command, as Codex shows it. Anything that is
 * not one plain shell word after `-lc` shows in full, so the owner never
 * reads a wrong command.
 */
export function innerCommand(command: string): string {
  const word = loginShell.exec(command)?.[1]
  return (word === undefined ? null : shellWord(word)) || command
}

// The value of one shell word with no expansion: safe bare characters,
// '...', "..." and a backslash escape. Null for anything else.
function shellWord(text: string): string | null {
  let out = ""
  let at = 0
  while (at < text.length) {
    const char = text.charAt(at)
    if (char === "'") {
      const end = text.indexOf("'", at + 1)
      if (end < 0) return null
      out += text.slice(at + 1, end)
      at = end + 1
    } else if (char === '"') {
      at += 1
      for (;;) {
        const one = text.charAt(at)
        if (one === "" || one === "$" || one === "`") return null
        at += 1
        if (one === '"') break
        const next = text.charAt(at)
        if (one === "\\" && next === "\n") return null
        if (one === "\\" && /^[$`"\\]$/.test(next)) {
          out += next
          at += 1
        } else {
          out += one
        }
      }
    } else if (char === "\\") {
      const next = text.charAt(at + 1)
      if (next === "" || next === "\n") return null
      out += next
      at += 2
    } else if (/^[\w@%+=:,./-]$/.test(char)) {
      out += char
      at += 1
    } else {
      return null
    }
  }
  return out
}

function stringify(value: unknown) {
  return typeof value === "string" ? value : JSON.stringify(value)
}

/** The tool name, input, output and error of a tool item, by its kind. */
function toolOf(
  type: string,
  item: unknown,
): {
  name: string
  input: JsonObject
  output: string
  isError: boolean
} | null {
  switch (type) {
    case "commandExecution": {
      const one = commandItem.safeParse(item)
      if (!one.success) return null
      const { command, status, aggregatedOutput, exitCode } = one.data
      const code = exitCode ?? null
      const text = aggregatedOutput ?? ""
      return {
        name: "Bash",
        input: { command: innerCommand(command) },
        // The last line says how a failed command ended, as Claude Code writes
        // it, so its terminal shows the exit code.
        output:
          code === null || code === 0
            ? text
            : `${text.replace(/\n$/, "")}\nExit code ${code}`,
        isError:
          status === "failed" ||
          status === "declined" ||
          (code !== null && code !== 0),
      }
    }
    case "fileChange": {
      const one = fileChangeItem.safeParse(item)
      if (!one.success) return null
      const changes = one.data.changes.map(({ path, kind, diff }) => ({
        path,
        kind: kind.type,
        diff,
      }))
      const only = changes.length === 1 ? changes[0] : undefined
      return {
        name: only ? "Edit" : "MultiEdit",
        input: only ? { file_path: only.path, changes } : { changes },
        output: changes.map((c) => `${c.kind} ${c.path}`).join("\n"),
        isError: one.data.status === "failed" || one.data.status === "declined",
      }
    }
    case "mcpToolCall": {
      const one = mcpToolItem.safeParse(item)
      if (!one.success) return null
      const { server, tool, result, error, status } = one.data
      return {
        name: toolName(server, tool),
        input: asObject(one.data.arguments),
        output:
          error?.message ??
          (result?.content ?? [])
            .map((part) =>
              typeof part === "object" &&
              part !== null &&
              "text" in part &&
              typeof part.text === "string"
                ? part.text
                : stringify(part),
            )
            .join("\n"),
        isError: Boolean(error) || status === "failed",
      }
    }
    case "dynamicToolCall": {
      const one = dynamicToolItem.safeParse(item)
      if (!one.success) return null
      const { tool, contentItems, success, status } = one.data
      return {
        name: tool,
        input: asObject(one.data.arguments),
        output: (contentItems ?? [])
          .map((part) => part.text ?? `[${part.type}]`)
          .join("\n"),
        isError: success === false || status === "failed",
      }
    }
    case "webSearch": {
      const one = webSearchItem.safeParse(item)
      if (!one.success) return null
      return {
        name: "WebSearch",
        input: { query: one.data.query },
        output: "",
        isError: false,
      }
    }
    default:
      return null
  }
}

export function makeCodexMap(options: {
  now: () => number
  /** The number of the first step. Steps count across the turns. */
  nextStep: number
  log: (line: string) => void
}) {
  const { now, log } = options
  let nextStep = options.nextStep
  const open = new Map<string, Step>()
  // The last payload of each open item, for the approval that names it.
  const items = new Map<string, unknown>()
  let lastModelStep: number | null = null
  let text: string | null = null
  let usage = noTokens()
  const skipped = new Set<string>()

  function skip(kind: string) {
    if (skipped.has(kind)) return
    skipped.add(kind)
    log(`runner: skipped Codex ${kind}`)
  }

  function begin(id: string, type: string, item: unknown): MapOut[] {
    items.set(id, item)
    if (open.has(id)) return []
    if (type === "agentMessage" || type === "reasoning") {
      const kind = type === "agentMessage" ? "text" : "thinking"
      const step = nextStep++
      open.set(id, { step, kind, toolUseId: id, startedAt: now(), outputs: 0 })
      lastModelStep = step
      return [{ kind: "event", event: { type: "step.start", step, kind } }]
    }
    const tool = toolOf(type, item)
    if (tool === null) {
      if (!silent.has(type)) skip(type)
      return []
    }
    const step = nextStep++
    open.set(id, {
      step,
      kind: "tool",
      toolUseId: id,
      startedAt: now(),
      outputs: 0,
    })
    return [
      {
        kind: "event",
        event: {
          type: "step.start",
          step,
          kind: "tool",
          toolName: tool.name,
          toolUseId: id,
        },
      },
      {
        kind: "event",
        event: {
          type: "tool.input",
          step,
          toolName: tool.name,
          toolUseId: id,
          input: tool.input,
        },
      },
    ]
  }

  function end(id: string, type: string, item: unknown): MapOut[] {
    const out = begin(id, type, item)
    const step = open.get(id)
    items.delete(id)
    if (step === undefined) return out
    open.delete(id)
    const durationMs = Math.max(0, now() - step.startedAt)
    if (step.kind === "tool") {
      const tool = toolOf(type, item)
      const isError = tool?.isError ?? false
      out.push(
        {
          kind: "event",
          event: {
            type: "tool.result",
            step: step.step,
            toolUseId: id,
            isError,
            output: tool?.output ?? "",
          },
        },
        {
          kind: "event",
          event: {
            type: "step.end",
            step: step.step,
            kind: "tool",
            status: isError ? "error" : "done",
            durationMs,
          },
        },
      )
      return out
    }
    let body: string | undefined
    if (step.kind === "text") {
      const one = agentMessageItem.safeParse(item)
      if (one.success) {
        body = one.data.text
        text = body
      }
    } else {
      const one = reasoningItem.safeParse(item)
      if (one.success) body = one.data.summary.join("\n\n")
    }
    out.push({
      kind: "event",
      event: {
        type: "step.end",
        step: step.step,
        kind: step.kind,
        status: "done",
        durationMs,
        ...(body === undefined ? {} : { text: body }),
      },
    })
    return out
  }

  function delta(params: unknown, kind: "text" | "thinking" | "tool") {
    const one = deltaNotice.safeParse(params)
    const step = one.success ? open.get(one.data.itemId) : undefined
    if (!one.success || step === undefined || step.kind !== kind) return []
    if (kind === "tool") step.outputs += 1
    const out: MapOut[] = [
      kind === "tool"
        ? {
            kind: "live",
            delta: {
              type: "tool.output",
              step: step.step,
              toolUseId: step.toolUseId,
              text: one.data.delta,
              ...(step.outputs === outputsMax ? { last: true } : {}),
              stored: false,
            },
          }
        : {
            kind: "live",
            delta: {
              type: kind === "text" ? "text.delta" : "thinking.delta",
              step: step.step,
              text: one.data.delta,
              stored: false,
            },
          },
    ]
    return out
  }

  return {
    /**
     * The events of one notification of a turn. Null for a method that the
     * map does not know.
     */
    notification(method: string, params: unknown): MapOut[] | null {
      switch (method) {
        case "item/started":
        case "item/completed": {
          const one = itemNotice.safeParse(params)
          if (!one.success) {
            skip(method)
            return []
          }
          const { id, type } = one.data.item
          return method === "item/started"
            ? begin(id, type, one.data.item)
            : end(id, type, one.data.item)
        }
        case "item/agentMessage/delta":
          return delta(params, "text")
        case "item/reasoning/summaryTextDelta":
          return delta(params, "thinking")
        case "item/commandExecution/outputDelta":
        case "item/fileChange/outputDelta":
          return delta(params, "tool")
        // The summary is the text that Codex shows the user.
        case "item/reasoning/textDelta":
        case "item/reasoning/summaryPartAdded":
          return []
        case "turn/plan/updated": {
          const one = planNotice.safeParse(params)
          if (!one.success) {
            skip(method)
            return []
          }
          const { plan, explanation } = one.data
          const event: PlanEvent = {
            type: "plan",
            items: plan.map(({ step, status }) => ({
              text: step,
              state: planStates[status] ?? "pending",
            })),
            ...(explanation ? { note: explanation } : {}),
          }
          return [{ kind: "event", event }]
        }
        case "thread/tokenUsage/updated": {
          const one = tokenUsageNotice.safeParse(params)
          if (!one.success) {
            skip(method)
            return []
          }
          const last = one.data.tokenUsage.last
          const counts: TokenCounts = {
            inputTokens: Math.max(0, last.inputTokens - last.cachedInputTokens),
            outputTokens: last.outputTokens,
            cacheReadTokens: last.cachedInputTokens,
            cacheCreationTokens: last.cacheWriteInputTokens ?? 0,
            thinkingTokens: last.reasoningOutputTokens,
          }
          usage = {
            inputTokens: usage.inputTokens + counts.inputTokens,
            outputTokens: usage.outputTokens + counts.outputTokens,
            cacheReadTokens: usage.cacheReadTokens + counts.cacheReadTokens,
            cacheCreationTokens:
              usage.cacheCreationTokens + counts.cacheCreationTokens,
            thinkingTokens: usage.thinkingTokens + counts.thinkingTokens,
          }
          if (lastModelStep === null) return []
          return [
            {
              kind: "event",
              event: { type: "step.usage", step: lastModelStep, ...counts },
            },
          ]
        }
        case "turn/diff/updated":
          skip(method)
          return []
        default:
          return null
      }
    },
    /** Ends each step that is still open, at the end of the turn. */
    close(status: "stopped" | "error" | "dropped"): MapOut[] {
      const out: MapOut[] = []
      for (const step of open.values()) {
        out.push({
          kind: "event",
          event: {
            type: "step.end",
            step: step.step,
            kind: step.kind,
            status,
            durationMs: Math.max(0, now() - step.startedAt),
          },
        })
      }
      open.clear()
      items.clear()
      return out
    },
    /** The step and the last payload of an open item. */
    lookup(itemId: string): { step: number | null; item: unknown } {
      return {
        step: open.get(itemId)?.step ?? null,
        item: items.get(itemId) ?? null,
      }
    },
    /**
     * A line for the owner, as a tool step that failed: the runner
     * answered a request of Codex by itself.
     * The page shows it as a line in view, by its id (`isRunnerLineId`).
     */
    notice(
      toolName: string,
      toolUseId: string,
      text: string,
    ): StoredEventBody[] {
      const step = nextStep++
      return [
        { type: "step.start", step, kind: "tool", toolName, toolUseId },
        { type: "tool.input", step, toolName, toolUseId, input: {} },
        { type: "tool.result", step, toolUseId, isError: true, output: text },
        {
          type: "step.end",
          step,
          kind: "tool",
          status: "error",
          durationMs: 0,
        },
      ]
    },
    /** Starts the count of a new turn. */
    reset() {
      open.clear()
      items.clear()
      lastModelStep = null
      text = null
      usage = noTokens()
    },
    text: () => text,
    usage: () => usage,
    nextStep: () => nextStep,
  }
}
