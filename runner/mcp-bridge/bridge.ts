// The stdio bridge of the tools for threads (tools for threads spec, section
// 5.4). An ACP agent that takes only stdio MCP servers starts the runner
// binary with the argument `mcp-bridge`. The bridge relays each JSON-RPC
// line of stdin to one path of the tool server, and each answer back to
// stdout. It ends when stdin closes. T3 Code runs its ACP bridge the same
// way (`AcpMcpStdioBridge.ts`).
//
// The URL and the token come from the environment of the bridge only, never
// from its arguments: `ps` shows each argument to each user of the Mac. The
// bridge writes no token to stderr, and stdout carries only JSON-RPC.

/* oxlint-disable unicorn/prefer-add-event-listener -- an MCP transport takes its handlers only as `on` fields. */

import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import {
  isInitializeRequest,
  isJSONRPCErrorResponse,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  type JSONRPCMessage,
  type RequestId,
} from "@modelcontextprotocol/sdk/types.js"

import type { Readable, Writable } from "node:stream"

/** The JSON-RPC code of an internal error. */
const internalError = -32_603

/**
 * How long the bridge waits for the answers of open requests after stdin
 * ends, as the drivers wait 5s for an agent to stop.
 */
const drainMs = 5_000

export type BridgeOptions = {
  env?: Readonly<Record<string, string | undefined>>
  stdin?: Readable
  stdout?: Writable
  /** A line for the owner. It never holds the token. */
  warn?: (line: string) => void
}

/**
 * Runs the bridge until stdin closes. It resolves with the exit code: 2
 * when the environment names no server.
 */
export async function runBridge(options: BridgeOptions = {}): Promise<number> {
  const env = options.env ?? process.env
  const url = env["TILLER_MCP_URL"] ?? ""
  const token = env["TILLER_MCP_TOKEN"] ?? ""
  const warn = (line: string) => {
    const clean = token === "" ? line : line.replaceAll(token, "[redacted]")
    ;(options.warn ?? ((one: string) => process.stderr.write(`${one}\n`)))(
      `mcp-bridge: ${clean}`,
    )
  }
  let target: URL
  try {
    target = new URL(url)
  } catch {
    warn("TILLER_MCP_URL must name the URL of a tool server.")
    return 2
  }
  if (token === "") {
    warn("TILLER_MCP_TOKEN must hold the token of the thread.")
    return 2
  }

  const stdin = options.stdin ?? process.stdin
  const local = new StdioServerTransport(
    stdin,
    options.stdout ?? process.stdout,
  )
  const remote = new StreamableHTTPClientTransport(target, {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  })
  // The ids of the `initialize` requests, so the protocol version of the
  // answer goes on each later request, as an MCP client sends it.
  const initializing = new Set<RequestId>()

  // The ids of the requests that have no answer yet.
  const pending = new Set<RequestId>()
  let drained: (() => void) | null = null
  function answered(id: RequestId) {
    pending.delete(id)
    if (pending.size === 0) drained?.()
  }

  const done = Promise.withResolvers<void>()
  let closed = false
  // A request that went out before stdin ended still gets its answer, up
  // to a short limit, before the bridge closes its connection.
  async function end() {
    if (closed) return
    closed = true
    if (pending.size > 0) {
      const all = Promise.withResolvers<void>()
      drained = all.resolve
      const limit = setTimeout(all.resolve, drainMs)
      await all.promise
      clearTimeout(limit)
    }
    await remote.close().catch(() => undefined)
    done.resolve()
  }

  /**
   * The error answer of a request that did not reach the tool server. The
   * `onerror` of the transport has written the line of the failure.
   */
  function fail(message: JSONRPCMessage, error: unknown) {
    if (!isJSONRPCRequest(message)) return
    const text = firstLine(error)
    void local
      .send({
        jsonrpc: "2.0",
        id: message.id,
        error: {
          code: internalError,
          message: `The tool server did not answer: ${text}`,
        },
      })
      .catch(() => undefined)
      .finally(() => answered(message.id))
  }

  local.onmessage = (message) => {
    if (isJSONRPCRequest(message)) pending.add(message.id)
    if (isInitializeRequest(message) && isJSONRPCRequest(message)) {
      initializing.add(message.id)
    }
    remote.send(message).catch((error: unknown) => fail(message, error))
  }
  local.onerror = (error) => warn(`stdin: ${firstLine(error)}`)
  remote.onmessage = (message) => {
    if (isJSONRPCResultResponse(message) && initializing.delete(message.id)) {
      const version = message.result["protocolVersion"]
      if (typeof version === "string") remote.setProtocolVersion(version)
    }
    const id =
      isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)
        ? message.id
        : undefined
    void local
      .send(message)
      .catch(() => undefined)
      .finally(() => {
        if (id !== undefined) answered(id)
      })
  }
  remote.onerror = (error) => warn(firstLine(error))

  stdin.once("end", () => void end())
  stdin.once("close", () => void end())
  await remote.start()
  await local.start()
  await done.promise
  return 0
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.split("\n")[0] ?? message
}
