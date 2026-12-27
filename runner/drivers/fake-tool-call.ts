// For the fake agents of the tests: one call of a thread tool, with the MCP
// config that the driver gave the agent, as a real agent makes it. The
// answer goes into `tool-calls.jsonl` of the folder of the fake.
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { appendFileSync, readFileSync } from "node:fs"
import { join } from "node:path"

import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js"

/** The MCP server of an agent: HTTP with headers, or a command to start. */
export type FakeMcpServer =
  | { url: string; headers: Record<string, string> }
  | { command: string; args: string[]; env: Record<string, string> }

/**
 * Lists the tools of the server, calls one with `args`, and writes what came
 * back.
 */
export async function callTool(
  folder: string,
  server: FakeMcpServer,
  tool: string,
  args: Record<string, unknown> = {},
) {
  const transport: Transport =
    "url" in server
      ? new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: { headers: server.headers },
        })
      : new StdioClientTransport({ ...server, stderr: "ignore" })
  const client = new Client({ name: "fake-agent", version: "1.0.0" })
  let line: unknown
  try {
    await client.connect(transport)
    const { tools } = await client.listTools()
    const result = await client.callTool({ name: tool, arguments: args })
    line = { tools: tools.map((one) => one.name), result: result.content }
  } catch (error) {
    line = { error: error instanceof Error ? error.message : String(error) }
  } finally {
    await client.close().catch(() => undefined)
  }
  appendFileSync(join(folder, "tool-calls.jsonl"), JSON.stringify(line) + "\n")
}

/** Each tool call of the fake of the folder. */
export function toolCallsOf(folder: string): Record<string, unknown>[] {
  try {
    return readFileSync(join(folder, "tool-calls.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
  } catch {
    return []
  }
}
