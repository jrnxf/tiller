// One command that the runner asks for an answer, with a time limit. No shell
// reads the arguments. The command gets a process group of its own, so the
// limit also ends a child of it: on a Mac, `tailscale` can be a script that
// starts the real program.
import { spawn } from "node:child_process"

import { killGroup } from "../drivers/claude/process"

/**
 * How long an ended command has for the rest of its output. A child outside its
 * group can hold the pipe open for as long as it lives.
 */
const REST_MS = 200

/** `late`: it did not end by itself, and `text` is what it said before. */
export type Output = { text: string; code: number | null; late: boolean }

export type OutputOptions = {
  limitMs: number
  /** The text stops growing at this many characters. */
  max: number
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** Adds what the command says on stderr to the text. */
  stderr?: boolean
  /** Ends the command as the limit does, as soon as its text matches. */
  until?: RegExp
}

/** The output of one command, or null when it did not start. */
export function outputOf(
  program: string,
  args: readonly string[],
  {
    limitMs,
    max,
    cwd,
    env = process.env,
    stderr = false,
    until,
  }: OutputOptions,
): Promise<Output | null> {
  return new Promise((resolve) => {
    const child = spawn(program, args, {
      ...(cwd === undefined ? {} : { cwd }),
      env,
      detached: true,
      stdio: ["ignore", "pipe", stderr ? "pipe" : "ignore"],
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
    const end = (result: Output | null) => {
      clearTimeout(timer)
      clearTimeout(rest)
      kill()
      child.stdout?.destroy()
      child.stderr?.destroy()
      resolve(result)
    }
    const timer = setTimeout(
      () => end({ text, code: null, late: true }),
      limitMs,
    )
    for (const pipe of [child.stdout, child.stderr]) {
      pipe?.setEncoding("utf8")
      pipe?.on("data", (data: string) => {
        if (text.length < max) text += data
        if (until?.test(text)) end({ text, code: null, late: true })
      })
    }
    child.once("error", () => end(null))
    // The kill ends the children that hold the pipe, so `close` comes at once.
    child.once("exit", (code) => {
      clearTimeout(timer)
      kill()
      rest = setTimeout(() => end({ text, code, late: false }), REST_MS)
    })
    child.once("close", (code) => end({ text, code, late: false }))
  })
}
