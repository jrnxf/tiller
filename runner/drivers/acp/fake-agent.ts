// A fake ACP agent: one JSON line per expected client message. A step can
// send agent requests or notifications, leave a request open, answer an open
// request, or exit.
//
// A message takes the first unused step of its method, or for a reply of the
// client the first unused reply step that equals it. A message with no step
// exits with code 2. The steps are one script for each process that the
// folder starts, one after the other: a later process takes the steps that
// an earlier one left. Each message that came is a line of `received.jsonl`,
// with no `jsonrpc` field. A prompt that comes while another one is open
// adds the line `{"overlap":"session/prompt"}`. The ids of the prompts with
// no answer yet are in `open-prompts.json`.
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { callTool } from "../fake-tool-call"

import type { McpServer } from "@agentclientprotocol/sdk"

type Answer = {
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

export type FakeAcpStep = ({ method: string } | { reply: unknown }) &
  Answer & {
    /** Waits this long before the step does anything. */
    delayMs?: number
    /** Sent before the answer. */
    send?: unknown[]
    /** Leaves the request open, for a later step to answer. */
    hold?: boolean
    /** Answers the oldest open request of each method, in order. */
    answer?: (Answer & { method: string; send?: unknown[] })[]
    /** Sent after the answer. */
    after?: unknown[]
    exit?: boolean
    /** Written to stderr before the exit. */
    stderr?: string
    /**
     * Before the answer, calls this tool of the `thread` entry of the
     * `mcpServers` of the request (`tool-calls.jsonl`). An agent that takes
     * only stdio starts the command of a stdio entry and takes no other.
     */
    callTool?: { tool: string; via: "http" | "stdio" }
  }

function pairs(list: { name: string; value: string }[]) {
  return Object.fromEntries(list.map(({ name, value }) => [name, value]))
}

/** Calls a tool of the `thread` server of a `session/new` or `session/load`. */
async function callThreadTool(
  folder: string,
  params: unknown,
  { tool, via }: { tool: string; via: "http" | "stdio" },
) {
  const servers =
    (params as { mcpServers?: McpServer[] } | undefined)?.mcpServers ?? []
  const one = servers.find((server) => server.name === "thread")
  if (one === undefined || "url" in one !== (via === "http")) {
    appendFileSync(
      join(folder, "tool-calls.jsonl"),
      JSON.stringify({ error: `no ${via} thread server` }) + "\n",
    )
    return
  }
  await callTool(
    folder,
    "url" in one
      ? { url: one.url, headers: pairs(one.headers) }
      : { command: one.command, args: one.args, env: pairs(one.env) },
    tool,
  )
}

export function makeFakeAcp(folder: string, steps: FakeAcpStep[]): string {
  const script = join(folder, "script.jsonl")
  writeFileSync(script, steps.map((step) => JSON.stringify(step)).join("\n"))
  rmSync(join(folder, "used"), { force: true })
  rmSync(join(folder, "open-prompts.json"), { force: true })
  const path = join(folder, "agent")
  const args = [process.execPath, import.meta.path, script].map((s) =>
    JSON.stringify(s),
  )
  writeFileSync(path, `#!/bin/sh\nexec ${args.join(" ")} "$@"\n`, {
    mode: 0o755,
  })
  return path
}

/** The ids of the prompts that the fake agent of the folder has not answered. */
export function openPromptsOf(folder: string): unknown[] {
  try {
    return JSON.parse(
      readFileSync(join(folder, "open-prompts.json"), "utf8"),
    ) as unknown[]
  } catch {
    return []
  }
}

/** Each message that the fake agent of the folder got, in order. */
export function receivedBy(folder: string): Record<string, unknown>[] {
  let text = ""
  try {
    text = readFileSync(join(folder, "received.jsonl"), "utf8")
  } catch {
    return []
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

function readUsed(path: string): Set<number> {
  try {
    return new Set(
      readFileSync(path, "utf8").split("\n").filter(Boolean).map(Number),
    )
  } catch {
    return new Set()
  }
}

// The value `deep:60000` goes out as that many nested objects. A script cannot
// hold them, as `JSON.stringify` throws at such a depth.
function print(message: unknown) {
  const json = JSON.stringify({ jsonrpc: "2.0", ...(message as object) })
  console.log(
    json.replace(/"deep:(\d+)"/g, (_, levels: string) => {
      const count = Number(levels)
      return `${'{"a":'.repeat(count)}1${"}".repeat(count)}`
    }),
  )
}

// The prompts that have no answer yet, and the file that shows them.
const prompts = new Set<unknown>()
let promptsFile: string | null = null

function savePrompts() {
  if (promptsFile !== null)
    writeFileSync(promptsFile, JSON.stringify([...prompts]))
}

function respond(id: unknown, answer: Answer) {
  // The file shows the prompt closed before the client reads the answer.
  if (prompts.delete(id)) savePrompts()
  print(
    answer.error === undefined
      ? { id, result: answer.result ?? null }
      : { id, error: answer.error },
  )
}

if (import.meta.main) {
  const script = process.argv[2]
  if (!script) process.exit(2)
  const folder = dirname(script)
  const usedPath = join(folder, "used")
  const received = join(folder, "received.jsonl")
  promptsFile = join(folder, "open-prompts.json")
  const steps = readFileSync(script, "utf8")
    .split("\n")
    .map((line) => JSON.parse(line) as FakeAcpStep)
  // The ids of the requests that a step left open, by method.
  const open = new Map<string, unknown[]>()
  let queue = Promise.resolve()

  type Message = { id?: unknown; method?: string; params?: unknown }

  // It records the message when it comes, before an earlier step ends.
  function receive(line: string): Message {
    const { jsonrpc: _, ...message } = JSON.parse(line) as Message & {
      jsonrpc?: string
    }
    appendFileSync(received, JSON.stringify(message) + "\n")
    if (message.method === "session/prompt") {
      if (prompts.size > 0) {
        appendFileSync(
          received,
          JSON.stringify({ overlap: "session/prompt" }) + "\n",
        )
      }
      prompts.add(message.id)
      savePrompts()
    }
    return message
  }

  async function take(message: Message) {
    const { id, method } = message
    const used = readUsed(usedPath)
    const index = steps.findIndex(
      (step, at) =>
        !used.has(at) &&
        (method === undefined
          ? "reply" in step && isDeepStrictEqual(message, step.reply)
          : "method" in step && step.method === method),
    )
    const step = steps[index]
    if (!step) process.exit(2)
    appendFileSync(usedPath, `${index}\n`)
    if (step.delayMs !== undefined) await Bun.sleep(step.delayMs)
    if (step.callTool !== undefined) {
      await callThreadTool(folder, message.params, step.callTool)
    }
    for (const one of step.send ?? []) print(one)
    for (const one of step.answer ?? []) {
      const ids = open.get(one.method) ?? []
      const held = ids.shift()
      for (const sent of one.send ?? []) print(sent)
      if (held !== undefined) respond(held, one)
    }
    if (step.stderr !== undefined) process.stderr.write(step.stderr)
    if (step.exit) process.exit(0)
    if (method !== undefined && id !== undefined) {
      if (step.hold) open.set(method, [...(open.get(method) ?? []), id])
      else respond(id, step)
    }
    for (const one of step.after ?? []) print(one)
  }

  for await (const line of console) {
    if (!line) continue
    const message = receive(line)
    queue = queue.then(() => take(message))
  }
  await queue
}
