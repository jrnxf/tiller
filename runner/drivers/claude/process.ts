// The Claude Code process of a turn, in a process group of its own (runner
// spec 5.3). The runner can die in the middle of a turn, and no source says
// that the process of the SDK ends with its parent. So a later start of the
// runner ends the group that the driver gave out (runner spec 5.5).
//
// Claude Code 2.1.322 starts each shell of its Bash tool in a new session
// (setsid), and leaves the background jobs of a shell running after it
// exits (runner issue 06, the measure). The shell exits at once, so a job
// such as `sleep 300 &` is in no group of Claude Code and under no process
// of it. macOS also hides the environment of an Apple binary such as
// /bin/sleep from `ps -E`, so a mark in the environment cannot find it.
//
// So the driver gives Claude Code a shell of its own (`CLAUDE_CODE_SHELL`):
// a small script that records the id of its process, which is the id of its
// session and group, with the start time of the process, in the record
// folder of the Claude Code process that started it (`$PPID`). Then it runs
// the real shell in the same process. The end of a group also ends each
// process in a group of that record, and each process under one of them in
// the process tree. The start time tells the shell apart from a later
// process that took its id after it exited.
//
// A job that calls setsid() leaves the group of its shell, and when its
// parent exits it is under no process of the shell either (runner issue 22).
// So the script also opens a mark file of the record folder on descriptor 9
// before it runs the real shell. Each process of the shell gets the
// descriptor, and it stays open across setsid() and exec. The end of a group
// also ends each process of the runner user that holds that file on that
// descriptor, matched by the device and inode of the open file.
//
// On Linux, when the user manager of systemd answers, the driver also starts
// Claude Code in a scope of its own, and names the scope in the record
// folder. Each process of the agent stays in the cgroup of the scope, also
// a job that closes descriptor 9 or that runs in the sandbox, where the
// script cannot write a record (runner issue 25). The end of a group first
// ends each process of that cgroup.

import { spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { readdir, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import {
  canStartScope,
  killScope,
  scopeCommand,
  scopeForm,
} from "../../system/scope"
import { systemTool } from "../../system/tools"

import type {
  SpawnedProcess,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk"

/** A Claude Code process that the driver started. */
export type SpawnedGroup = {
  /** The id of the process, which is the id of its group. */
  pgid: number
  /**
   * A time in ms at or before the start of the process, in whole seconds as
   * `ps -o lstart=` gives it. Each process of the group starts after it.
   */
  since: number
  /** Resolves when the process exited. */
  exited: Promise<void>
}

/**
 * The margin after the start of a shell of the Bash tool in which a job of
 * it can start, in ms. A shell lives for one Bash call. A
 * `run_in_background` call runs up to 2 hours (the Bash tool schema of the
 * SDK), and `BASH_MAX_TIMEOUT_MS` in the environment of the runner raises it
 * for a foreground call. It is a margin, not a proof. It is false in three
 * cases, and in each a job that starts later runs on after the end: a leak,
 * never the end of another process.
 *
 * - A child of the shell starts the job after a delay, and its own parent
 *   exits first (`( (sleep 3h; cmd &) & )`).
 * - At a restart after a crash, no Claude Code enforces the Bash timeout,
 *   so the shell can live longer.
 * - `BASH_MAX_TIMEOUT_MS` is set in the settings files of Claude Code,
 *   which the runner does not read.
 */
export function shellLifeMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const foreground = Number(env["BASH_MAX_TIMEOUT_MS"])
  return Math.max(2 * 3_600_000, Number.isFinite(foreground) ? foreground : 0)
}

/**
 * The margin after the last start that the runner knows of an agent, at a
 * restart when Claude Code exited at an unknown time: 10 minutes, the
 * default limit of one foreground Bash call. It is a margin, not a proof. A
 * tool that Claude Code started later than that, in its own group, runs on
 * after the restart: a leak, never the end of another process.
 */
export const restartMarginMs = 10 * 60_000

/**
 * The default folder of the shell records: one folder for each Claude Code
 * process, named by its id. In it, one file for each shell that it started,
 * named by the id of the shell, holds the start time of the shell from
 * `ps -o lstart=` in UTC. The runner core passes a folder in its data folder
 * in place of it.
 */
export function shellRecords(): string {
  const user = process.getuid?.() ?? "user"
  return join(tmpdir(), `tiller-runner-shells-${user}`)
}

/**
 * Whether the records folder is safe to use: a real folder (not a link) of
 * the current user, which no group or other user can write. Another user
 * could otherwise swap the shell script, which Claude Code runs, or add an
 * id to a record. With `make`, it first makes the folder with mode 0700.
 */
export function trustRecords(records: string, { make = false } = {}): boolean {
  try {
    if (make) mkdirSync(records, { recursive: true, mode: 0o700 })
    const stat = lstatSync(records)
    const uid = process.getuid?.()
    return (
      stat.isDirectory() &&
      (uid === undefined || stat.uid === uid) &&
      (stat.mode & 0o077) === 0
    )
  } catch {
    return false
  }
}

/**
 * The descriptor on which the shell script opens the mark file of its
 * record folder. The script runs as `/bin/sh`, and dash reads a single digit
 * only. A command that opens its own file on 9 drops the mark.
 */
const markFd = 9

/** The name of the mark file in the record folder of a Claude Code process. */
const markName = "mark"

/**
 * The name of the file in the record folder that names the scope of the
 * Claude Code process on Linux.
 */
const scopeName = "scope"

/**
 * The longest time that one search for the holders of a mark can take, in
 * ms. Past it, the end of a group goes on without the mark.
 */
const markCapMs = 2_000

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

/** Whether the path is a file that the current user can run. */
function canRun(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * The shell that Claude Code would pick from the environment: the first of
 * `CLAUDE_CODE_SHELL`, `SHELL`, /bin/zsh and /bin/bash that names zsh or
 * bash and can run. Claude Code ignores a shell that does not work, so a
 * wrapper of it would break each Bash call. Null when none works.
 */
export function realShell(
  env: Record<string, string | undefined>,
): string | null {
  const candidates = [
    env["CLAUDE_CODE_SHELL"],
    env["SHELL"],
    "/bin/zsh",
    "/bin/bash",
  ]
  for (const shell of candidates) {
    if (shell === undefined || !/bash|zsh/.test(basename(shell))) continue
    if (canRun(shell)) return shell
  }
  return null
}

/**
 * Writes the shell script that records each shell of a Claude Code process
 * and runs `real` in its place. Its name is the name of the real shell,
 * because Claude Code reads the kind of shell from the path. The caller
 * checks the records folder first (`trustRecords`).
 */
export function shellWrapper(real: string, records: string): string {
  const hash = createHash("sha256").update(real).digest("hex").slice(0, 12)
  const folder = join(records, "bin", hash)
  const path = join(folder, basename(real).includes("bash") ? "bash" : "zsh")
  const script = [
    "#!/bin/sh",
    "# The tiller runner records the session of this shell, to end what it",
    "# leaves running at the end of the turn. A failed write prints nothing",
    "# into the output of the command.",
    `{ LC_ALL=C TZ=UTC ps -o lstart= -p "$$" > ${quote(records)}/"$PPID"/"$$"; } 2>/dev/null`,
    "# Each process of the shell holds the mark, also after setsid(). A",
    "# failed open leaves the shell running, with no mark.",
    `{ command exec ${markFd}< ${quote(records)}/"$PPID"/${markName}; } 2>/dev/null`,
    `exec ${quote(real)} "$@"`,
    "",
  ].join("\n")
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const now = existsSync(path) ? readFileSync(path, "utf8") : null
  if (now !== script) {
    // A rename replaces the file in one step, so a Claude Code that runs
    // the script now never reads a half-written one.
    const temp = join(folder, `.${basename(path)}.${randomUUID()}`)
    writeFileSync(temp, script, { mode: 0o700 })
    renameSync(temp, path)
  }
  return path
}

/** Each reason that the driver gave no shell script, logged once. */
const warned = new Set<string>()

function warnOnce(log: (line: string) => void, line: string) {
  if (warned.has(line)) return
  warned.add(line)
  log(line)
}

/**
 * The `spawnClaudeCodeProcess` of the driver: it starts the process as the
 * leader of a new process group, so the id of the process is the id of the
 * group. `onGroup` gets the group before the SDK writes to the process.
 */
export function spawnInGroup(
  onGroup: (group: SpawnedGroup) => void,
  options: { records?: string; log?: (line: string) => void } = {},
): (options: SpawnOptions) => SpawnedProcess {
  const records = options.records ?? shellRecords()
  const log = options.log ?? ((line: string) => console.warn(line))
  return ({ command, args, cwd, env, signal }) => {
    const real = realShell(env)
    const safe = trustRecords(records, { make: true })
    // Without a script, Claude Code picks its own shell, and the background
    // jobs of a turn run on after it, as before the script.
    if (real === null) {
      warnOnce(
        log,
        "runner: no bash or zsh can run, so background shells are not recorded",
      )
    } else if (!safe) {
      warnOnce(
        log,
        `runner: the shell records folder ${records} is not private, so background shells are not recorded`,
      )
    }
    const shell = real !== null && safe ? shellWrapper(real, records) : null
    // The record folder names the scope, so a scope needs a safe folder.
    const unit =
      safe && canStartScope() ? `tiller-runner-${randomUUID()}.scope` : null
    // The start of the process is after this time, at whole seconds.
    const since = Math.floor(Date.now() / 1_000) * 1_000
    const shellEnv = shell === null ? env : { ...env, CLAUDE_CODE_SHELL: shell }
    const scoped = unit === null ? null : scopeCommand(unit, command, args)
    // `detached` makes the child the leader of a new session and group.
    // systemd-run runs Claude Code in its own process, so the id stays the
    // id of the group.
    const child = spawn(scoped?.command ?? command, scoped?.args ?? args, {
      ...(cwd === undefined ? {} : { cwd }),
      env: scoped === null ? shellEnv : { ...shellEnv, ...scoped.env },
      stdio: ["pipe", "pipe", "inherit"],
      detached: true,
    })
    const { pid, stdin, stdout } = child
    if (stdin === null || stdout === null) {
      throw new Error("The Claude Code process has no pipes.")
    }
    if (pid !== undefined) {
      // A record of an older process with the same id names no shell and
      // no scope of this one. The script writes into this folder only, so a
      // shell of a process with no folder is not recorded.
      if (shell !== null || unit !== null) {
        const folder = join(records, String(pid))
        try {
          rmSync(folder, { recursive: true, force: true })
          mkdirSync(folder, { mode: 0o700 })
          // A new file, so a process that holds the mark of an older
          // process with the same id holds another inode.
          writeFileSync(join(folder, markName), "", {
            mode: 0o600,
            flag: "wx",
          })
          if (unit !== null) {
            writeFileSync(join(folder, scopeName), unit, {
              mode: 0o600,
              flag: "wx",
            })
          }
        } catch (error) {
          log(
            `runner: the shell record of process ${pid} could not be made (${String(error)}), so its background shells may not be recorded`,
          )
        }
      }
      const exited = new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) resolve()
        else child.once("exit", () => resolve())
      })
      onGroup({ pgid: pid, since, exited })
    }
    // The SDK aborts the signal after its own grace time. The tools of the
    // process are in its group, so they end with it. The driver ends the
    // shells of the record when the process exited.
    const end = () => {
      if (pid !== undefined) killGroup(pid)
    }
    if (signal.aborted) end()
    else signal.addEventListener("abort", end, { once: true })
    child.once("exit", () => signal.removeEventListener("abort", end))
    return Object.assign(child, { stdin, stdout })
  }
}

/**
 * Removes each record whose Claude Code process no longer runs, or that is
 * from before the last boot: a process that has the id now is not its own.
 * The runner calls it at start, after the restart rule ended what the
 * records name.
 *
 * `keep` gives the groups whose records stay: the agent processes that the
 * store still names. A restart rule that runs again after a failure reads
 * the record of such a process, also when its Claude Code exited, and it
 * removes the record itself once it ended what the record names. `keep`
 * runs after the last await, so no step can name a process between its
 * read and the removal. With null, the sweep removes nothing. `booted`
 * reads the time of the last boot, as the restart rule does.
 */
export async function sweepShellRecords(
  records: string,
  options: {
    keep?: () => ReadonlySet<number> | null
    booted?: () => Promise<number | null>
  } = {},
) {
  if (!trustRecords(records)) return
  const booted = await (options.booted ?? bootedAt)().catch(() => null)
  const kept = (options.keep ?? (() => new Set<number>()))()
  if (kept === null) return
  for (const name of readdirSync(records)) {
    if (!/^\d+$/.test(name)) continue
    if (kept.has(Number(name))) continue
    const folder = join(records, name)
    if (
      booted !== null &&
      (statSync(folder, { throwIfNoEntry: false })?.mtimeMs ?? booted) < booted
    ) {
      rmSync(folder, { recursive: true, force: true })
      continue
    }
    try {
      process.kill(Number(name), 0)
    } catch (error) {
      // EPERM: a process of another user has the id now. It still runs.
      if ((error as NodeJS.ErrnoException).code === "ESRCH") {
        rmSync(folder, { recursive: true, force: true })
      }
    }
  }
}

export function killGroup(pgid: number) {
  try {
    process.kill(-pgid, "SIGKILL")
  } catch {
    // The group is gone already.
  }
}

/**
 * The environment of each `ps` call: the C locale keeps the format that
 * `Date.parse` reads, and UTC gives a time that a change of the clock for
 * summer time cannot repeat.
 */
export const psEnv = () => ({ ...process.env, LC_ALL: "C", TZ: "UTC" })

/**
 * How far two reads of the start time of one process can differ, in ms.
 * macOS keeps the wall time at fork, so each read gives the same second.
 * procps-ng 4.0.4 on Linux gives `btime` of `/proc/stat` plus the whole
 * seconds since boot, both cut to whole seconds. So a read there can be 1
 * second before the wall clock (measured in CI: 22 of 40 reads of a new
 * process). The kernel works out `btime` from the wall clock at each read,
 * so a clock adjustment can move it by 1 second between two reads of one
 * process (seen in CI: a shell read as two starts 1 second apart). Each
 * comparison of a start allows this much.
 */
export const startSlackMs = 1_000

/** Whether two reads of a start time can be the same process. */
export const sameStart = (a: number, b: number) =>
  Math.abs(a - b) <= startSlackMs

/**
 * Reads the start time of `ps -o lstart=` in the C locale and in UTC
 * (`psEnv`), in ms, or null.
 */
export function parseStart(text: string): number | null {
  const trimmed = text.trim()
  if (trimmed === "") return null
  const at = Date.parse(`${trimmed} UTC`)
  return Number.isNaN(at) ? null : at
}

/** A process, as `ps` gives it. */
export type Row = {
  pid: number
  ppid: number
  pgid: number
  uid: number
  startedAt: number
}

/** The processes that run now. A zombie has ended, so it is not one. */
export async function processTable(): Promise<Row[]> {
  const ps = Bun.spawn(
    [systemTool("ps"), "-A", "-o", "pid=,ppid=,pgid=,uid=,stat=,lstart="],
    {
      stdout: "pipe",
      stderr: "ignore",
      env: psEnv(),
    },
  )
  const text = await new Response(ps.stdout).text()
  await ps.exited
  const rows: Row[] = []
  for (const line of text.split("\n")) {
    const [pidText, ppidText, pgidText, uidText, stat, ...start] = line
      .trim()
      .split(/\s+/)
    const [pid, ppid, pgid, uid] = [pidText, ppidText, pgidText, uidText].map(
      Number,
    )
    if (
      pid === undefined ||
      ppid === undefined ||
      pgid === undefined ||
      uid === undefined
    ) {
      continue
    }
    if ([pid, ppid, pgid, uid].some((n) => Number.isNaN(n))) continue
    // A zombie has ended: only its parent has still to read its status.
    if (stat?.startsWith("Z")) continue
    const startedAt = parseStart(start.join(" "))
    if (startedAt === null) continue
    rows.push({ pid, ppid, pgid, uid, startedAt })
  }
  return rows
}

/**
 * The time of the last boot, in ms at whole seconds, or null when it cannot
 * be read: `sysctl -n kern.boottime` on macOS, `btime` of /proc/stat on Linux.
 */
export async function bootedAt(): Promise<number | null> {
  if (process.platform === "linux") {
    try {
      const line = readFileSync("/proc/stat", "utf8").match(/^btime (\d+)$/m)
      return line?.[1] === undefined ? null : Number(line[1]) * 1_000
    } catch {
      return null
    }
  }
  const sysctl = Bun.spawn([systemTool("sysctl"), "-n", "kern.boottime"], {
    stdout: "pipe",
    stderr: "ignore",
  })
  const text = await new Response(sysctl.stdout).text()
  await sysctl.exited
  const sec = text.match(/sec = (\d+)/)?.[1]
  return sec === undefined ? null : Number(sec) * 1_000
}

/** A shell in the record of a Claude Code process, with its start time. */
type Shell = { pid: number; startedAt: number }

/**
 * The shells in the record folder of a Claude Code process. A file with no
 * start time that can be read names no shell: its group runs on.
 */
function recordedShells(records: string, pgid: number): Shell[] {
  const folder = join(records, String(pgid))
  if (!trustRecords(records)) return []
  let names: string[]
  try {
    names = readdirSync(folder)
  } catch {
    // No record: Claude Code started no shell, or the driver gave no script.
    return []
  }
  const shells: Shell[] = []
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    try {
      const startedAt = parseStart(readFileSync(join(folder, name), "utf8"))
      if (startedAt !== null) shells.push({ pid: Number(name), startedAt })
    } catch {
      // The file went away.
    }
  }
  return shells
}

/**
 * The last change of the record folder of a Claude Code process, in ms, or
 * 0: the driver makes it at the start of the process, and each new shell id
 * adds a file to it.
 */
function recordMadeAt(records: string, pgid: number): number {
  try {
    if (!trustRecords(records)) return 0
    return statSync(join(records, String(pgid))).mtimeMs
  } catch {
    return 0
  }
}

/**
 * The scope that the record folder of a Claude Code process names, or null:
 * no scope, a folder that is not safe, or a name that the driver does not
 * give out.
 */
function recordedScope(records: string, pgid: number): string | null {
  try {
    if (!trustRecords(records)) return null
    const name = readFileSync(join(records, String(pgid), scopeName), "utf8")
    return scopeForm.test(name) ? name : null
  } catch {
    return null
  }
}

/** A process that holds a file open on a descriptor. */
type Holder = { pid: number; fd: string; dev: number; ino: number }

/**
 * The processes that hold the mark of a Claude Code process on `markFd`,
 * matched by the device and inode of the open file, so a process that has
 * another file on that descriptor never counts. Null when the search took
 * longer than `markCapMs`. An empty list when the record has no mark.
 */
async function markHolders(
  records: string,
  pgid: number,
): Promise<number[] | null> {
  if (!trustRecords(records)) return []
  const path = join(records, String(pgid), markName)
  const mark = lstatSync(path, { throwIfNoEntry: false })
  const uid = process.getuid?.()
  if (mark === undefined || !mark.isFile()) return []
  if (uid !== undefined && mark.uid !== uid) return []
  // The cap is hard: the search loses to the timer whatever it waits on (a
  // child of lsof that keeps its stdout open, a stat of a file on a dead
  // network mount). A stopped search ends what it can.
  const stop = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const cap = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), markCapMs)
  })
  try {
    const found = await Promise.race([
      process.platform === "linux"
        ? procHolders(mark.ino, stop.signal)
        : lsofHolders(path, stop.signal),
      cap,
    ])
    if (found === null) return null
    return found
      .filter(
        (holder) =>
          holder.fd === String(markFd) &&
          holder.dev === mark.dev &&
          holder.ino === mark.ino,
      )
      .map((holder) => holder.pid)
  } finally {
    clearTimeout(timer)
    stop.abort()
  }
}

/**
 * The holders of `markFd` from /proc on Linux. A stat of
 * `/proc/<pid>/fd/<n>` gives the open file, also when it was removed. The
 * fd folder of a process of another user cannot be read, so it is skipped.
 * It reads `/proc/<pid>/fdinfo/<n>` first, which never touches the open
 * file: a stat of a file on a dead network mount can hang. Only
 * a descriptor with the inode of the mark (`ino`), or with no inode in its
 * fdinfo, takes the stat.
 */
async function procHolders(
  ino: number,
  signal: AbortSignal,
): Promise<Holder[]> {
  const uid = process.getuid?.()
  const holders: Holder[] = []
  for (const name of await readdir("/proc")) {
    if (signal.aborted) break
    if (!/^\d+$/.test(name)) continue
    try {
      if (uid !== undefined && (await stat(`/proc/${name}`)).uid !== uid) {
        continue
      }
      // It throws when the descriptor is closed.
      const info = await Bun.file(`/proc/${name}/fdinfo/${markFd}`).text()
      const found = /^ino:\s*(\d+)$/m.exec(info)?.[1]
      if (found !== undefined && Number(found) !== ino) continue
      const file = await stat(`/proc/${name}/fd/${markFd}`)
      holders.push({
        pid: Number(name),
        fd: String(markFd),
        dev: file.dev,
        ino: file.ino,
      })
    } catch {
      // The process ended, or it has no such descriptor.
    }
  }
  return holders
}

/**
 * The holders of the file at `path` from `lsof` on macOS, each with its
 * descriptor and the device and inode of the open file. `lsof` lists only
 * the processes that the runner user may read. The path of `lsof` is fixed,
 * so an `lsof` that the agent put on the PATH of the runner never runs.
 */
async function lsofHolders(
  path: string,
  signal: AbortSignal,
): Promise<Holder[]> {
  const lsof = Bun.spawn(
    ["/usr/sbin/lsof", "-n", "-P", "-w", "-F", "pfDi", "--", path],
    { stdout: "pipe", stderr: "ignore" },
  )
  const reader = lsof.stdout.getReader()
  // A child of lsof can keep the pipe open after the kill, so the reader
  // lets go of it too.
  const stop = () => {
    lsof.kill("SIGKILL")
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener("abort", stop, { once: true })
  try {
    const decoder = new TextDecoder()
    let text = ""
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
    }
    await lsof.exited
    const holders: Holder[] = []
    let pid = 0
    let holder: Holder | null = null
    for (const line of text.split("\n")) {
      const [tag, value] = [line.slice(0, 1), line.slice(1)]
      if (tag === "p") pid = Number(value)
      else if (tag === "f") {
        holder = { pid, fd: value, dev: -1, ino: -1 }
        holders.push(holder)
      } else if (tag === "D" && holder !== null) holder.dev = Number(value)
      else if (tag === "i" && holder !== null) holder.ino = Number(value)
    }
    return holders
  } finally {
    signal.removeEventListener("abort", stop)
  }
}

/** A group, and the time span in which a root of it started. */
type Span = { group: number; from: number; to: number }

/**
 * The spans of the roots at one read of the process table. The group of
 * Claude Code counts from `since` to `until`. A shell group counts only
 * from the start of its shell, and only while it can be that shell's:
 *
 * - The shell runs (a process with its id and its start): up to now.
 * - Another process has its id: up to the start of that process. The
 *   kernel gives out a group id only when the group is empty, so the shell
 *   left no process in the group, and each member is the new process's.
 * - No process has its id: up to the end of the shell's longest life, and
 *   no later than `until` when the caller knows the end of the agent.
 *
 * Each lower bound is `startSlackMs` earlier, and the bound before another
 * process is `startSlackMs` earlier too, because a read of a start can be
 * that early. A lower bound that is earlier adds no process of another
 * owner: the group did not exist before the agent or the shell started.
 */
function spans(
  pgid: number,
  shells: Shell[],
  bounds: { since: number; until: number; known: boolean; life: number },
  rows: Row[],
): Span[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const result: Span[] = [
    { group: pgid, from: bounds.since - startSlackMs, to: bounds.until },
  ]
  for (const shell of shells) {
    const row = byPid.get(shell.pid)
    const from = shell.startedAt - startSlackMs
    if (row !== undefined && sameStart(row.startedAt, shell.startedAt)) {
      result.push({ group: shell.pid, from, to: Infinity })
    } else if (row !== undefined) {
      const to = row.startedAt - startSlackMs - 1
      result.push({ group: shell.pid, from, to })
    } else {
      const end = shell.startedAt + bounds.life
      const to = bounds.known ? Math.min(end, bounds.until) : end
      result.push({ group: shell.pid, from, to })
    }
  }
  return result
}

/**
 * The processes that the agent left. A root is a process in a group of
 * `spans` that started inside the span of that group. Each process under a
 * root in the process tree also counts, also in another group and with no
 * upper bound, so a later child of a job ends too. Each process in `marked`
 * (the holders of the mark) is a root too, when the runner user runs it. A
 * process that started before `since` is not the agent's.
 */
function members(
  pgid: number,
  shells: Shell[],
  bounds: { since: number; until: number; known: boolean; life: number },
  rows: Row[],
  marked: number[] = [],
): number[] {
  const young = rows.filter(
    (row) => row.startedAt >= bounds.since - startSlackMs,
  )
  const roots = spans(pgid, shells, bounds, rows)
  const found = new Set(
    young
      .filter((row) =>
        roots.some(
          (span) =>
            span.group === row.pgid &&
            row.startedAt >= span.from &&
            row.startedAt <= span.to,
        ),
      )
      .map((row) => row.pid),
  )
  // A holder of the mark is a root too, when it is a process of the runner
  // user that started after the agent.
  const uid = process.getuid?.()
  const holders = new Set(marked)
  for (const row of young) {
    if (holders.has(row.pid) && (uid === undefined || row.uid === uid)) {
      found.add(row.pid)
    }
  }
  let grew = true
  while (grew) {
    grew = false
    for (const row of young) {
      if (!found.has(row.pid) && found.has(row.ppid)) {
        found.add(row.pid)
        grew = true
      }
    }
  }
  found.delete(process.pid)
  return [...found]
}

/**
 * Ends the process group of a Claude Code process, the group of each shell
 * in its record, each holder of its mark, and each process under them, and
 * waits until each one is gone. The leader may have exited already. It
 * reads the tree before the kill, because a child whose parent died moves
 * to the init process. It resolves with the ids that still ran at the
 * deadline: an empty list when all ended. Then it removes the record. One
 * search for the mark can run past `timeoutMs`, by at most `markCapMs`.
 * On Linux, it first ends each process in the cgroup of the scope that the
 * record names (runner issue 25).
 *
 * It ends only the processes that `members` names (runner spec 5.5).
 * `until` is the latest start of a process in the group of Claude Code: its
 * exit, or now while it runs. With none, it is the last start that the
 * record knows plus `restartMarginMs`. The caller checks first that the
 * start was after the last boot, and that no other process has the id of
 * the leader now: macOS reuses a process id.
 */
export async function endProcessGroup(
  pgid: number,
  options: {
    since?: number
    until?: number
    timeoutMs?: number
    records?: string
    log?: (line: string) => void
  } = {},
): Promise<number[]> {
  const deadline = Date.now() + (options.timeoutMs ?? 5_000)
  const log = options.log ?? ((line: string) => console.warn(line))
  const since = options.since ?? 0
  const records = options.records ?? shellRecords()
  const shells = recordedShells(records, pgid)
  const last = Math.max(
    since,
    recordMadeAt(records, pgid),
    ...shells.map((shell) => shell.startedAt),
  )
  // `ps` gives whole seconds, rounded down.
  const until =
    Math.ceil((options.until ?? last + restartMarginMs) / 1_000) * 1_000
  const bounds = {
    since,
    until,
    known: options.until !== undefined,
    life: shellLifeMs(),
  }
  // The cgroup holds each process of the agent, also one that no record and
  // no mark finds. The walk below then ends what is left outside it.
  const unit = recordedScope(records, pgid)
  if (unit !== null && !(await killScope(unit, deadline, log))) {
    log(
      `runner: the runner could not end the scope ${unit} of process group ${pgid}, so the group ends without it`,
    )
  }
  // A search past its time cap stops the use of the mark for this end, so a
  // slow `lsof` never holds up the end of the turn.
  let marking = true
  const marked = async () => {
    if (!marking) return []
    let found: number[] | null
    try {
      found = await markHolders(records, pgid)
    } catch (error) {
      marking = false
      log(
        `runner: the search for the mark of process group ${pgid} failed (${String(error)}), so the group ends without it`,
      )
      return []
    }
    if (found !== null) return found
    marking = false
    log(
      `runner: the search for the mark of process group ${pgid} took over ${markCapMs}ms, so the group ends without it`,
    )
    return []
  }
  // The search for the mark comes before the read of the process table, so
  // each holder that it finds is in that read.
  const first = await marked()
  let left = members(pgid, shells, bounds, await processTable(), first)
  while (true) {
    for (const pid of left) {
      try {
        process.kill(pid, "SIGKILL")
      } catch {
        // It ended already.
      }
    }
    // A process can start a child between the read and the kill.
    const holders = await marked()
    const rows = await processTable()
    const running = new Set(rows.map((row) => row.pid))
    const now = members(pgid, shells, bounds, rows, holders)
    left = [...new Set([...left, ...now])].filter((pid) => running.has(pid))
    if (left.length === 0) {
      if (trustRecords(records)) {
        rmSync(join(records, String(pgid)), { recursive: true, force: true })
      }
      return left
    }
    if (Date.now() > deadline) return left
    await Bun.sleep(20)
  }
}
