// The version and the sign-in of Claude Code, for its row in Settings (more
// drivers spec 5.7). It asks the CLI that the threads run: `--version`, then
// `auth status`. That second answer also names the account, the email and the
// plan. Only `loggedIn` leaves this file: no other part of the output goes
// into a result, a log line or an error.
import { spawn } from "node:child_process"
import { mkdir } from "node:fs/promises"

import { terminalCommand } from "../../system/tools"
import { killGroup } from "./process"

import type { AgentFacts } from "../../providers/recheck"

/** Both commands together took 0.3s with Claude Code 2.1.332. */
const STATUS_LIMIT_MS = 10_000

/** `auth status` prints less than 1 KB. */
const MAX_OUTPUT = 16_384

/**
 * How long an ended command has for the rest of its output. A child outside its
 * group can hold the pipe open for as long as it lives.
 */
const REST_MS = 200

type Output = { text: string; code: number | null }

/** The output of one command, "late" at the limit, or null: no start. */
function outputOf(
  program: string,
  args: string[],
  cwd: string,
  limitMs: number,
): Promise<Output | "late" | null> {
  return new Promise((resolve) => {
    const child = spawn(program, args, {
      cwd,
      env: process.env,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    })
    let text = ""
    let rest: ReturnType<typeof setTimeout> | undefined
    let killed = false
    /** One time: after the exit, the system can give the id to another group. */
    const kill = () => {
      if (killed) return
      killed = true
      if (child.pid !== undefined && child.pid > 1) killGroup(child.pid)
    }
    const end = (result: Output | "late" | null) => {
      clearTimeout(timer)
      clearTimeout(rest)
      kill()
      child.stdout.destroy()
      resolve(result)
    }
    const timer = setTimeout(() => end("late"), limitMs)
    child.stdout.on("data", (data: Buffer) => {
      if (text.length < MAX_OUTPUT) text += data.toString("utf8")
    })
    child.once("error", () => end(null))
    // The kill ends the children that hold the pipe, so `close` comes at once.
    child.once("exit", (code) => {
      clearTimeout(timer)
      kill()
      rest = setTimeout(() => end({ text, code }), REST_MS)
    })
    child.once("close", (code) => end({ text, code }))
  })
}

/** `loggedIn` of `claude auth status`, or undefined when it does not say. */
function signedInOf(text: string): boolean | undefined {
  try {
    const answer = JSON.parse(text) as { loggedIn?: unknown } | null
    const said = answer?.loggedIn
    return typeof said === "boolean" ? said : undefined
  } catch {
    return undefined
  }
}

/** The CLI that the SDK of a runner from source starts, or null. */
export function sdkCli(): string | null {
  const name = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`
  try {
    return Bun.resolveSync(`${name}/claude`, import.meta.dir)
  } catch {
    return null
  }
}

/**
 * How the owner starts this Claude Code in a terminal: `claude` when the PATH
 * has one, as every copy reads the same sign-in, else the path of this copy.
 */
function terminalName(executable: string): string {
  if (Bun.which("claude", { PATH: process.env.PATH ?? "" }) !== null) {
    return "claude"
  }
  return terminalCommand("claude", executable)
}

export async function checkClaudeStatus(options: {
  executable: string
  /** The working folder. The check makes it. */
  cwd: string
  /** Runs before the check: puts a removed copy of Claude Code back. */
  before?: () => Promise<void>
  limitMs?: number
}): Promise<AgentFacts> {
  const { executable, cwd, limitMs = STATUS_LIMIT_MS } = options
  const claude = terminalName(executable)
  // A command goes with a problem only when it shows the same failure in a
  // terminal: another copy of Claude Code, or a later start, can work.
  const late = { problem: `Did not answer in ${limitMs / 1000}s.` }
  try {
    await options.before?.()
    await mkdir(cwd, { recursive: true, mode: 0o700 })
  } catch {
    return { problem: "Did not start." }
  }
  const until = Date.now() + limitMs
  const ask = (args: string[], ms: number) =>
    outputOf(executable, args, cwd, ms).catch(() => null)
  const said = await ask(["--version"], limitMs)
  if (said === "late") return late
  if (said === null || said.code !== 0) {
    return {
      problem: "Did not start.",
      command: `${terminalCommand("claude", executable)} --version`,
      toSee: true,
    }
  }
  const version = said.text.match(/^\d+\.\d+\.\d+[\w.+-]*/)?.[0]
  const facts = version === undefined ? {} : { version }
  const left = Math.max(1, until - Date.now())
  const auth = await ask(["auth", "status"], left)
  if (auth === "late") return { ...facts, ...late }
  const signedIn = auth === null ? undefined : signedInOf(auth.text)
  if (signedIn === undefined) {
    // The row shows the version alone. With no version, it has nothing to show.
    return version === undefined ? { problem: "Gave no version." } : facts
  }
  if (signedIn) return { ...facts, signedIn }
  return {
    ...facts,
    signedIn,
    problem: "Not signed in.",
    command: `${claude} auth login`,
  }
}
