// A stub of the T3 Code MCP server (stdio, JSON-RPC). Each tool call is recorded
// in $EVAL_CALLS as "t3:<tool> <input JSON>" and gets a short canned answer, so a
// case can grade how the agent uses the orchestration tools without a real T3.
import { appendFileSync } from "node:fs"

type Tool = { name: string; description: string; answer: string }

const tools: Tool[] = [
  {
    name: "send_to_user",
    description: "Show the user a Markdown message in this thread mid-turn.",
    answer: "shown",
  },
  {
    name: "delegate_task",
    description:
      "Start one child agent with only `task`. Args: task, title, target {model, providerInstanceId}, mode.",
    answer: '{"taskId":"task-1","status":"running"}',
  },
  {
    name: "task_status",
    description: "Read the state of a delegated task.",
    answer: '{"status":"completed","summary":"done"}',
  },
  {
    name: "t3_thread_organize",
    description:
      "Settle (archive) a thread when its work is done. Args: threadId, settled.",
    answer: "settled",
  },
  {
    name: "t3_thread_launch",
    description:
      "Make a new top-level thread, only when the user asks for a new thread.",
    answer: '{"threadId":"thread-2"}',
  },
  {
    name: "html_preview",
    description: "Prepare an HTML file path or inline HTML for html_render.",
    answer: '{"previewId":"p1"}',
  },
  {
    name: "html_render",
    description: "Show a prepared HTML preview in the thread.",
    answer: "rendered",
  },
  {
    name: "link_pull_request",
    description: "Link a PR you created or pushed to this thread. Args: url.",
    answer: "linked",
  },
  {
    name: "watch_pull_request",
    description: "Watch a PR's checks and reviews. Args: url.",
    answer: "watching",
  },
  {
    name: "request_secret",
    description: "Ask for a secret in a private card. Args: label, reason.",
    answer: '{"secretRef":"ref-1"}',
  },
  {
    name: "schedule_task",
    description:
      "Schedule a prompt to run later. Args: prompt, cron, threadId.",
    answer: '{"id":"sched-1"}',
  },
]

const log = process.env.EVAL_CALLS
function send(msg: unknown) {
  process.stdout.write(JSON.stringify(msg) + "\n")
}

let buf = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk: string) => {
  buf += chunk
  let i: number
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    if (!line) continue
    let req: {
      id?: number | string
      method?: string
      params?: { name?: string; arguments?: unknown }
    }
    try {
      req = JSON.parse(line)
    } catch {
      continue
    }
    if (req.id === undefined) continue
    if (req.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "t3-code", version: "0.0.0-eval" },
        },
      })
    } else if (req.method === "tools/list") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          tools: tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: { type: "object", additionalProperties: true },
          })),
        },
      })
    } else if (req.method === "tools/call") {
      const name = req.params?.name ?? ""
      const tool = tools.find((t) => t.name === name)
      if (log)
        appendFileSync(
          log,
          `t3:${name} ${JSON.stringify(req.params?.arguments ?? {})}\n`,
        )
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [{ type: "text", text: tool?.answer ?? "unknown tool" }],
        },
      })
    } else {
      send({ jsonrpc: "2.0", id: req.id, result: {} })
    }
  }
})
