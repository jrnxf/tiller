// A scope of the user manager of systemd for each Claude Code process on
// Linux (runner issue 25). The kernel keeps each process that a process of
// the scope starts in its cgroup, also after setsid(), a double fork or a
// closed descriptor. So one write to `cgroup.kill` ends every process of the
// agent, from outside its sandbox. macOS has no such boundary, so this file
// does nothing there.
//
// A system unit gives a process no XDG_RUNTIME_DIR, and systemd-run finds the
// user manager there.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { systemTool } from "./tools"

/** The name of each scope of the runner, as the driver writes it. */
export const scopeForm = /^tiller-runner-[0-9a-f-]{36}\.scope$/

/**
 * The time limit of the start check and of the systemctl call at the end. A
 * user manager that stalls holds neither longer than this, as `markCapMs`
 * does for `lsof`. A call past it counts as no scope. The systemd-run that
 * starts Claude Code has no limit: it runs as long as Claude Code.
 */
const systemdCapMs = 2_000

/** The runtime folder of the user manager, as `mirror.ts` finds it. */
function runtimeDir(): string {
  return process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 0}`
}

function systemdEnv(): Record<string, string> {
  return { PATH: process.env.PATH ?? "", XDG_RUNTIME_DIR: runtimeDir() }
}

let probed: boolean | null = null

/** Starts one empty scope, once for each runner. */
function probe(): boolean {
  if (probed !== null) return probed
  probed = false
  if (process.platform !== "linux") return probed
  if (!existsSync("/sys/fs/cgroup/cgroup.controllers")) return probed
  const run = systemTool("systemd-run")
  // spawnSync throws when the program is missing, so look first.
  if (!existsSync(run)) return probed
  const result = Bun.spawnSync(
    [run, "--user", "--scope", "--quiet", "--collect", "true"],
    {
      env: systemdEnv(),
      stdout: "ignore",
      stderr: "ignore",
      timeout: systemdCapMs,
      killSignal: "SIGKILL",
    },
  )
  probed = result.success && result.exitedDueToTimeout !== true
  return probed
}

/**
 * Whether this start can run in a scope of the user manager: Linux with
 * cgroup v2, a systemd-run of the system, and a user manager that answers.
 * The first call starts one empty scope to find out. Each call also checks
 * that the private socket of the user manager (`systemd/private` in its
 * runtime folder) is still there: with no linger, the user manager stops
 * with the last login session, and systemd removes its runtime folder. Then
 * the driver starts Claude Code with no scope, as before the scope, and a
 * turn does not fail at `systemd-run`. `systemd-run --user` and `systemctl
 * --user` reach the user manager through that socket, not through the
 * session bus (`bus`): on systemd 257, a runtime folder with only
 * `systemd/private` starts a scope, and one with only `bus` does not. A
 * host with no session bus (no dbus-user-session) has no `bus` at all.
 */
export function canStartScope(): boolean {
  return probe() && existsSync(join(runtimeDir(), "systemd", "private"))
}

/**
 * The command that runs `command` in the scope `unit`. systemd-run moves
 * itself into the scope and then runs the command in its own process, so the
 * id of the process stays the id that the caller started.
 */
export function scopeCommand(
  unit: string,
  command: string,
  args: string[],
): { command: string; args: string[]; env: Record<string, string> } {
  return {
    command: systemTool("systemd-run"),
    args: [
      "--user",
      "--scope",
      "--quiet",
      "--collect",
      `--unit=${unit}`,
      "--",
      command,
      ...args,
    ],
    env: { XDG_RUNTIME_DIR: runtimeDir() },
  }
}

/**
 * The cgroup of a scope of the runner user: its path, "gone" when systemd
 * knows no such scope, or null when systemctl fails or runs past its limit.
 */
async function controlGroup(
  unit: string,
  log: (line: string) => void,
): Promise<string | "gone" | null> {
  const started = performance.now()
  try {
    const show = Bun.spawn(
      [
        systemTool("systemctl"),
        "--user",
        "show",
        "--property=ControlGroup",
        "--value",
        unit,
      ],
      {
        stdout: "pipe",
        stderr: "ignore",
        env: systemdEnv(),
        timeout: systemdCapMs,
        killSignal: "SIGKILL",
      },
    )
    const path = (await new Response(show.stdout).text()).trim()
    const code = await show.exited
    if (code !== 0) {
      // Bun gives an async process no `exitedDueToTimeout`, and `killed` is
      // true for a signal from anyone, so the time tells the limit apart.
      const pastLimit =
        show.signalCode === "SIGKILL" &&
        performance.now() - started >= systemdCapMs
      log(
        pastLimit
          ? `runner: systemctl show of the scope ${unit} ran past its limit of ${systemdCapMs / 1_000}s, so the runner killed it`
          : `runner: systemctl show of the scope ${unit} ended with ${show.signalCode ?? `exit code ${code}`}`,
      )
      return null
    }
    return path === "" ? "gone" : path
  } catch (error) {
    log(`runner: systemctl show of the scope ${unit} failed: ${String(error)}`)
    return null
  }
}

/**
 * Whether a live process is in a cgroup or in a cgroup below it: the
 * `populated` line of its `cgroup.events` (cgroup v2 in the kernel docs,
 * Documentation/admin-guide/cgroup-v2.rst). Null when the cgroup is gone.
 */
function populated(folder: string): boolean | null {
  try {
    const events = readFileSync(join(folder, "cgroup.events"), "utf8")
    return /^populated 1$/m.test(events)
  } catch {
    return null
  }
}

/**
 * The ids in a cgroup and in each cgroup below it, or null when the cgroup is
 * gone. A process of the agent can make a child cgroup of the scope. Only
 * the end on a kernel with no `cgroup.kill` reads it.
 */
function cgroupProcs(folder: string): number[] | null {
  let ids: number[]
  try {
    ids = readFileSync(join(folder, "cgroup.procs"), "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map(Number)
  } catch {
    return null
  }
  try {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory())
        ids.push(...(cgroupProcs(join(folder, entry.name)) ?? []))
    }
  } catch {
    // The cgroup is gone.
  }
  return ids
}

/**
 * Ends each process in the scope `unit` and waits until its cgroup is empty
 * or gone, up to `deadline`. It resolves with true when no process of the
 * scope is left, and with false when the runner could not end the scope. It
 * ends only a scope in the form of the driver, in a cgroup under the user
 * manager of the runner user whose last part is the unit. A kernel before
 * Linux 5.14 has no `cgroup.kill` (kernel commit 661ee6280931, "cgroup:
 * introduce cgroup.kill", is first in v5.14), so it then ends each process
 * that the `cgroup.procs` of the scope and of each cgroup below it names,
 * again until none is left. On macOS no scope exists, so it does nothing.
 */
export async function killScope(
  unit: string,
  deadline: number,
  log: (line: string) => void,
): Promise<boolean> {
  if (process.platform !== "linux") return true
  if (!scopeForm.test(unit)) {
    log(`runner: ${JSON.stringify(unit)} is not a scope of the runner`)
    return false
  }
  const path = await controlGroup(unit, log)
  if (path === "gone") return true
  if (path === null) return false
  const uid = process.getuid?.() ?? 0
  const base = `/user.slice/user-${uid}.slice/user@${uid}.service/`
  if (!path.startsWith(base) || !path.endsWith(`/${unit}`)) {
    log(
      `runner: the scope ${unit} is in the cgroup ${path}, outside the user manager, so the runner does not end it`,
    )
    return false
  }
  const folder = join("/sys/fs/cgroup", path)
  const kill = join(folder, "cgroup.kill")
  const hasKill = existsSync(kill)
  while (true) {
    try {
      if (hasKill) writeFileSync(kill, "1")
      else {
        for (const pid of cgroupProcs(folder) ?? []) {
          try {
            process.kill(pid, "SIGKILL")
          } catch {
            // It ended.
          }
        }
      }
    } catch {
      // The cgroup is gone.
    }
    // One read, also with 20,000 child cgroups: the walk of `cgroupProcs`
    // took 600ms there.
    if (populated(folder) !== true) return true
    if (Date.now() > deadline) return false
    await Bun.sleep(20)
  }
}
