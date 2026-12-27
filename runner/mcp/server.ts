// The tool server of the runner (tools for threads spec, section 5.2). One
// `Bun.serve` on 127.0.0.1 at a port that the system picks, with one MCP path
// for each name of `TOOL_SERVERS`: `/mcp/thread`, `/mcp/pr`, `/mcp/chat`
// (runner spec 5.10), `/mcp/automations` (automations spec 5.12), which
// needs a hub, and `/mcp/run` (automations spec 5.7), whose tools only a turn
// of an automation gets. Each request carries the bearer token of one thread, so the
// server keeps no MCP session: each request gets a new
// MCP server and a new stateless transport, as the MCP SDK 1.32.2 asks ("a
// stateless transport cannot be reused across requests").
//
// The checks run in this order, each before the next can answer:
// 1. An `Origin` header gets 403: only a browser sends one (DNS rebinding).
// 2. A `Host` other than `127.0.0.1:<port>` gets 403.
// 3. No token, or a token that the registry does not know, gets 401.
// 4. A thread with no turn that runs gets 401 (the live-turn gate).
// So a web page learns nothing of a token, and a token works only while its
// turn runs.
//
// The server never logs a header, a token or the body of a request.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"

import { mayChange } from "../tools/modes"
import {
  TOOL_SERVERS,
  type Caller,
  type ThreadTool,
  type ToolRunner,
  type ToolServerName,
} from "../tools/tool"

import type { AutomationFrom } from "@jrnxf/tiller/chat/protocol"

import type { ToolServerAccess } from "../queue/types"
import type { SecretValues } from "../secrets/values"
import type { TokenRegistry } from "./registry"

/** The runner core as the tool server reads it. */
export type ToolServerRunner = ToolRunner

export type ToolServerOptions = {
  registry: TokenRegistry
  /** The tools of each path. */
  tools: Record<ToolServerName, readonly ThreadTool[]>
  /** The text that each path gives the agent at `initialize`. */
  instructions?: Partial<Record<ToolServerName, string>>
  /**
   * The runner is paired with a hub now, so it serves the `automations`
   * tools. Left out: it has no hub.
   */
  paired?: () => boolean
  /** A log line. It never holds a header, a token or a body. */
  log?: (line: string) => void
  /** The port. 0, the default, lets the system pick a free one. */
  port?: number
  /**
   * The live secret values (secret prompt spec 5.7). The redact of the
   * access of a thread marks each whole live value of that thread.
   */
  secrets?: SecretValues
}

export type ToolServer = {
  /** `http://127.0.0.1:<port>`. */
  readonly url: string
  readonly port: number
  /**
   * The runner core. The server listens before the core starts, because the
   * restart rule of the core can resume a cut turn at once. Until then, each
   * token gets 401.
   */
  bind(runner: ToolServerRunner): void
  /**
   * A new token of the thread with the URL of each path. `automation` gives
   * the automation of the turn that runs or starts now. Left out: no turn of
   * the thread has one.
   */
  access(
    thread: string,
    automation?: () => AutomationFrom | null,
  ): ToolServerAccess
  /** Stops the server, ends its open requests, and stops each token. */
  stop(): Promise<void>
}

/** The largest body of a request. A tool input is small. */
const maxBodyBytes = 1_000_000

const version = "1.0.0"

function plain(
  status: number,
  message: string,
  headers?: Record<string, string>,
) {
  return new Response(`${message}\n`, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...headers },
  })
}

function bearer(header: string | null): string | null {
  if (header === null) return null
  const match = /^Bearer ([A-Za-z0-9_~-]+)$/.exec(header)
  return match?.[1] ?? null
}

function serverOf(path: string): ToolServerName | null {
  for (const name of TOOL_SERVERS) if (path === `/mcp/${name}`) return name
  return null
}

function text(value: string) {
  return { content: [{ type: "text" as const, text: value }] }
}

function errorResult(message: string) {
  return { ...text(message), isError: true }
}

/**
 * The id of the tool call, which Claude Code puts in the `_meta` of the
 * request. Text of the caller, so only a plain id passes.
 */
function toolUseIdOf(meta: unknown): string | null {
  if (typeof meta !== "object" || meta === null) return null
  const id = (meta as Record<string, unknown>)["claudecode/toolUseId"]
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.split("\n")[0] ?? message
}

export function startToolServer(options: ToolServerOptions): ToolServer {
  const { registry, secrets } = options
  const paired = options.paired ?? (() => false)
  const write = options.log ?? ((line: string) => console.log(line))
  const log = (line: string) => write(registry.redact(line))
  let runner: ToolServerRunner | null = null
  let host = ""

  /** The tools of the `run` server in a turn of this automation. */
  function runTools(automation: AutomationFrom | null): readonly ThreadTool[] {
    if (automation === null) return []
    return options.tools.run.filter(
      ({ serves }) => serves?.(automation) ?? true,
    )
  }

  /** The MCP server of one request, for one caller. */
  function mcpFor(
    name: ToolServerName,
    original: Caller,
    token: string,
    bound: ToolServerRunner,
    signal: AbortSignal,
  ): McpServer {
    const instructions = options.instructions?.[name]
    const mcp = new McpServer(
      { name, version },
      {
        capabilities: { tools: {} },
        ...(instructions === undefined ? {} : { instructions }),
      },
    )
    // A child thread gets no `thread.start` (spec 5.6, the depth limit).
    const all =
      name === "run" ? runTools(original.automation) : options.tools[name]
    const tools = all.filter(
      (tool) => !(tool.parentsOnly === true && original.parent !== null),
    )
    if (tools.length === 0) {
      mcp.server.setRequestHandler(ListToolsRequestSchema, () => ({
        tools: [],
      }))
    }
    for (const tool of tools) {
      mcp.registerTool(
        tool.name,
        {
          description: tool.description,
          inputSchema: tool.input,
          ...(tool.changes === "approval"
            ? { annotations: { destructiveHint: true } }
            : {}),
        },
        async (input: unknown, extra: { _meta?: unknown }) => {
          // Parsing and validation can outlive a turn. A later turn of
          // this driver reuses the token but cannot inherit this call.
          const caller =
            registry.resolve(token) === original.thread
              ? bound.caller(original.thread)
              : null
          if (
            caller === null ||
            caller.turn !== original.turn ||
            original.signal.aborted
          ) {
            return errorResult("The calling turn ended.")
          }
          // Rule 5 by the rank of the mode, not by its name: the narrowest
          // mode of the driver runs no change.
          if (tool.changes && !mayChange(caller.modes, caller.mode)) {
            return errorResult(
              `The thread is in the mode "${caller.mode}", which runs no tool that changes something. Ask the owner to change the mode.`,
            )
          }
          try {
            const result = await tool.handler(input as never, {
              caller,
              runner: bound,
              signal: AbortSignal.any([signal, original.signal]),
              toolUseId: toolUseIdOf(extra._meta),
            })
            return result.ok
              ? text(JSON.stringify(result.value))
              : errorResult(result.message)
          } catch (error) {
            log(
              `The tool ${name}.${tool.name} failed: ${firstLine(error).replaceAll(token, "[redacted]")}`,
            )
            return errorResult("The tool failed.")
          }
        },
      )
    }
    return mcp
  }

  async function handle(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname
    const name = serverOf(path)
    // Only a known path goes into a log line: the path is text of the caller.
    const where = name === null ? "another path" : path
    const refuse = (status: number, message: string, why: string) => {
      log(`The tool server refused a request on ${where}: ${status}, ${why}.`)
      return plain(status, message)
    }
    if (request.headers.has("origin")) {
      return refuse(403, "A request from a browser is refused.", "an Origin")
    }
    if (request.headers.get("host") !== host) {
      return refuse(403, "This host is refused.", "a wrong Host")
    }
    if (name === null) return refuse(404, "No such path.", "no such path")
    if (name === "automations" && !paired()) {
      return refuse(404, "This runner has no hub.", "no hub")
    }
    const token = bearer(request.headers.get("authorization"))
    const thread = token === null ? null : registry.resolve(token)
    if (token === null || thread === null) {
      return refuse(401, "The token names no thread.", "no known token")
    }
    const caller = runner?.caller(thread) ?? null
    if (runner === null || caller === null) {
      return refuse(401, "This thread has no turn that runs.", "no live turn")
    }
    // No session, so no stream to open (GET) and none to end (DELETE).
    if (request.method !== "POST") {
      return plain(405, "Only POST.", { allow: "POST" })
    }
    const mcp = mcpFor(name, caller, token, runner, request.signal)
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: maxBodyBytes,
    })
    try {
      await mcp.connect(transport)
      const response = await transport.handleRequest(request)
      if (response.body === null) return response
      // SDK errors can echo caller input too. Scrub the entire JSON reply.
      const body = await response.text()
      const clean = registry.redact(body.replaceAll(token, "[redacted]"))
      const headers = new Headers(response.headers)
      headers.delete("content-length")
      return new Response(clean, { status: response.status, headers })
    } finally {
      void mcp.close().catch(() => undefined)
    }
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    // A long call (`thread.wait`) holds its request with no byte. Bun closes
    // a quiet connection after 10s by default.
    idleTimeout: 0,
    maxRequestBodySize: maxBodyBytes,
    async fetch(request) {
      try {
        return await handle(request)
      } catch (error) {
        log(`The tool server failed a request: ${firstLine(error)}`)
        return plain(500, "The tool server failed.")
      }
    },
  })
  const port = server.port
  if (port === undefined) throw new Error("The tool server has no port.")
  host = `127.0.0.1:${port}`
  const url = `http://${host}`

  return {
    url,
    port,
    bind(bound) {
      runner = bound
    },
    access(thread, automation = () => null) {
      return {
        urls: {
          thread: `${url}/mcp/thread`,
          pr: `${url}/mcp/pr`,
          chat: `${url}/mcp/chat`,
          get automations() {
            return paired() ? `${url}/mcp/automations` : undefined
          },
          get run() {
            const names = runTools(automation()).map((tool) => tool.name)
            return names.length === 0
              ? undefined
              : `${url}/mcp/run?tools=${names.join(",")}`
          },
        },
        token: registry.issue(thread),
        redact: secrets
          ? (text: string) => secrets.redact(thread, registry.redact(text))
          : registry.redact,
        ...(secrets
          ? {
              hold: (text: string) => secrets.hold(thread, text),
              live: () => secrets.live(thread),
            }
          : {}),
      }
    },
    async stop() {
      registry.revokeAll()
      runner = null
      await server.stop(true)
    },
  }
}
