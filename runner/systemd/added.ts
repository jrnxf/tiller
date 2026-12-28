// The service of a machine that the app added over SSH (no server spec 5.8).
// The app starts the runner there as a plain process, and a reboot ends it.
// With an automation, the runner needs to start at boot, so it makes itself a
// systemd user service (`runner/service/added.ts` says when).
//
// Its unit has the name of the unit of `tiller-runner service install`, so
// one machine never holds two. A mark tells them apart: only a unit with the
// mark is ours to change, to start or to remove. A unit of the owner stays.
//
// The unit runs the binary where the app put it, in the versions folder, with
// no copy. So `stop` finds the runner of the service by its run file, as it
// finds a plain one, and an update of the app only names another version.
//
// A user service starts at boot only with linger. Without it, the service is
// worse than a plain process: the user manager ends it at the last logout. So
// no linger means no service.
import { execFile } from "node:child_process"
import { existsSync, lstatSync, realpathSync } from "node:fs"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { EXIT_TIMEOUT_S } from "../launchd/plist"
import { systemTool } from "../system/tools"
import { makeUnit, pinned, replace, unitFolder, UNIT_NAME } from "./unit"

/** Set by the unit for the runner that it starts, and the mark of the unit. */
export const ADDED_ENV = "TILLER_RUNNER_ADDED"

const MARK = `${ADDED_ENV}=1`

/** Runs a program of the system, and gives its exit status and its stdout. */
export type Run = (
  argv: readonly string[],
  timeoutMs: number,
) => Promise<{ status: number; out: string }>

type Env = Readonly<Record<string, string | undefined>>

export type AddedUnitOptions = {
  /** The data folder of the runner. */
  folder: string
  /** The log folder of the runner. */
  logs: string
  /** The compiled runner binary that the unit runs. */
  binary: string
  home?: string
  env?: Env
  uid?: number
  run?: Run
  sleep?: (ms: number) => Promise<void>
}

export type AddedUnit = {
  /**
   * Whose unit has the name. `owner`: a unit with no mark, one of another data
   * folder, a link, or a unit in another folder of systemd.
   */
  whose(): Promise<"none" | "ours" | "owner">
  /**
   * Whether the unit starts the runner of this data folder at boot: it pins
   * the folder, it is enabled, and linger is on.
   */
  startsAtBoot(): Promise<boolean>
  /**
   * The environment that the user manager gives each service, or null when
   * this machine starts no service at boot. Turns on linger first: without
   * it, the user manager can be gone. A value with a special character has the
   * quotes of `systemctl`, so only the names are exact.
   */
  managerEnv(): Promise<Record<string, string> | null>
  /**
   * Turns on linger, writes our unit and enables it, and starts nothing.
   * False when this machine cannot do it. Then no unit of ours is left.
   */
  install(): Promise<boolean>
  /**
   * Turns on linger again when our unit is there and linger is off. When
   * linger stays off, it stops and removes our unit: the user manager would
   * end the runner at the logout of the SSH session that started it. Gives
   * whether our unit is there after that.
   */
  settle(): Promise<boolean>
  /**
   * Makes our unit run this binary, then starts it. A unit that runs stays as
   * it is. False when there is no unit of ours, linger is off, or systemd does
   * not start it.
   */
  start(): Promise<boolean>
  /**
   * What systemd does with our unit after a start. `ended`: the runner exited
   * with status 0. `failed`: it failed, and systemd starts it again or gives up.
   */
  state(): Promise<"runs" | "ended" | "failed">
  /** Hands the start to systemd and does not wait for it. */
  queueStart(): Promise<boolean>
  /** Stops and removes our unit, and only ours. Throws when systemd fails. */
  remove(): Promise<void>
}

/** A call that only asks or writes. A user manager that hangs must not hold up a start. */
const CALL_MS = 5_000

/** A stop waits for the clean stop of the runner, then systemd kills it. */
const STOP_MS = (EXIT_TIMEOUT_S + 5) * 1_000

/** A user manager that linger just started needs a moment. */
const MANAGER_TRIES = 10
const MANAGER_WAIT_MS = 300

/** `systemctl --user` needs this folder. An SSH login with no PAM session lacks it. */
function withRuntimeFolder(env: Env, uid: number): Env {
  const folder = `/run/user/${uid}`
  if (env.XDG_RUNTIME_DIR !== undefined && env.XDG_RUNTIME_DIR !== "")
    return env
  return existsSync(folder) ? { ...env, XDG_RUNTIME_DIR: folder } : env
}

function real(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/** Something has the path, also a link to nothing. */
function taken(path: string): "no" | "link" | "yes" {
  try {
    return lstatSync(path).isSymbolicLink() ? "link" : "yes"
  } catch {
    return "no"
  }
}

function isMarked(unit: string): boolean {
  return unit.split("\n").includes(`Environment="${MARK}"`)
}

export function makeAddedUnit(options: AddedUnitOptions): AddedUnit {
  const env = options.env ?? process.env
  const uid = options.uid ?? process.getuid?.() ?? 0
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms))
  const unitPath = join(unitFolder(options.home ?? homedir(), env), UNIT_NAME)
  const run: Run =
    options.run ??
    (([name = "", ...args], timeout) =>
      new Promise((done) => {
        execFile(
          systemTool(name),
          args,
          { timeout, env: { ...withRuntimeFolder(env, uid) } },
          (error, stdout) => {
            const code = error === null ? 0 : error.code
            done({ status: typeof code === "number" ? code : 1, out: stdout })
          },
        )
      }))

  const systemctl = (args: readonly string[], timeout = CALL_MS) =>
    run(["systemctl", "--user", ...args], timeout)

  async function ok(args: readonly string[], timeout?: number) {
    return (await systemctl(args, timeout)).status === 0
  }

  async function text(path = unitPath): Promise<string | null> {
    try {
      return await readFile(path, "utf8")
    } catch {
      return null
    }
  }

  /** The unit file that systemd uses, or null when it knows none. */
  async function fragment(): Promise<string | null> {
    const { out } = await systemctl([
      "show",
      "--property=FragmentPath",
      "--value",
      UNIT_NAME,
    ])
    return out.trim() === "" ? null : out.trim()
  }

  function pinsFolder(unit: string | null): boolean {
    const { data } = pinned(unit)
    return data !== undefined && real(data) === real(options.folder)
  }

  async function whose() {
    const at = taken(unitPath)
    // tiller writes no link, so a link is of the owner, also a broken one.
    if (at === "link") return "owner"
    const unit = await text()
    if (at === "yes" && !(unit !== null && isMarked(unit) && pinsFolder(unit)))
      return "owner"
    // Such as a unit in /etc/systemd/user, which ours would hide.
    const used = await fragment()
    if (used !== null && real(used) !== real(unitPath)) return "owner"
    return at === "yes" ? "ours" : "none"
  }

  async function lingers(): Promise<boolean> {
    const { out } = await run(
      ["loginctl", "show-user", String(uid), "--property=Linger", "--value"],
      CALL_MS,
    )
    return out.trim() === "yes"
  }

  async function turnOnLinger(): Promise<boolean> {
    if (await lingers()) return true
    // polkit lets a user do this for itself on most systems. With no polkit,
    // or with a rule that asks for a password, it fails at once.
    await run(
      ["loginctl", "--no-ask-password", "enable-linger", String(uid)],
      CALL_MS,
    )
    return lingers()
  }

  async function managerAnswers(): Promise<boolean> {
    for (let tries = 1; ; tries++) {
      if (await ok(["show-environment"])) return true
      if (tries === MANAGER_TRIES) return false
      await sleep(MANAGER_WAIT_MS)
    }
  }

  async function write() {
    const old = await text()
    const unit = makeUnit(
      real(options.binary),
      real(options.folder),
      pinned(old).logs ?? options.logs,
      MARK,
    )
    if (old === unit) return
    await mkdir(dirname(unitPath), { recursive: true })
    await replace(unitPath, (temp) => writeFile(temp, unit), 0o644)
  }

  /** Takes our unit away, also when no user manager answers. */
  async function drop() {
    await systemctl(["disable", "--now", UNIT_NAME], STOP_MS)
    const wants = join(dirname(unitPath), "default.target.wants", UNIT_NAME)
    if (taken(wants) === "link") await rm(wants, { force: true })
    await rm(unitPath, { force: true })
    await systemctl(["daemon-reload"])
  }

  async function settle() {
    if ((await whose()) !== "ours") return false
    if (await turnOnLinger()) return true
    await drop()
    return false
  }

  async function install(): Promise<boolean> {
    if ((await whose()) === "owner") return false
    if (!(await turnOnLinger()) || !(await managerAnswers())) {
      if ((await whose()) === "ours") await drop()
      return false
    }
    // Only a user manager that answers knows a unit of another folder.
    if ((await whose()) === "owner") return false
    // A path that a unit cannot hold throws here, before a write.
    await write()
    if (await ok(["daemon-reload"])) {
      // The user manager may read another config folder than this process,
      // and then the name can be a unit of someone else.
      const used = await fragment()
      if (
        used !== null &&
        real(used) === real(unitPath) &&
        (await ok(["enable", UNIT_NAME]))
      )
        return true
    }
    await drop()
    return false
  }

  return {
    whose,
    install,
    settle,
    async startsAtBoot() {
      return (
        pinsFolder(await text((await fragment()) ?? unitPath)) &&
        (await ok(["is-enabled", UNIT_NAME])) &&
        (await lingers())
      )
    },
    async managerEnv() {
      if (!(await turnOnLinger()) || !(await managerAnswers())) return null
      const { out } = await systemctl(["show-environment"])
      const found: Record<string, string> = {}
      for (const line of out.split("\n")) {
        const at = line.indexOf("=")
        if (at > 0) found[line.slice(0, at)] = line.slice(at + 1)
      }
      return found
    },
    async state() {
      const { out } = await systemctl([
        "show",
        "--property=ActiveState,SubState",
        UNIT_NAME,
      ])
      if (/^ActiveState=inactive$/m.test(out)) return "ended"
      return /^(?:ActiveState=failed|SubState=auto-restart.*)$/m.test(out)
        ? "failed"
        : "runs"
    },
    async start() {
      if (!(await settle())) return false
      await write()
      return (await ok(["daemon-reload"])) && (await ok(["start", UNIT_NAME]))
    },
    queueStart: () => ok(["start", "--no-block", UNIT_NAME]),
    async remove() {
      const unit = taken(unitPath) === "yes" ? await text() : null
      if (unit === null || !isMarked(unit)) return
      const { status } = await systemctl(
        ["disable", "--now", UNIT_NAME],
        STOP_MS,
      )
      if (status !== 0) {
        throw new Error(
          `systemctl --user disable --now ${UNIT_NAME} failed with status ${status}, so the service of the runner stays.`,
        )
      }
      await rm(unitPath, { force: true })
      // The service is gone for good. A failed reload only leaves its name.
      await systemctl(["daemon-reload"])
    },
  }
}
