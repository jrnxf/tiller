// `tiller-runner start --json` and `stop --json` (runner spec 5.19). The Mac
// app runs them over SSH on a machine that it adds, as a plain process with
// no service: `start` at each connect, `stop` before a remove or an update.
// Each prints exactly one JSON line.
//
// `start` detaches the runner with `detached: true`, which calls `setsid()`
// in the child, so the runner outlives the SSH session that started it. A
// Mac has no `setsid` program, so the detach lives here, not in a shell line.
//
// The runner writes the run file (`runner.json` in the data folder) once it
// serves, only when `start` started it (`TILLER_RUNNER_PLAIN=1`), or the
// service that the runner itself installed for an automation
// (`systemd/added.ts`). A runner that another service or a terminal started
// has no run file, so `start` reports it as `managed: "other"`, and `stop`
// leaves it alone.
//
// `stop` sends SIGTERM only to the pid of the run file, and only while that
// pid has the start time of the file and runs the same binary as `stop`
// itself. A pid that the system gave to another process, or a run file that
// names a process of the owner, gets no signal. A live runner of another
// binary (another version) keeps its run file, so the stop of its own
// version still finds it. A live process of the runner binary with another
// start time (a step of the clock) keeps it too, and gets no signal.
import { randomUUID } from "node:crypto"
import {
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { constants } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import { parseStart, psEnv, sameStart } from "../drivers/claude/process"
import { defaultDataFolder, SOCKET_FILE } from "../launchd/paths"
import { readSmallFile } from "../launchd/starts"
import { ownerEnv } from "../service/env"
import { systemTool } from "../system/tools"
import { makeAddedUnit, type AddedUnit } from "../systemd/added"
import { STOP_WAIT_MS } from "./limits"
import { openPidfd, type Pidfd } from "./pidfd"

import type { AtReboot } from "../service/added"

/** The run file in the data folder. */
export const RUN_FILE = "runner.json"

/** Set by `start` for the runner that it starts. */
export const PLAIN_ENV = "TILLER_RUNNER_PLAIN"

/** How long `start` waits for the socket of a new runner. */
export const START_WAIT_MS = 15_000

/** How long one read of `GET /v1/info` may take. The first one waits 3s. */
const INFO_TIMEOUT_MS = 5_000
/** The least time of a read in the start wait, so it ends by the wait plus 1s. */
const LAST_READ_MS = 1_000

const POLL_MS = 100

/** The runner writes its run file at most 5s after it serves (`main.ts`). */
const RUN_FILE_WAIT_MS = 6_000

/** From the exit of a runner to the socket of one that started beside it. */
const OTHER_START_MS = 2_000

/** How often the start wait asks systemd for the state of our unit. */
const STATE_MS = 500

const runFileSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.number(),
  build: z.string(),
  binary: z.string(),
  socket: z.string(),
  /** The version of the runner. A runner from source, or an older one, has none. */
  version: z.string().nullable().optional(),
  /** What a reboot does to its automations. An older runner has none. */
  atReboot: z.enum(["starts", "stops"]).nullable().optional(),
  /** The names of the variables that keep it from being a service. */
  lostEnv: z.array(z.string()).optional(),
})

export type RunFile = z.infer<typeof runFileSchema>

export type StartLine =
  | {
      ok: true
      action: "start"
      status: "up"
      managed: "plain" | "other"
      /** Whether this call started the runner. */
      started: boolean
      /** A runner of the run file that runs another binary than this command. */
      stale: boolean
      /** The binary of the run file, or null with no run file. */
      binary: string | null
      socket: string
      id: string
      build: string | null
      /** The version of the run file, or null with none. */
      version: string | null
      /**
       * `Bun.semver.order` of `version` against the version of this command:
       * -1 when the runner that serves is older. Null when either one is
       * missing or is not a version.
       */
      order: -1 | 0 | 1 | null
      /**
       * `starts`: the runner is a service, so its automations go on after a
       * reboot. `stops`: it has an active automation, and nothing starts it
       * at boot. Null with no active automation, or when `start` cannot tell.
       */
      atReboot: AtReboot
      /**
       * The names of the variables of the runner that a service on this host
       * would not have. With one, the runner makes no service.
       */
      lostEnv: string[]
      /**
       * This command knows `home --json`. An older one takes an unknown word as
       * a start of the runner, so the Mac app reads this first.
       */
      takesHome: true
    }
  | {
      ok: true
      action: "start"
      status: "down"
      /**
       * `start-limit`: the runner failed to start 5 times in 5m and stops
       * the loop (runner issue 27). `exited`: it exited before it served.
       * `timeout`: no runner answered in time. A runner that this call
       * started is ended. A runner that runs already, or a process that
       * holds the socket, is left, and no second runner starts.
       */
      reason: "start-limit" | "exited" | "timeout"
      error: string
    }
  | {
      ok: true
      action: "start"
      status: "down"
      /**
       * A runner of a newer version served this data folder, so it may have
       * migrated the store. An older runner fails at each start on it, so
       * `start` starts none.
       */
      reason: "newer"
      /** The version of the served-version file. */
      version: string
      error: string
    }
  | { ok: false; action: "start"; error: string }

export type StopLine =
  | { ok: true; action: "stop"; status: "down"; stopped: boolean }
  | { ok: false; action: "stop"; managed?: "other"; error: string }
  | {
      ok: false
      action: "stop"
      /**
       * The process of the run file runs another binary than this command,
       * such as another version. `binary` is the one the run file names.
       */
      reason: "other-binary"
      binary: string
      error: string
    }
  | {
      ok: false
      action: "stop"
      /**
       * The process of the run file runs the runner binary (or a binary that
       * `stop` cannot read), but its start time differs from the file, such
       * as after a step of the clock.
       * `stop` cannot tell that it is the runner, so it sends no signal and
       * keeps the run file.
       */
      reason: "start-changed"
      error: string
    }

type Options = {
  /** The data folder: `TILLER_RUNNER_DATA` or the default one. */
  folder: string
  /** The command that runs this runner with no argument. */
  command: string[]
  /** The binary that runs this command, which a runner of the run file must run too. */
  execPath: string
  /** The version of this command, or null from source. */
  version?: string | null
  /** The service that the runner installed for an automation, on Linux. */
  service?: Pick<AddedUnit, "settle" | "start" | "state"> | null
  startWaitMs?: number
  stopWaitMs?: number
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The run file, or null when there is none or it has a wrong shape. */
export function readRunFile(folder: string): RunFile | null {
  const text = readSmallFile(join(folder, RUN_FILE), 4 * 1024)
  if (text === null) return null
  try {
    const parsed = runFileSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * Writes the run file: a new file, then a rename over the old one, so the
 * write never goes through a link at the path.
 */
export function writeRunFile(folder: string, run: RunFile) {
  const path = join(folder, RUN_FILE)
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, JSON.stringify(run), { flag: "wx", mode: 0o600 })
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

/**
 * The highest version of a runner that served this data folder. It stays as
 * long as the folder, so an older runner never starts on a store that a
 * newer one migrated.
 */
export const SERVED_FILE = "served-version"

/**
 * `Bun.semver.order(a, b)`: -1 when `a` is below `b`. Null when either one is
 * missing or is not a version, on which `Bun.semver.order` throws.
 */
export function versionOrder(
  a: string | null | undefined,
  b: string | null | undefined,
): -1 | 0 | 1 | null {
  if (a === null || a === undefined || b === null || b === undefined) {
    return null
  }
  try {
    return Bun.semver.order(a, b)
  } catch {
    return null
  }
}

/** The version of the served-version file, or null with none. */
export function readServed(folder: string): string | null {
  const text = readSmallFile(join(folder, SERVED_FILE), 256)?.trim() ?? ""
  return text === "" ? null : text
}

/**
 * Writes `version` to the served-version file when it is above the one
 * there, or the file has none or no version. A new file, then a rename, as
 * for the run file.
 */
export function writeServed(folder: string, version: string) {
  if (versionOrder(version, version) === null) return
  const served = readServed(folder)
  const broken = versionOrder(served, served) === null
  if (!broken && versionOrder(version, served) !== 1) return
  const path = join(folder, SERVED_FILE)
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, `${version}\n`, { flag: "wx", mode: 0o600 })
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

/** Removes the run file of this process, and only that one. */
export function removeRunFile(folder: string, pid = process.pid) {
  if (readRunFile(folder)?.pid !== pid) return
  rmSync(join(folder, RUN_FILE), { force: true })
}

/** The start time of a process, by `ps -o lstart=`, or null when it is gone. */
export async function processStart(pid: number): Promise<number | null> {
  const ps = Bun.spawn([systemTool("ps"), "-o", "lstart=", "-p", String(pid)], {
    stdout: "pipe",
    stderr: "ignore",
    env: psEnv(),
  })
  const text = await new Response(ps.stdout).text()
  if ((await ps.exited) !== 0) return null
  return parseStart(text)
}

/** The uid of a process, by `ps -o uid=`, or null when ps gives none. */
async function processUid(pid: number): Promise<number | null> {
  const ps = Bun.spawn([systemTool("ps"), "-o", "uid=", "-p", String(pid)], {
    stdout: "pipe",
    stderr: "ignore",
    env: psEnv(),
  })
  const text = (await new Response(ps.stdout).text()).trim()
  if ((await ps.exited) !== 0 || !/^\d+$/.test(text)) return null
  return Number(text)
}

function realPath(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/**
 * The real path of the binary that a process runs, or null. On Linux the
 * kernel gives it. On macOS the first text file of `lsof` is the binary,
 * which the process cannot change, as it can change its `argv[0]`. A
 * missing `lsof`, a failed one or one that prints no file gives null.
 */
async function processBinary(pid: number): Promise<string | null> {
  if (process.platform === "linux") {
    try {
      return realPath(
        readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, ""),
      )
    } catch {
      return null
    }
  }
  let text: string
  try {
    const lsof = Bun.spawn(
      [systemTool("lsof"), "-a", "-p", String(pid), "-d", "txt", "-Fn"],
      { stdout: "pipe", stderr: "ignore" },
    )
    text = await new Response(lsof.stdout).text()
    await lsof.exited
  } catch {
    return null
  }
  const line = text.split("\n").find((part) => part.startsWith("n"))
  return line === undefined ? null : realPath(line.slice(1))
}

/**
 * The runner of the run file. `gone`: its pid ended, or the system gave it
 * to a process with another start time. `ours`: it runs `execPath`.
 * `other-binary`: it runs, with another binary, such as another version.
 */
export type RunState = "gone" | "ours" | "other-binary"

export async function runState(
  run: RunFile,
  execPath: string,
): Promise<RunState> {
  const started = await processStart(run.pid)
  if (started === null || !sameStart(started, run.startedAt)) return "gone"
  const binary = await processBinary(run.pid)
  return binary !== null && binary === realPath(execPath)
    ? "ours"
    : "other-binary"
}

/**
 * Whether the pid of the run file lives and may run the runner: it runs the
 * binary of this command or of the run file, or its binary is unknown.
 * `ps -o lstart=` gives the start time from the wall clock, so a step of the
 * clock (NTP) can move it past the tolerance of `sameStart` while the runner
 * still runs. The binary check works on Linux and macOS alike. When it gives
 * no binary (such as a failed `lsof`), the run file stays. When `ps` gives
 * no start time, signal 0 tells whether the pid lives: ESRCH means that it
 * is gone, and EPERM is a live process of another user, so not the runner.
 *
 * A process of another user is never the runner: `start` runs it as the
 * user of the command. Its binary is hidden (EACCES on `/proc/<pid>/exe`, no
 * text file from `lsof` on macOS), so without the uid check a stale run file
 * whose pid the system gave to such a process would block each stop
 * (runner issue 38).
 */
async function mayRunRunner(run: RunFile, execPath: string): Promise<boolean> {
  if ((await processStart(run.pid)) === null) {
    try {
      process.kill(run.pid, 0)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      // EPERM: a live process of another user, as under `hidepid`.
      if (code === "ESRCH" || code === "EPERM") return false
    }
  }
  // Root can stop the runner of any user, so a uid tells it nothing.
  const own = process.geteuid?.()
  const uid = own === undefined || own === 0 ? null : await processUid(run.pid)
  if (uid !== null && uid !== own) return false
  const binary = await processBinary(run.pid)
  return (
    binary === null ||
    binary === realPath(execPath) ||
    binary === realPath(run.binary)
  )
}

const infoSchema = z.object({ id: z.string() })

/**
 * The id of the runner that serves `socket`, or null when none answers. A
 * read waits 5s at most, and at most 1s past `until`, the end of the start
 * wait.
 */
async function readInfo(
  socket: string,
  until = Infinity,
): Promise<{ id: string } | null> {
  // A runner that serves near the end of the wait still gets 1s to answer,
  // so a slow but sound start is not stopped as a failed one.
  const ms = Math.min(
    INFO_TIMEOUT_MS,
    Math.max(LAST_READ_MS, Math.ceil(until - performance.now())),
  )
  try {
    const response = await fetch("http://runner/v1/info", {
      unix: socket,
      keepalive: false,
      signal: AbortSignal.timeout(ms),
    })
    if (!response.ok) return null
    const parsed = infoSchema.safeParse(await response.json())
    return parsed.success ? { id: parsed.data.id } : null
  } catch {
    return null
  }
}

/** True when a process accepts a connection on `socket`, answer or not. */
async function listens(socket: string): Promise<boolean> {
  try {
    const connection = await Bun.connect({
      unix: socket,
      socket: { data() {} },
    })
    connection.end()
    return true
  } catch {
    return false
  }
}

function socketOf(folder: string, run: RunFile | null): string {
  return run?.socket ?? join(folder, SOCKET_FILE)
}

/** `run` is null for a runner with no live run file: `start` did not start it. */
function upLine(
  socket: string,
  id: string,
  run: RunFile | null,
  started: boolean,
  stale: boolean,
  own: string | null | undefined,
): StartLine {
  return {
    ok: true,
    action: "start",
    status: "up",
    managed: run === null ? "other" : "plain",
    started,
    stale,
    binary: run?.binary ?? null,
    socket,
    id,
    build: run?.build ?? null,
    version: run?.version ?? null,
    order: versionOrder(run?.version, own),
    atReboot: run?.atReboot ?? null,
    lostEnv: run?.lostEnv ?? [],
    takesHome: true,
  }
}

/** Waits for a runner of this folder that serves and has a run file. */
async function waitUp(
  folder: string,
  until: number,
  gone: () => boolean | Promise<boolean>,
): Promise<{ socket: string; id: string; run: RunFile } | null> {
  while (performance.now() < until && !(await gone())) {
    const run = readRunFile(folder)
    if (run !== null) {
      const info = await readInfo(run.socket, until)
      if (info !== null) return { socket: run.socket, id: info.id, run }
    }
    await pause(POLL_MS)
  }
  return null
}

export async function startRunner(options: Options): Promise<StartLine> {
  const { folder } = options
  // Before the look for a runner: with linger off, the SSH login itself can
  // start our unit, and the logout then ends it.
  const ours = await settleService(options.service ?? null)
  // One wait for the whole command, the reads of a runner that does not
  // answer included.
  const until = performance.now() + (options.startWaitMs ?? START_WAIT_MS)
  const run = readRunFile(folder)
  const socket = socketOf(folder, run)
  const state = run === null ? "gone" : await runState(run, options.execPath)
  const stale = state === "other-binary"
  // Our service serves a moment before it writes its run file, such as when
  // this SSH login started it. Without the file it looks like another runner.
  const unnamed = async (id: string) => {
    const end = Math.min(until, performance.now() + RUN_FILE_WAIT_MS)
    const up = ours ? await waitUp(folder, end, () => false) : null
    return up === null
      ? upLine(socket, id, null, false, false, options.version)
      : upLine(up.socket, up.id, up.run, false, false, options.version)
  }
  const info = await readInfo(socket, until)
  if (info !== null)
    return state === "gone"
      ? unnamed(info.id)
      : upLine(socket, info.id, run, false, stale, options.version)
  if (run !== null && state !== "gone") {
    // A runner of the run file that does not answer yet: it starts. A runner
    // of another version too, so the store never gets a second runner.
    const up = await waitUp(folder, until, () => false)
    if (up !== null)
      return upLine(up.socket, up.id, up.run, false, stale, options.version)
    return {
      ok: true,
      action: "start",
      status: "down",
      reason: "timeout",
      error: `The runner with pid ${run.pid} runs but does not answer on ${socket}.`,
    }
  }
  // A process that holds the socket but does not answer: a runner that
  // `start` did not start, and that starts or is busy. A second runner never
  // starts on its store. A socket file with no process on it does not count.
  while (await listens(socket)) {
    if (performance.now() >= until) {
      return {
        ok: true,
        action: "start",
        status: "down",
        reason: "timeout",
        error: `A process listens on ${socket} but does not answer, so start does not start a second runner.`,
      }
    }
    await pause(POLL_MS)
    const later = await readInfo(socket, until)
    if (later !== null) return unnamed(later.id)
  }
  // A newer runner may have migrated the store. An older runner would fail
  // at each start on it and use up the start limit (runner issue 27).
  const own = options.version ?? null
  const served = readServed(folder)
  if (served !== null && versionOrder(own, served) === -1) {
    return {
      ok: true,
      action: "start",
      status: "down",
      reason: "newer",
      version: served,
      error: `A newer runner (${served}) already updated the store on this host, so this app does not start its older runner (${own}). Update the app.`,
    }
  }
  // With our service on the host, systemd starts the runner. At boot it may
  // start it at this moment too, and then this start waits for the same one.
  // When systemd does not start it, the runner starts as a plain process.
  if (await startService(options.service ?? null)) {
    const service = options.service
    const state = async () => (await service?.state()) ?? "runs"
    let looked = performance.now()
    let last = await state()
    const up = await waitUp(folder, until, async () => {
      if (performance.now() - looked >= STATE_MS) {
        last = await state()
        looked = performance.now()
      }
      return last === "ended"
    })
    if (up !== null)
      return upLine(up.socket, up.id, up.run, true, false, options.version)
    if (last === "ended") return startLimit()
    if (last === "failed") {
      return {
        ok: true,
        action: "start",
        status: "down",
        reason: "exited",
        error:
          "The service of the runner exited before it served. The log of the runner says why.",
      }
    }
    return {
      ok: true,
      action: "start",
      status: "down",
      reason: "timeout",
      error: `The service of the runner started but did not serve ${socket} in time. The log of the runner says why.`,
    }
  }
  let child: ReturnType<typeof Bun.spawn>
  try {
    child = Bun.spawn(options.command, {
      // `setsid()` in the child: the end of the SSH session does not end it.
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
      env: { ...ownerEnv(), [PLAIN_ENV]: "1" },
    })
  } catch (error) {
    return { ok: false, action: "start", error: message(error) }
  }
  child.unref()
  let exit: number | null = null
  void child.exited.then((code) => {
    exit = code
  })
  const up = await waitUp(folder, until, () => exit !== null)
  if (up !== null)
    return upLine(up.socket, up.id, up.run, true, false, options.version)
  if (exit !== null) {
    // Two starts at the same moment: one runner takes the store, and the other
    // one exits. The first one can still be on its way up.
    const grace = performance.now() + OTHER_START_MS
    const other = await waitUp(
      folder,
      until,
      async () => performance.now() >= grace && !(await listens(socket)),
    )
    if (other !== null) {
      const { socket: at, id, run: its } = other
      return upLine(at, id, its, false, false, options.version)
    }
  }
  if (exit === 0) return startLimit()
  if (exit !== null) {
    return {
      ok: true,
      action: "start",
      status: "down",
      reason: "exited",
      error: `The runner exited with status ${exit} before it served. Its log says why.`,
    }
  }
  child.kill("SIGTERM")
  return {
    ok: true,
    action: "start",
    status: "down",
    reason: "timeout",
    error: `The runner did not serve ${socket} in ${Math.round((options.startWaitMs ?? START_WAIT_MS) / 1000)}s, so it was stopped.`,
  }
}

/** The runner exits 0 before it serves only when it stops the loop. */
function startLimit(): StartLine {
  return {
    ok: true,
    action: "start",
    status: "down",
    reason: "start-limit",
    error:
      "The runner failed to start 5 times in 5m, so it stops the loop. Its log says why.",
  }
}

async function settleService(service: Options["service"]): Promise<boolean> {
  try {
    return (await service?.settle()) ?? false
  } catch {
    // The start then finds what runs, as with no service.
    return false
  }
}

async function startService(service: Options["service"]): Promise<boolean> {
  try {
    return (await service?.start()) ?? false
  } catch {
    // Such as a config folder that this user cannot write.
    return false
  }
}

/** A pidfd of a process that ended before the open: each send fails. */
const GONE: Pidfd = {
  send() {
    throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" })
  },
  close() {},
}

export async function stopRunner(options: Options): Promise<StopLine> {
  const run = readRunFile(options.folder)
  // On Linux, the pidfd is open before the check, so the check sees the
  // process that the signal reaches, or a new one that fails the check
  // (runner issue 37). On macOS, a gap stays between the check and the
  // signal.
  // `gone`: no process had the pid at the open, so a process that has it
  // at the check is a new one, and it gets no signal.
  const held = run === null ? null : openPidfd(run.pid)
  try {
    return await stopHeld(options, run, held === "gone" ? GONE : held)
  } finally {
    if (held !== null && held !== "gone") held.close()
  }
}

async function stopHeld(
  options: Options,
  run: RunFile | null,
  held: Pidfd | null,
): Promise<StopLine> {
  const { folder } = options
  const state = run === null ? "gone" : await runState(run, options.execPath)
  if (run !== null && state === "other-binary") {
    // The run file stays: the stop of the version that runs needs it.
    return {
      ok: false,
      action: "stop",
      reason: "other-binary",
      binary: run.binary,
      error: `The process with pid ${run.pid} runs another binary than this command, so this command does not stop it. The run file names ${run.binary}.`,
    }
  }
  if (run !== null && state === "gone") {
    if (await mayRunRunner(run, options.execPath)) {
      // Likely the runner, after a step of the clock. A removed run file
      // would make it a runner that `start` did not start.
      return {
        ok: false,
        action: "stop",
        reason: "start-changed",
        error: `The process with pid ${run.pid} runs the runner binary, or a binary that this command cannot read, but its start time differs from the run file, so this command does not stop it. The run file stays.`,
      }
    }
    rmSync(join(folder, RUN_FILE), { force: true })
  }
  if (run === null || state === "gone") {
    if ((await readInfo(socketOf(folder, run))) !== null) {
      return {
        ok: false,
        action: "stop",
        managed: "other",
        error:
          "A runner that `start` did not start serves this data folder. Stop it with the tool that started it, such as `tiller-runner service remove`.",
      }
    }
    return { ok: true, action: "stop", status: "down", stopped: false }
  }
  try {
    // Through the pidfd, a runner that ended after the check gives ESRCH,
    // and no process that took its pid gets the signal.
    if (held === null) process.kill(run.pid, "SIGTERM")
    else held.send(constants.signals.SIGTERM)
  } catch (error) {
    // A failed pidfd send goes on to the wait, whatever its errno: the
    // errno comes from a second FFI call, so it may not be the one of the
    // send. The wait checks the runner again, and a process that took its
    // pid got no signal.
    if (held === null && (error as NodeJS.ErrnoException).code !== "ESRCH") {
      return { ok: false, action: "stop", error: message(error) }
    }
  }
  // After the signal, a binary check that gives no binary (a failed `lsof`)
  // or a step of the clock must not count as a stop: the run file stays, so
  // a remove does not delete the binary of a runner that still runs.
  const until = performance.now() + (options.stopWaitMs ?? STOP_WAIT_MS)
  while (performance.now() < until) {
    if (!(await mayRunRunner(run, options.execPath))) break
    await pause(POLL_MS)
  }
  if (await mayRunRunner(run, options.execPath)) {
    return {
      ok: false,
      action: "stop",
      error: `The runner with pid ${run.pid} did not stop in ${Math.round((options.stopWaitMs ?? STOP_WAIT_MS) / 1000)}s.`,
    }
  }
  rmSync(join(folder, RUN_FILE), { force: true })
  return { ok: true, action: "stop", status: "down", stopped: true }
}

/**
 * `start` or `stop` with `--json`, from `runner/main.ts`. It gives the exit
 * status: 0 when the line has `ok: true`.
 */
export async function runRemote(
  action: "start" | "stop",
  args: readonly string[],
  options: {
    command: string[]
    folder?: string
    logs: string
    version: string | null
    /** Only a compiled runner has a service of its own. */
    compiled: boolean
  },
): Promise<number> {
  const folder = options.folder ?? defaultDataFolder()
  const service =
    options.compiled && process.platform === "linux"
      ? makeAddedUnit({ folder, logs: options.logs, binary: process.execPath })
      : null
  const line =
    args.length !== 1 || args[0] !== "--json"
      ? { ok: false, action, error: `Usage: tiller-runner ${action} --json` }
      : await (action === "start" ? startRunner : stopRunner)({
          folder,
          service,
          command: options.command,
          execPath: process.execPath,
          version: options.version,
        })
  process.stdout.write(`${JSON.stringify(line)}\n`)
  return line.ok ? 0 : 1
}
