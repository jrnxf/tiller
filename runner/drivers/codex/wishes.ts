import { PERMISSIONS_TOOL } from "@jrnxf/tiller/chat/protocol"
// The requests of Codex that are no command and no file change: a call of a
// tool of an MCP server, and more permissions (more drivers spec, section
// 5.5). An allow gives only
// what the card shows, so a request that the card cannot show in full gets no
// card. The shapes were measured on Codex CLI 0.172.0.
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"

import { join, rawField, shown, shownCall } from "../shown"
import {
  approvalOptions,
  type Asked,
  asker,
  type AskingAgent,
  type Decision,
  declineLines,
  ELICITATION,
  whyField,
} from "./asks"
import { toolName } from "./map"
import { permissionFields, WRITES } from "./permissions"
import { itemNotice, mcpToolItem } from "./schema"

import type { JsonObject } from "@jrnxf/tiller/chat/protocol"

/** A request with its card, and the answer of Codex for each decision. */
export type Wish = {
  turnId: string
  /** The item that asks, which can have a step in the thread. */
  itemId: string
  asked: (step: number | null, agent: AskingAgent | null) => Asked
  /** No answer stops the agent: the driver interrupts it for a cancel. */
  answer: (decision: Decision) => unknown
  /** What was asked, for the line of a sub-agent that gets no card. */
  wanted: string
}

/**
 * The request of Codex for one call of a tool. It comes as a form of the
 * server with no fields.
 */
const toolRequest = z.looseObject({
  threadId: z.string(),
  turnId: z.string(),
  serverName: z.string(),
  mode: z.literal("form"),
  _meta: z.looseObject({
    codex_approval_kind: z.literal("mcp_tool_call"),
    tool_name: z.string(),
    tool_params: z.record(z.string(), z.unknown()).nullish(),
  }),
  requestedSchema: z.looseObject({ properties: z.strictObject({}) }),
})

/**
 * The names of a server and a tool that a card can show. A server picks the
 * names of its tools: with a space or a mark, one could go on as a sentence of
 * the card and name another server.
 */
const PLAIN_NAME = /^[A-Za-z0-9_.:/-]{1,200}$/

const TOOL_LINE =
  "A request came through Codex to use a tool of an MCP server. The runner declined: it could not show the whole call."

/** The line for a request of the main agent that gets no card. */
export function declineLine(method: string, params: unknown): string {
  if (method === ELICITATION && toolRequest.safeParse(params).success) {
    return TOOL_LINE
  }
  return declineLines[method] ?? `The runner declined Codex ${method}.`
}

/** A call of a tool of an MCP server that runs. */
type ToolCall = {
  threadId: string
  turnId: string
  itemId: string
  server: string
  tool: string
  input: JsonObject
  /** Codex asked for it already. */
  asked: boolean
}

const inputOf = z.record(z.string(), z.unknown())

/** The calls of the tools of MCP servers that run, of each agent. */
export function toolCalls() {
  const calls = new Map<string, ToolCall>()
  return {
    note(method: string, params: unknown) {
      const one = itemNotice.safeParse(params)
      if (!one.success || one.data.item.type !== "mcpToolCall") return
      const { threadId, turnId, item } = one.data
      const key = `${threadId}:${item.id}`
      if (method !== "item/started") {
        calls.delete(key)
        return
      }
      const call = mcpToolItem.safeParse(item)
      const input = inputOf.safeParse(call.data?.arguments ?? {})
      if (!call.success || !input.success) return
      calls.set(key, {
        threadId,
        turnId,
        itemId: item.id,
        server: call.data.server,
        tool: call.data.tool,
        input: input.data as JsonObject,
        asked: false,
      })
    },
    /**
     * The call that a request is for, or null. A server can send a form that
     * says that it is the approval of Codex, and Codex passes it on as it is.
     * So the request counts only for a call that Codex started with this
     * input, and once.
     */
    take(params: unknown): ToolCall | null {
      const one = toolRequest.safeParse(params)
      if (!one.success) return null
      const { threadId, turnId, serverName, _meta: meta } = one.data
      for (const call of calls.values()) {
        const same =
          !call.asked &&
          call.threadId === threadId &&
          call.turnId === turnId &&
          call.server === serverName &&
          call.tool === meta.tool_name &&
          isDeepStrictEqual(call.input, meta.tool_params ?? {})
        if (!same) continue
        call.asked = true
        return call
      }
      return null
    },
  }
}

const TOOL_ANSWERS: Record<Decision, string> = {
  accept: "accept",
  // The card does not offer it: Codex keeps such an answer for the tool with
  // each other input too.
  acceptForSession: "decline",
  decline: "decline",
  cancel: "cancel",
}

/** The card for one call of a tool of an MCP server. */
export function toolWish(call: ToolCall): Wish {
  const { turnId, itemId, server, tool, input } = call
  const plain = PLAIN_NAME.test(server) && PLAIN_NAME.test(tool)
  const options = approvalOptions(null)
  const keys = Object.entries(input)
  return {
    turnId,
    itemId,
    wanted: plain
      ? `asked to use ${tool} (${server})`
      : "asked to use a tool of an MCP server",
    answer: (decision) => ({
      action: TOOL_ANSWERS[decision],
      content: decision === "accept" ? {} : null,
      _meta: null,
    }),
    asked(step, agent) {
      const card = shownCall(
        {
          question: join(asker(agent), ` wants to use ${tool} (${server})`),
          effect: [],
          fields: [
            { label: "Server", value: [server] },
            { label: "Tool", value: [tool] },
            ...(keys.length === 0
              ? [{ label: "Input", value: ["None"] }]
              : keys.map(([key, value]) => rawField(key, value))),
          ],
          options: options.map(({ label }) => [label]),
        },
        input,
      )
      // `shownCall` says in a row of its own that it cut a value.
      const cut = card.fields.some(
        ({ label, raw }) => label === "Cut" && raw !== true,
      )
      if (!plain || cut) return { turnId, declined: TOOL_LINE }
      return {
        turnId,
        ask: {
          step,
          toolName: toolName(server, tool),
          toolUseId: itemId,
          reason: null,
          ...card,
          options,
          body: null,
          calls: 1,
        },
        writes: null,
        keys: [],
      }
    },
  }
}

const permissionRequest = z.looseObject({
  turnId: z.string(),
  itemId: z.string(),
  environmentId: z.literal("local").nullish(),
  reason: z.string().nullish(),
  permissions: z.record(z.string(), z.unknown()),
})

/**
 * The card for a request for more permissions, or null when it cannot show all
 * of them. An allow gives them for the turn that asks, the shortest time that
 * Codex has.
 */
export function permissionWish(params: unknown): Wish | null {
  const one = permissionRequest.safeParse(params)
  if (!one.success) return null
  const { turnId, itemId, reason, permissions } = one.data
  const fields = permissionFields(permissions)
  if (fields === null || fields.length === 0) return null
  const options = approvalOptions(null)
  // Codex sets the permissions of a command when it starts, and a command can
  // outlive its turn (measured on Codex CLI 0.172.0).
  const outlives =
    " A command that starts before then keeps them until it ends."
  return {
    turnId,
    itemId,
    wanted: "asked for more permissions",
    // Codex takes only what it asked for, by the same text.
    answer: (decision) => ({
      permissions: decision === "accept" ? permissions : {},
      scope: "turn",
    }),
    asked: (step, agent) => ({
      turnId,
      ask: {
        step,
        toolName: PERMISSIONS_TOOL,
        toolUseId: itemId,
        input: permissions as JsonObject,
        reason: null,
        ...shown({
          question: join(asker(agent), " wants more permissions."),
          effect: [
            (agent === null
              ? "Allow gives them to Codex until this turn ends. Its sub-agents do not get them."
              : "Allow gives them to this sub-agent only, until its turn ends.") +
              outlives,
          ],
          // The reason comes last: Codex writes it, and a long one would push what
          // an allow gives out of view.
          fields: [...fields, ...whyField(reason)],
          options: options.map(({ label }) => [label]),
        }),
        options,
        body: null,
        calls: 1,
      },
      writes: fields.some(({ label }) => label === WRITES) ? "access" : null,
      keys: [],
    }),
  }
}
