import { spawn } from "node:child_process"

import { scriptCommand } from "../../system/tools"
import { killGroup } from "../claude/process"
import { incoming, response } from "./schema"

import type { z } from "zod"

const maxLineBytes = 64 * 1024 * 1024

/** The process ended with open requests. The message says why. */
export class CodexEnded extends Error {}
/** The message when the process ended by itself. */
export const CODEX_EXITED = "Codex exited."

/**
 * Codex refused a request. `detail` is the message of Codex. It can quote a
 * value of the owner's config, so it goes in no log and no error as it is.
 */
export class CodexFailed extends Error {
  readonly detail: string
  constructor(method: string, code: number, detail: string) {
    super(`Codex ${method} failed (${code}).`)
    this.detail = detail
  }
}

type Message = z.infer<typeof incoming>
type Pending = {
  method: string
  resolve: (value: unknown) => void
  taken?: (() => void) | undefined
  reject: (error: Error) => void
}

export function startCodex(
  path: string,
  options: {
    cwd?: string
    /** The environment of Codex, in place of the runner's. */
    env?: NodeJS.ProcessEnv
    /** Return false for a method the driver does not handle. */
    handle?: (message: Message) => boolean
    log?: (line: string) => void
    /**
     * The most bytes that Codex prints in the life of the process. Over it, the
     * process ends. For a check only: a thread has no limit.
     */
    maxOutput?: number
  } = {},
) {
  // The detached leader owns this group. Signal it no later than the exit
  // of the leader, while a child that it left can still hold the group id.
  // A codex from npm is a script, and its interpreter must come from a
  // trusted folder too (`scriptCommand`).
  const [program = "", ...head] = scriptCommand(path)
  const child = spawn(program, [...head, "app-server"], {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    stdio: ["pipe", "pipe", "ignore"],
  })
  const pending = new Map<number, Pending>()
  let next = 0
  let ended = false
  let failure = CODEX_EXITED
  const exited = new Promise<void>((resolve) => {
    function finish() {
      ended = true
      for (const request of pending.values()) {
        request.reject(new CodexEnded(failure))
      }
      pending.clear()
      resolve()
    }
    // A child that Codex left holds stdout open, so `close` never comes
    // and the open requests hang. The thread keeps this client for its whole
    // life, so end the group when the leader exits by itself too.
    child.once("exit", () => {
      ended = true
      if (child.pid !== undefined && child.pid > 1) killGroup(child.pid)
    })
    child.once("close", finish)
    child.once("error", finish)
  })

  function close() {
    if (!ended) {
      ended = true
      child.stdin.end()
      if (child.pid !== undefined && child.pid > 1) killGroup(child.pid)
    }
    return exited
  }
  child.stdin.on("error", close)
  const skipped = new Set<string>()
  function skip(kind: string) {
    if (skipped.has(kind)) return
    skipped.add(kind)
    const log = options.log ?? ((line: string) => console.warn(line))
    log(`runner: skipped Codex ${kind}`)
  }

  function receive(value: unknown) {
    const message = incoming.safeParse(value)
    if (message.success) {
      if (!options.handle?.(message.data)) {
        const { method, id } = message.data
        skip(method)
        if (id !== undefined && !ended) {
          reply(id, { error: { code: -32601, message: "Method not found" } })
        }
      }
      return
    }
    const answer = response.safeParse(value)
    if (!answer.success || typeof answer.data.id !== "number") {
      return skip("response")
    }
    const { id, result, error } = answer.data
    const request = pending.get(id)
    if (!request) return skip("response")
    pending.delete(id)
    if (error) {
      request.reject(
        new CodexFailed(request.method, error.code, error.message ?? ""),
      )
    } else if ("result" in answer.data) {
      request.taken?.()
      request.resolve(result)
    } else {
      skip(request.method)
      request.reject(new Error("Invalid Codex response."))
    }
  }
  let parts: Buffer[] = []
  let bytes = 0
  let printed = 0
  function readLine() {
    const line = Buffer.concat(parts, bytes).toString()
    parts = []
    bytes = 0
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      return skip("invalid JSON")
    }
    receive(value)
  }
  child.stdout.on("error", close)
  child.stdout.on("data", (chunk: Buffer) => {
    printed += chunk.length
    if (options.maxOutput !== undefined && printed > options.maxOutput) {
      failure = "Printed too much, so the check stopped it."
      parts = []
      void close()
      // A process outside the group can print on after the kill.
      child.stdout.destroy()
      return
    }
    let start = 0
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start)
      const end = newline === -1 ? chunk.length : newline
      bytes += end - start
      if (bytes > maxLineBytes) {
        failure = "Codex sent a line longer than 64 MB."
        parts = []
        void close()
        return
      }
      parts.push(chunk.subarray(start, end))
      if (newline === -1) return
      readLine()
      start = end + 1
    }
  })
  child.stdout.on("end", () => {
    if (parts.length > 0) readLine()
  })

  function write(message: unknown) {
    if (ended) throw new CodexEnded(failure)
    child.stdin.write(JSON.stringify(message) + "\n")
  }
  function reply(
    id: string | number,
    answer: { result: unknown } | { error: { code: number; message: string } },
  ) {
    write({ id, ...answer })
  }
  /**
   * `taken` runs as the result comes, before the next message of Codex. The
   * promise resolves later: a message of the same read comes before it.
   */
  function request(method: string, params?: unknown, taken?: () => void) {
    return new Promise<unknown>((resolve, reject) => {
      const id = ++next
      write({ id, method, params })
      pending.set(id, { method, resolve, reject, taken })
    })
  }
  async function read<T>(
    method: string,
    params: unknown,
    schema: z.ZodType<T>,
  ) {
    const parsed = schema.safeParse(await request(method, params))
    if (parsed.success) return parsed.data
    skip(method)
    throw new Error(`Invalid Codex ${method} response.`)
  }
  return {
    pid: child.pid,
    exited,
    close,
    request,
    read,
    notify: (method: string, params?: unknown) => write({ method, params }),
    reply,
  }
}
