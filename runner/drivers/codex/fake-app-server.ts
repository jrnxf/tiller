// One JSON line per expected client message. A step can send server requests
// or notifications, leave a request open, answer it, or exit mid-request.
//
// A message takes the first unused step of its method, or for a reply of the
// client the first unused reply step that equals it. A message with no step
// exits with code 2. The steps are one script for each process that the
// folder starts, one after the other: a later process takes the steps that
// an earlier one left. Each message that came is a line of `received.jsonl`.
// The Codex turns that it reported open and not yet completed are in
// `open-turns.json`, written before the line that changes them goes out.
// The `TMPDIR` and the folder of each process are a line of `env.jsonl`.
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { callTool } from "../fake-tool-call"

export type FakeCodexStep = ({ method: string } | { reply: unknown }) & {
  /** Sent before the answer. */
  send?: unknown[]
  result?: unknown
  error?: { code: number; message: string }
  /** Sent after the answer. */
  after?: unknown[]
  exit?: boolean
  /** Before the exit, start a child that keeps stdout open for 30s. */
  grandchild?: boolean
  /**
   * Before the answer, start a process outside the group that keeps stdout
   * open for 30s. Its PID is in `outsider.pid`.
   */
  outsider?: boolean
  /**
   * `start`: before the answer, run a command as Codex does, in a group of
   * its own. It has a child in another session. Both live 60s, and
   * `command.pids` holds their ids. `end`: kill the group of the command, as
   * Codex does for `thread/backgroundTerminals/terminate`.
   */
  command?: "start" | "end"
  /**
   * The id of the item of that command. Codex puts it in the environment, with
   * the id of the thread.
   */
  commandItem?: string
  /**
   * Before the answer, calls this tool of the `thread` server of the
   * `config` of the request, as Codex does (`tool-calls.jsonl`).
   */
  callTool?: string
  /**
   * The stdio MCP servers of the owner's Codex config. A `config` entry of
   * the request with the same name fails the request, as Codex 0.167.1
   * does: it merges the two and refuses a stdio server with a `url`.
   */
  ownerStdio?: string[]
}

type ServerConfig = { url?: unknown; http_headers?: unknown }

export function makeFakeCodex(folder: string, steps: FakeCodexStep[]): string {
  const script = join(folder, "script.jsonl")
  writeFileSync(script, steps.map((step) => JSON.stringify(step)).join("\n"))
  rmSync(join(folder, "used"), { force: true })
  const path = join(folder, "codex")
  const args = [process.execPath, import.meta.path, script].map((s) =>
    JSON.stringify(s),
  )
  writeFileSync(path, `#!/bin/sh\nexec ${args.join(" ")} "$@"\n`, {
    mode: 0o755,
  })
  return path
}

/** Each message that the fake Codex of the folder got, in order. */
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

/** The process of the `command` of the folder, then its child. */
export function commandPidsOf(folder: string): number[] {
  return JSON.parse(
    readFileSync(join(folder, "command.pids"), "utf8"),
  ) as number[]
}

/** The command of a `command` step: it writes the ids, then it waits. */
const commandSource = `
const child = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60_000)"], { detached: true, stdio: ["ignore", "ignore", "ignore"] })
await Bun.write(process.argv[1], JSON.stringify([process.pid, child.pid]))
console.log("runs")
await Bun.sleep(60_000)
`

type Started = { TMPDIR: string | null; cwd: string }

/** How each process of the fake Codex of the folder started. */
export function startsOf(folder: string): Started[] {
  try {
    return readFileSync(join(folder, "env.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Started)
  } catch {
    return []
  }
}

/** The `TMPDIR` of each process that the fake Codex of the folder ran. */
export function tempsOf(folder: string): (string | null)[] {
  return startsOf(folder).map((one) => one.TMPDIR)
}

/**
 * The Codex turns that the fake reported open: a `turn/start` answer or a
 * `turn/started`, with no `turn/completed` after it. A process that was
 * killed keeps its last list.
 */
export function openTurnsOf(folder: string): string[] {
  try {
    return JSON.parse(
      readFileSync(join(folder, "open-turns.json"), "utf8"),
    ) as string[]
  } catch {
    return []
  }
}

type Printed = {
  method?: string
  params?: { turn?: { id?: string } }
  result?: { turn?: { id?: string; status?: string } }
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

const open = new Set<string>()

function print(message: unknown, folder: string) {
  const { method, params, result } = message as Printed
  const before = open.size
  const started = method === "turn/started" ? params?.turn?.id : undefined
  const answered =
    result?.turn?.status === "inProgress" ? result.turn.id : undefined
  const completed = method === "turn/completed" ? params?.turn?.id : undefined
  for (const id of [started, answered]) if (id !== undefined) open.add(id)
  if (completed !== undefined) open.delete(completed)
  if (open.size !== before) {
    writeFileSync(join(folder, "open-turns.json"), JSON.stringify([...open]))
  }
  console.log(JSON.stringify(message))
}

if (import.meta.main) {
  const script = process.argv[2]
  if (!script || process.argv[3] !== "app-server") process.exit(2)
  const folder = dirname(script)
  appendFileSync(
    join(folder, "env.jsonl"),
    JSON.stringify({
      TMPDIR: process.env.TMPDIR ?? null,
      cwd: process.cwd(),
    }) + "\n",
  )
  const usedPath = join(folder, "used")
  const steps = readFileSync(script, "utf8")
    .split("\n")
    .map((line) => JSON.parse(line) as FakeCodexStep)
  for await (const line of console) {
    if (!line) continue
    appendFileSync(join(folder, "received.jsonl"), line + "\n")
    const message = JSON.parse(line) as {
      id?: number
      method?: string
      params?: { threadId?: string }
    }
    const { id, method, params } = message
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
    const servers =
      (
        message as {
          params?: { config?: { mcp_servers?: Record<string, ServerConfig> } }
        }
      ).params?.config?.mcp_servers ?? {}
    const clash = step.ownerStdio?.find((name) => servers[name] !== undefined)
    if (clash !== undefined) {
      const text = `failed to load configuration: url is not supported for stdio\nin \`mcp_servers.${clash}\`\n`
      print({ id, error: { code: -32600, message: text } }, folder)
      continue
    }
    for (const one of step.send ?? []) print(one, folder)
    if (step.callTool !== undefined) {
      const server =
        Object.values(servers).find((one) =>
          String(one.url).endsWith("/thread"),
        ) ?? {}
      await callTool(
        folder,
        {
          url: String(server.url),
          headers: (server.http_headers ?? {}) as Record<string, string>,
        },
        step.callTool,
      )
    }
    if (step.grandchild) {
      Bun.spawn(["sleep", "30"], { stdio: ["ignore", "inherit", "ignore"] })
    }
    if (step.command === "start") {
      const path = join(folder, "command.pids")
      const shell = Bun.spawn([process.execPath, "-e", commandSource, path], {
        detached: true,
        env: {
          ...process.env,
          CODEX_THREAD_ID: params?.threadId ?? "",
          CODEX_TOOL_CALL_ID: step.commandItem ?? "",
        },
        stdio: ["ignore", "pipe", "ignore"],
      })
      await shell.stdout.getReader().read()
    }
    if (step.command === "end") {
      process.kill(-(commandPidsOf(folder)[0] ?? 0), "SIGKILL")
    }
    if (step.outsider) {
      // `detached`: a session of its own, so the kill of the group misses it.
      const outsider = Bun.spawn(["sleep", "30"], {
        detached: true,
        stdio: ["ignore", "inherit", "ignore"],
      })
      writeFileSync(join(folder, "outsider.pid"), String(outsider.pid))
      outsider.unref()
    }
    if (step.exit) process.exit(0)
    if ("result" in step || step.error) {
      print({ id, result: step.result, error: step.error }, folder)
    }
    for (const one of step.after ?? []) print(one, folder)
  }
}
