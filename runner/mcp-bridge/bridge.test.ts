import { expect, test } from "bun:test"
import { PassThrough } from "node:stream"

import { startFakeToolServer } from "../drivers/fake-tool-server"
import { runBridge } from "./bridge"

// Bug: an ACP agent writes a tool call and closes stdin at once, and the
// bridge closes its connection first, so the call aborts with no answer.
test("a tool call written just before stdin closes still gets its answer", async () => {
  const { server } = startFakeToolServer()
  try {
    const access = server.access("thread-a")
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    let text = ""
    stdout.on("data", (chunk) => (text += String(chunk)))
    const run = runBridge({
      env: {
        TILLER_MCP_URL: access.urls.thread,
        TILLER_MCP_TOKEN: access.token,
      },
      stdin,
      stdout,
      warn: () => undefined,
    })
    const send = (message: unknown) =>
      stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", ...(message as object) })}\n`,
      )
    send({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "agent", version: "1" },
      },
    })
    send({
      id: 2,
      method: "tools/call",
      params: { name: "whoami", arguments: {} },
    })
    stdin.end()
    expect(await run).toBe(0)
    const answers = text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { id: number; result?: unknown })
    expect(answers.find((one) => one.id === 2)?.result).toBeDefined()
  } finally {
    await server.stop()
  }
})
