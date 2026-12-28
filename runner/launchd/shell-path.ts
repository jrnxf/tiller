// The `PATH` of a thread (runner issue 07, item 7). launchd gives a job only
// the standard utilities path, so the agent would not find the owner's
// tools. At start the runner reads the `PATH` of the owner's login shell,
// with `-i`: `-l` alone misses what `.zshrc` adds. Measured on 2026-12-20 on
// a zsh with a version manager: `-l -c` gave 12 entries in 0.28s, `-l -i -c`
// gave 24 in 0.63s, and only `-i` found `~/.local/bin`, `~/.bun/bin` and the
// Postgres tools. `-i` can print text or wait for input, so the read has a
// time limit, takes the last line, and keeps the `PATH` it had on a failure.
//
// The runner of our systemd service reads each exported variable the same way
// (`readShellEnv`): the user manager has none of what the owner's rc files
// export (`runner/service/env.ts`).
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"

import { systemTool } from "../system/tools"

/** The time limit of the read, in ms. */
export const SHELL_PATH_LIMIT_MS = 5_000

type Env = Readonly<Record<string, string | undefined>>

type ShellOptions = {
  limit?: number
  /** The environment that the shell starts with. */
  env?: Env
}

/**
 * The stdout of a command in the login shell, or null when it fails or takes
 * too long. stdin is closed, so a shell that waits for input ends at the limit.
 */
function runShell(
  shell: string | undefined,
  command: string,
  { limit = SHELL_PATH_LIMIT_MS, env = process.env }: ShellOptions,
): Promise<string | null> {
  if (shell === undefined || shell === "") return Promise.resolve(null)
  return new Promise((resolve) => {
    const out: Buffer[] = []
    // A group of its own, so the time limit ends what the rc files started.
    const child = spawn(shell, ["-l", "-i", "-c", command], {
      stdio: ["ignore", "pipe", "ignore"],
      detached: true,
      env: { ...env },
    })
    const timer = setTimeout(() => {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch {
          // It ended already.
        }
      }
      resolve(null)
    }, limit)
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk))
    child.on("error", () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? Buffer.concat(out).toString("utf8") : null)
    })
  })
}

/** The `PATH` of the login shell, or null when the read fails. */
export async function readShellPath(
  shell: string | undefined = process.env.SHELL,
  options: ShellOptions = {},
): Promise<string | null> {
  const out = await runShell(shell, "printenv PATH", options)
  const last = out?.trim().split("\n").at(-1)?.trim() ?? ""
  return last.includes("/") ? last : null
}

/**
 * Each variable that the login shell exports, or null when the read fails.
 * The rc files can print text first, so the list starts after a mark. The
 * values can be secret: a caller never logs or writes one.
 */
export async function readShellEnv(
  shell: string | undefined = process.env.SHELL,
  options: ShellOptions = {},
): Promise<Record<string, string> | null> {
  const mark = `tiller-${randomUUID()}`
  const command = `echo ${mark}; ${systemTool("env")} -0`
  const out = await runShell(shell, command, options)
  const start = out?.indexOf(`${mark}\n`) ?? -1
  if (out === null || start === -1) return null
  const env: Record<string, string> = {}
  for (const row of out.slice(start + mark.length + 1).split("\0")) {
    const at = row.indexOf("=")
    if (at > 0) env[row.slice(0, at)] = row.slice(at + 1)
  }
  return env
}
