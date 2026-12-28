// The one way the app runs a command on a machine that it adds over SSH
// (desktop shell spec 5.26): `/usr/bin/ssh` with fixed options, `--` before
// the host, and a script on stdin. The owner's own `~/.ssh/config`, keys,
// agent and `known_hosts` apply, as in a terminal, so the app keeps no key.
//
// The options turn off what a script must never get: a prompt (BatchMode),
// a host key that nobody checked (StrictHostKeyChecking), the agent or the
// X display of the Mac on the remote, a forward or a RemoteCommand from the
// config, and a terminal. No Electron import, so a plain test runs it.

import { spawn, type ChildProcess } from "node:child_process"

/** The ssh of macOS. A test points the hidden app at a fake one. */
export const SSH = "/usr/bin/ssh"

/** How long one ssh call may take, start included. */
export const SSH_TIMEOUT_MS = 120_000

/** How long an ssh that the timer ended gets after SIGTERM, before SIGKILL. */
const KILL_AFTER_MS = 5_000

export const SSH_OPTIONS = [
  "-o",
  "BatchMode=yes",
  "-o",
  "StrictHostKeyChecking=yes",
  "-o",
  "ForwardAgent=no",
  "-o",
  "ForwardX11=no",
  "-o",
  "ClearAllForwardings=yes",
  "-o",
  "RemoteCommand=none",
  "-o",
  "RequestTTY=no",
  "-o",
  "ConnectTimeout=10",
] as const

/**
 * Why ssh itself failed (exit 255), from its own text. `unknown-key`: the
 * host key is not in `known_hosts`. `changed-key`: it differs from the one
 * there. `no-sign-in`: no key of the owner opens the host.
 */
export type SshFaultKind =
  | "unknown-key"
  | "changed-key"
  | "no-sign-in"
  | "unreachable"

export type SshFault = {
  kind: SshFaultKind
  /** The line of ssh that says why, as ssh wrote it. */
  line: string
}

export type SshResult = {
  /** The exit status, or null when the call timed out or did not start. */
  status: number | null
  stdout: string
  stderr: string
  /** Set when ssh itself failed, not the command on the remote. */
  fault: SshFault | null
}

/**
 * The reason a host is refused, or null. A host that starts with `-` would
 * be an option of ssh, such as `-oProxyCommand=…`, which runs a command on
 * the Mac. A space or a control character is never part of a host or of an
 * alias of `~/.ssh/config`.
 */
export function refuseHost(host: string): string | null {
  if (host.length === 0) return "Type a host."
  if (host.length > 255) return "The host is too long."
  if (host.startsWith("-")) return "A host cannot start with -."
  // oxlint-disable-next-line no-control-regex -- the check is for control characters
  if (/[\s\u0000-\u001f\u007f]/.test(host)) {
    return "A host cannot hold a space or a control character."
  }
  return null
}

/**
 * The arguments of ssh for one call: the options, `--`, then the host. ssh
 * keeps the first value of an option, so `extra` goes first to replace a
 * fixed one, as the trust step replaces BatchMode.
 */
export function sshArgs(
  host: string,
  command: readonly string[],
  extra: readonly string[] = [],
): string[] {
  return [...extra, ...SSH_OPTIONS, "--", host, ...command]
}

function lastLine(text: string): string {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  return lines.at(-1) ?? ""
}

function lineWith(text: string, pattern: RegExp): string | null {
  return (
    text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => pattern.test(line)) ?? null
  )
}

/** The fault of a failed ssh call, from its exit status and its stderr. */
export function faultOf(
  status: number | null,
  stderr: string,
): SshFault | null {
  if (status !== 255) return null
  if (stderr.includes("REMOTE HOST IDENTIFICATION HAS CHANGED")) {
    return {
      kind: "changed-key",
      line:
        lineWith(stderr, /^Host key for .* has changed/) ??
        "REMOTE HOST IDENTIFICATION HAS CHANGED",
    }
  }
  const unknown =
    lineWith(stderr, /^No .* host key is known for /) ??
    lineWith(stderr, /^Host key verification failed/)
  if (unknown !== null) return { kind: "unknown-key", line: unknown }
  const denied = lineWith(stderr, /Permission denied/)
  if (denied !== null) return { kind: "no-sign-in", line: denied }
  return { kind: "unreachable", line: lastLine(stderr) || "ssh failed." }
}

export type SshCall = {
  /** The ssh program: SSH, or a fake one in a hidden check. */
  ssh: string
  host: string
  /** The command on the remote, after the host. */
  command: readonly string[]
  /** Options that come before the fixed ones, such as those of the trust step. */
  extra?: readonly string[]
  /** Goes to stdin, which then closes. */
  input?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  /** Gets each whole line of stdout as it comes. */
  onLine?: (line: string) => void
}

const running = new Set<ChildProcess>()

/** Ends each call that runs, for the quit of the app. */
export function endSsh(): void {
  for (const child of running) child.kill("SIGKILL")
}

/** Runs one ssh call. It never throws: a failure is in the result. */
export function runSsh(call: SshCall): Promise<SshResult> {
  const refused = refuseHost(call.host)
  if (refused !== null) {
    return Promise.resolve({
      status: null,
      stdout: "",
      stderr: refused,
      fault: { kind: "unreachable", line: refused },
    })
  }
  return new Promise((resolve) => {
    let stdout = ""
    let stderr = ""
    let pending = ""
    const child = spawn(
      call.ssh,
      sshArgs(call.host, call.command, call.extra),
      {
        env: call.env ?? process.env,
        stdio: ["pipe", "pipe", "pipe"],
      },
    )
    running.add(child)
    let kill: ReturnType<typeof setTimeout> | null = null
    const timer = setTimeout(() => {
      stderr += `\nssh did not finish in ${Math.round((call.timeoutMs ?? SSH_TIMEOUT_MS) / 1000)}s.`
      child.kill("SIGTERM")
      // An ssh that ignores SIGTERM still ends, so the call returns.
      kill = setTimeout(() => child.kill("SIGKILL"), KILL_AFTER_MS)
    }, call.timeoutMs ?? SSH_TIMEOUT_MS)
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk
      if (call.onLine === undefined) return
      pending += chunk
      const lines = pending.split("\n")
      pending = lines.pop() ?? ""
      for (const line of lines) call.onLine(line)
    })
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk
    })
    child.stdin.on("error", () => {
      // ssh exited before it read stdin: its status says why.
    })
    child.stdin.end(call.input ?? "")
    let done = false
    const finish = (status: number | null) => {
      if (done) return
      done = true
      running.delete(child)
      clearTimeout(timer)
      if (kill !== null) clearTimeout(kill)
      if (pending.length > 0) call.onLine?.(pending)
      // No status: ssh did not start, or the timer ended it.
      const fault =
        status === null
          ? { kind: "unreachable" as const, line: lastLine(stderr) }
          : faultOf(status, stderr)
      resolve({ status, stdout, stderr, fault })
    }
    child.on("error", (error) => {
      stderr += error.message
      finish(null)
    })
    child.on("close", (code) => finish(code))
  })
}
