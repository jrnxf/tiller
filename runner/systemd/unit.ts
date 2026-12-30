// The systemd user unit of the runner on Linux (runner spec 5.18), the
// twin of the launch agent on macOS (`runner/launchd/agent.ts`). The
// `service` command of the runner installs it with no sudo: the unit lives
// in the config folder of the user, and `systemctl --user` starts it.
//
// The user manager runs while the user has a session. Without linger, it
// stops at the last logout, and the runner with it. The command does not
// turn linger on: `status` reports it, and the owner decides.
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"

import { systemClock, type AgentStatus, type Clock } from "../launchd/agent"
import { socketLink, type RunnerLink } from "../launchd/link"
import {
  BINARY_FILE,
  defaultDataFolder,
  defaultLogFolder,
  SOCKET_FILE,
} from "../launchd/paths"
import { EXIT_TIMEOUT_S, THROTTLE_S } from "../launchd/plist"
import { systemTool } from "../system/tools"

/** The name of the unit (the tiller identifiers spec, section 5.5). */
export const UNIT_NAME = "tiller-runner.service"

/** Runs `systemctl --user` with these arguments, and gives its exit status. */
export type Systemctl = (args: readonly string[]) => Promise<number>

/** Runs a program, and gives its stdout, or null when it fails. */
export type ReadCommand = (argv: readonly string[]) => Promise<string | null>

type Env = Readonly<Record<string, string | undefined>>

export type UserUnitOptions = {
  /** The runner binary to install: the running binary of the command. */
  bundled: string
  home?: string
  env?: Env
  systemctl?: Systemctl
  read?: ReadCommand
  link?: RunnerLink
  clock?: Clock
  uid?: number
}

export type UnitState = {
  /** The unit file exists. */
  installed: boolean
  status: AgentStatus
  /** The socket of the runner, in the data folder that the unit pins. */
  socket: string
  /** The linger of the user: false means that a logout stops the runner. */
  linger: boolean | null
}

export type UserUnit = {
  readonly unitPath: string
  /** Copies the binary, writes the unit, enables it and (re)starts it. */
  install(): Promise<AgentStatus>
  status(): Promise<UnitState>
  /** Stops and disables the unit, and removes it and the binary. The store stays. */
  uninstall(): Promise<void>
}

export class UnitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "UnitError"
  }
}

/** The poll of the socket after a start, in ms. */
const POLL_MS = 250

function statusOf(error: unknown): number {
  if (error === null) return 0
  const code = (error as { code?: unknown }).code
  return typeof code === "number" ? code : 1
}

export const systemSystemctl: Systemctl = (args) =>
  new Promise((done) => {
    execFile(systemTool("systemctl"), ["--user", ...args], (error) => {
      done(statusOf(error))
    })
  })

const systemRead: ReadCommand = ([name = "", ...args]) =>
  new Promise((done) => {
    execFile(systemTool(name), args, (error, stdout) => {
      done(error === null ? stdout : null)
    })
  })

/**
 * Refuses a path that a unit cannot hold. systemd refuses `"`, `'`, `\` and
 * a control character in the program path, and it does not expand `$`
 * there, so an escape of `$` breaks the path. U+2028 and U+2029 end the
 * line that `pinned` reads back, so the folders of the unit get lost. The
 * text names the variable that sets this path at an install.
 */
export function unitSafe(
  path: string,
  variable = "TILLER_RUNNER_DATA",
): string {
  if (!isAbsolute(path) || /["'\\$\u2028\u2029]|\p{Cc}/u.test(path)) {
    throw new UnitError(
      `The runner path ${JSON.stringify(path)} holds a $, a quote, a backslash, a control character or a line separator, and a systemd unit cannot hold it. Set ${variable} to a folder without them.`,
    )
  }
  return path
}

/**
 * One word of the unit, in double quotes (`systemd.syntax(7)`). A `%`
 * specifier is doubled, so the value stays as it is.
 */
function quoted(value: string): string {
  return `"${value.replaceAll("%", "%%")}"`
}

/** The program of `ExecStart`, as one word. */
export function execWord(path: string): string {
  return quoted(unitSafe(path))
}

/** The folders that the `Environment=` lines of a unit text pin. */
export function pinned(text: string | null) {
  const value = (name: string) => {
    const line = new RegExp(`^Environment="TILLER_RUNNER_${name}=(.*)"$`, "m")
    return line.exec(text ?? "")?.[1]?.replaceAll("%%", "%")
  }
  return { data: value("DATA"), logs: value("LOGS") }
}

/**
 * The unit text. Two `Environment=` lines pin the data and log folders of
 * the install, because the runner under systemd gets the environment of
 * the user manager, not of the SSH shell. No other variable goes in: the
 * runner reads the `PATH` of the login shell itself
 * (`runner/launchd/shell-path.ts`).
 * - `Restart=on-failure`, as the `KeepAlive` of the plist: a runner that
 *   stops a loop of failed starts exits 0 and stays down (runner issue 27).
 * - `KillMode=mixed`: a stop sends `SIGTERM` to the runner only, so it
 *   suspends its turns and the next start resumes them (spec 5.5).
 * `mark` is one more variable, with a value that needs no check: the unit
 * that the runner writes by itself has one (`added.ts`).
 */
export function makeUnit(
  program: string,
  data: string,
  logs: string,
  mark?: string,
): string {
  return [
    mark === undefined
      ? "# Written by `tiller-runner service install` (runner spec 5.18)."
      : "# Written by tiller for an automation on this machine (runner spec 5.20).",
    "[Unit]",
    "Description=tiller runner",
    "",
    "[Service]",
    `ExecStart=${execWord(program)}`,
    `Environment=${quoted(`TILLER_RUNNER_DATA=${unitSafe(data)}`)}`,
    `Environment=${quoted(`TILLER_RUNNER_LOGS=${unitSafe(logs, "TILLER_RUNNER_LOGS")}`)}`,
    ...(mark === undefined ? [] : [`Environment=${quoted(mark)}`]),
    "Restart=on-failure",
    `RestartSec=${THROTTLE_S}`,
    "KillMode=mixed",
    `TimeoutStopSec=${EXIT_TIMEOUT_S}`,
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n")
}

/** The folder of user units (`systemd.unit(5)`, "User Unit Search Path"). */
export function unitFolder(home: string, env: Env): string {
  const set = env.XDG_CONFIG_HOME
  const config =
    set !== undefined && isAbsolute(set) ? set : join(home, ".config")
  return join(config, "systemd", "user")
}

/** Writes a temporary file in the same folder, then renames it over the path. */
export async function replace(
  path: string,
  write: (temp: string) => Promise<void>,
  mode: number,
) {
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    await write(temp)
    await chmod(temp, mode)
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

export function makeUserUnit(options: UserUnitOptions): UserUnit {
  const home = options.home ?? homedir()
  const env = options.env ?? process.env
  const systemctl = options.systemctl ?? systemSystemctl
  const read = options.read ?? systemRead
  const clock = options.clock ?? systemClock
  const uid = options.uid ?? process.getuid?.() ?? 0
  const unitPath = join(unitFolder(home, env), UNIT_NAME)
  const fallback = {
    data: defaultDataFolder(home, "linux", env),
    logs: defaultLogFolder(home, "linux", env),
  }

  /**
   * The folders of the runner. A unit pins them, so a status, a remove or a
   * second install from a shell with another environment finds the runner
   * where it runs. An `TILLER_RUNNER_DATA` set for an install wins.
   */
  async function folders(installing: boolean) {
    const text = existsSync(unitPath) ? await readFile(unitPath, "utf8") : null
    const pin = pinned(text)
    const pick = (
      set: string | undefined,
      kept: string | undefined,
      base: string,
    ) => resolve(installing ? (set ?? kept ?? base) : (kept ?? set ?? base))
    const data = pick(env.TILLER_RUNNER_DATA, pin.data, fallback.data)
    const logs = pick(env.TILLER_RUNNER_LOGS, pin.logs, fallback.logs)
    return { data, logs }
  }

  /** The link of the runner in this data folder. */
  function linkOf(data: string): RunnerLink {
    return options.link ?? socketLink(join(data, SOCKET_FILE))
  }

  async function must(args: readonly string[]) {
    const status = await systemctl(args)
    if (status !== 0) {
      throw new UnitError(
        `systemctl --user ${args.join(" ")} failed with status ${status}. A user manager must run for this user: sign in over SSH or on the console, not with su.`,
      )
    }
  }

  async function waitUp(link: RunnerLink): Promise<AgentStatus> {
    const deadline = clock.now() + (THROTTLE_S + 10) * 1_000
    for (;;) {
      if (await link.info()) return "up"
      if (clock.now() >= deadline) return "down"
      await clock.sleep(POLL_MS)
    }
  }

  async function install(): Promise<AgentStatus> {
    const { data, logs } = await folders(true)
    // A path that a unit cannot hold fails here, before any write.
    unitSafe(data)
    unitSafe(logs, "TILLER_RUNNER_LOGS")
    const made = await mkdir(data, { recursive: true, mode: 0o700 })
    // The unit names the real path, so a link on the way to the data
    // folder that changes later cannot point systemd at another binary.
    // A refusal removes the empty folders that this mkdir made.
    let real: string
    try {
      real = unitSafe(await realpath(data))
    } catch (error) {
      if (made !== undefined) {
        // Only empty folders go, so nothing that someone else wrote is lost.
        for (let dir = data; ; dir = dirname(dir)) {
          await rmdir(dir).catch(() => undefined)
          if (dir === made || dir === dirname(dir)) break
        }
      }
      throw error
    }
    const binFolder = join(real, "bin")
    const binPath = join(binFolder, BINARY_FILE)
    await mkdir(binFolder, { recursive: true, mode: 0o700 })
    if (resolve(options.bundled) !== binPath) {
      await replace(binPath, (temp) => copyFile(options.bundled, temp), 0o755)
    }
    await mkdir(join(unitPath, ".."), { recursive: true })
    const text = makeUnit(binPath, real, logs)
    await replace(unitPath, (temp) => writeFile(temp, text), 0o644)
    await mkdir(logs, { recursive: true, mode: 0o700 })
    await must(["daemon-reload"])
    await must(["enable", UNIT_NAME])
    // A restart starts a stopped unit too, and makes a running one run the
    // binary that this install copied. One unit holds one runner.
    await must(["restart", UNIT_NAME])
    return waitUp(linkOf(real))
  }

  async function linger(): Promise<boolean | null> {
    const out = await read([
      "loginctl",
      "show-user",
      String(uid),
      "--property=Linger",
      "--value",
    ])
    const value = out?.trim()
    return value === "yes" ? true : value === "no" ? false : null
  }

  async function status(): Promise<UnitState> {
    const { data } = await folders(false)
    const [up, lingers] = await Promise.all([linkOf(data).info(), linger()])
    return {
      installed: existsSync(unitPath),
      status: up ? "up" : "down",
      socket: join(data, SOCKET_FILE),
      linger: lingers,
    }
  }

  async function uninstall() {
    const { data } = await folders(false)
    if (existsSync(unitPath)) await must(["disable", "--now", UNIT_NAME])
    await rm(unitPath, { force: true })
    const real = existsSync(data) ? await realpath(data) : data
    await rm(join(real, "bin", BINARY_FILE), { force: true })
    await must(["daemon-reload"])
  }

  return { unitPath, install, status, uninstall }
}
