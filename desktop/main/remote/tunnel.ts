// The connection to the runner of each added machine (no-server issue 22).
// One ssh for each machine starts the runner there if none runs, and forwards
// a local socket to the socket of that runner. The bridge passes the requests
// of the window to the local socket. No Electron import, so a plain test runs
// it.
//
// One try goes: ssh runs the start script, the script prints the start line
// with the runner id and the socket path, a second ssh asks the first one for
// the forward, and `GET /v1/info` proves the runner. The script then waits on
// its stdin, so a crash of the app ends ssh too: the pipe closes.
//
// The forward goes in after the start (`-O forward`), not with `-L`, for two
// reasons. The socket path comes from the host. And `ClearAllForwardings`,
// which keeps each forward of the owner's own config out, clears `-L` too.
//
// Each try has a folder of its own, so an old local path never leads to a new
// connection.

import {
  PROTOCOL_VERSION,
  RUNNER_ID_HEADER,
  sourceInfoSchema,
  type RunnerReason,
  type SourceInfo,
} from "@jrnxf/tiller/chat/protocol"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  type RemoteFault,
  type RemoteLink,
  type RemoteMachine,
} from "../../contract"
import { type RemoteTarget } from "../bridge"
import { fault, scriptFault, sshFault } from "./faults"
import { parseScript, SCRIPT_COMMAND, tunnelScript } from "./install"
import { faultOf, refuseHost, runSsh, sshArgs } from "./ssh"

/** How long the start on the host may take, the connect included. */
const START_MS = 60_000

/** How long the runner may take to answer `GET /v1/info`. */
const INFO_MS = 10_000

/** The same after a wake or a failed request: a dead link must not wait long. */
const CHECK_MS = 5_000

/** The wait before each new try. The last one repeats. */
const WAITS_MS = [1_000, 2_000, 5_000, 10_000, 30_000]

/** A connection that lasted this long starts the waits from the first one. */
const STEADY_MS = 30_000

/** The most text of ssh that the app keeps: a banner of a host has no limit. */
const TEXT_MAX = 256 * 1024

/**
 * The faults that a new try cannot repair. A sign-in is one of them: a host
 * can ban this Mac after some failed ones, and a key agent can ask the owner
 * each time. A wake or an unlock of this Mac tries again, because it can bring
 * the key back.
 */
const FINAL: ReadonlySet<RemoteFault["kind"]> = new Set([
  "unknown-key",
  "changed-key",
  "no-sign-in",
  "missing",
  "replaced",
  "duplicate",
  "version",
])

/** The id of a runner is a part of a URL and of a header. */
const RUNNER_ID = /^[A-Za-z0-9_-]{1,64}$/

/**
 * The socket paths that the `-L` of ssh reads as one path: `:` ends a path,
 * and `%` and `$` start a token. ssh takes at most 103 bytes on a Mac.
 */
const REMOTE_SOCKET = /^\/[\p{L}\p{N}/._@+ -]+$/u
const SOCKET_BYTES = 103

/** ssh reads `%` in a path as the start of a token. */
const literal = (path: string) => path.replaceAll("%", "%%")

const tunnelOptions = (control: string) => [
  "-M",
  "-S",
  literal(control),
  // A `ControlPersist` of the owner's config would put this ssh in the
  // background, where the app cannot end it.
  "-o",
  "ControlPersist=no",
  // A peer that is gone ends ssh after 45s.
  "-o",
  "ServerAliveInterval=15",
  "-o",
  "ServerAliveCountMax=3",
  "-o",
  "StreamLocalBindMask=0177",
  "-o",
  "PermitLocalCommand=no",
  // The answers of the runner are JSON text, and the line can be slow.
  "-o",
  "Compression=yes",
]

type Machine = Pick<RemoteMachine, "id" | "host" | "version" | "runnerId">

/** `GET /v1/info` of the runner on `socket`, or the fault. */
function readInfo(
  socket: string,
  runnerId: string,
  timeoutMs: number,
): Promise<{ info: SourceInfo } | { fault: RemoteFault }> {
  return new Promise((resolve) => {
    const fail = (line: string) =>
      resolve({
        fault: fault("start", "start", "The runner does not answer.", line),
      })
    const call = request(
      {
        socketPath: socket,
        path: "/v1/info",
        headers: { [RUNNER_ID_HEADER]: runnerId },
        agent: false,
        signal: AbortSignal.timeout(timeoutMs),
      },
      (answer) => {
        let text = ""
        answer.setEncoding("utf8")
        answer.on("data", (chunk: string) => {
          text += chunk
          if (text.length > TEXT_MAX) call.destroy(new Error("Too long."))
        })
        answer.on("error", (error) => fail(error.message))
        answer.on("end", () => {
          if (answer.statusCode === 410) {
            resolve({ fault: replaced() })
            return
          }
          try {
            resolve({ info: sourceInfoSchema.parse(JSON.parse(text)) })
          } catch {
            fail(`It answered ${answer.statusCode} with no info.`)
          }
        })
      },
    )
    call.on("error", (error) => fail(error.message))
    call.end()
  })
}

const replaced = () =>
  fault(
    "replaced",
    "start",
    "Another runner serves this host now. Reconnect to use that one.",
  )

/** Why this app cannot use the runner, or null. */
function versionFault(info: SourceInfo): RemoteFault | null {
  if (info.versions.min > PROTOCOL_VERSION) {
    return fault(
      "version",
      "start",
      "The runner there is newer than this app. Update the app.",
    )
  }
  if (info.versions.max < PROTOCOL_VERSION || info.checksRunnerId !== true) {
    return fault(
      "version",
      "start",
      "The runner there is too old for this app. Remove the runner from the host, then reinstall it.",
    )
  }
  return null
}

type Connection = {
  socket: string
  runnerId: string
  name: string
  /** Settles when ssh ended. */
  ended: Promise<RemoteFault>
}

type Dial = {
  result: Promise<Connection | { fault: RemoteFault }>
  /** Ends ssh and each process that it started, at once. */
  kill(): void
}

/** One try: starts ssh and brings the connection up. */
function dial(ssh: string, machine: Machine): Dial {
  const refused = refuseHost(machine.host)
  if (refused !== null) {
    return {
      result: Promise.resolve({
        fault: fault("unreachable", "connect", refused),
      }),
      kill: () => {},
    }
  }
  // The folder has mode 0700, and its name is short: a socket path holds at
  // most 103 bytes on a Mac.
  const folder = mkdtempSync(join(tmpdir(), "tl-"))
  const control = join(folder, "c")
  const socket = join(folder, "s")
  let stdout = ""
  let stderr = ""
  // A group of its own, so a `ProxyCommand` ends with ssh. It also takes the
  // terminal away, so no program there can ask for a password.
  const child = spawn(
    ssh,
    sshArgs(machine.host, SCRIPT_COMMAND, tunnelOptions(control)),
    { detached: true, stdio: ["pipe", "pipe", "pipe"] },
  )
  let over = false
  const kill = () => {
    if (over) return
    over = true
    if (child.pid !== undefined) {
      try {
        process.kill(-child.pid, "SIGKILL")
      } catch {
        // The group is gone already.
      }
    }
    rmSync(folder, { recursive: true, force: true })
  }
  child.stdin.on("error", () => {
    // ssh ended before it read the script: its status says why.
  })
  child.stdin.write(tunnelScript(machine.version))
  child.stdout.setEncoding("utf8")
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-TEXT_MAX)
  })
  const { promise: ended, resolve: end } = Promise.withResolvers<RemoteFault>()
  child.on("error", (error) => {
    kill()
    end(fault("unreachable", "connect", "ssh did not start.", error.message))
  })
  child.on("exit", (status) => {
    const settle = () => {
      kill()
      const own = faultOf(status, stderr)
      end(
        own === null
          ? (scriptFault({ status, stdout, stderr, fault: null }, "start") ??
              fault("unreachable", "connect", "The connection ended."))
          : sshFault(own, "connect"),
      )
    }
    // The last lines can come after the exit. A process that ssh started can
    // hold the pipe open, so the wait has an end.
    const timer = setTimeout(settle, 500)
    child.once("close", () => {
      clearTimeout(timer)
      settle()
    })
  })

  const started = new Promise<void>((resolve) => {
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length > TEXT_MAX) return
      stdout += chunk
      // Only whole lines: the start line can come in two chunks.
      const whole = stdout.slice(0, stdout.lastIndexOf("\n") + 1)
      const { start, startError } = parseScript(whole)
      if (start !== null || startError !== null) resolve()
    })
  })

  const bringUp = async (): Promise<Connection | { fault: RemoteFault }> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<RemoteFault>((resolve) => {
      timer = setTimeout(
        () =>
          resolve(
            fault("unreachable", "connect", "The host did not answer in 60s."),
          ),
        START_MS,
      )
    })
    const early = await Promise.race([started, ended, late])
    clearTimeout(timer)
    if (early !== undefined) return { fault: early }
    const failed = scriptFault(
      { status: 0, stdout, stderr, fault: null },
      "start",
    )
    if (failed !== null) return { fault: failed }
    const { start } = parseScript(stdout)
    if (start === null || start.status === "down") {
      const newer = start?.reason === "newer"
      return {
        fault: fault(
          newer ? "version" : "start",
          "start",
          start?.error ?? "The runner printed no start line.",
          start?.reason,
        ),
      }
    }
    if (!RUNNER_ID.test(start.id))
      return { fault: fault("start", "start", "The runner gave no valid id.") }
    if (machine.runnerId !== null && machine.runnerId !== start.id)
      return { fault: replaced() }
    if (
      !REMOTE_SOCKET.test(start.socket) ||
      Buffer.byteLength(start.socket) > SOCKET_BYTES
    ) {
      return {
        fault: fault(
          "start",
          "start",
          "ssh cannot forward the socket path of the runner there.",
          start.socket,
        ),
      }
    }
    const forward = await runSsh({
      ssh,
      // The name of the control call reaches no host: the first ssh answers.
      host: "tunnel",
      command: [],
      extra: [
        // No config, so the forward below is the only one that it can hold.
        "-F",
        "none",
        "-o",
        "ClearAllForwardings=no",
        "-S",
        literal(control),
        "-O",
        "forward",
        "-L",
        `${literal(socket)}:${start.socket}`,
      ],
      timeoutMs: 10_000,
    })
    if (forward.status !== 0) {
      return {
        fault: fault(
          "start",
          "connect",
          "ssh did not open the forward to the runner.",
          forward.stderr.trim() || null,
        ),
      }
    }
    const answer = await readInfo(socket, start.id, INFO_MS)
    if ("fault" in answer) return answer
    const version = versionFault(answer.info)
    if (version !== null) return { fault: version }
    // An old runner ignores the header, so its own id counts too.
    if (answer.info.id !== start.id) return { fault: replaced() }
    return { socket, runnerId: start.id, name: answer.info.name, ended }
  }
  return {
    result: bringUp().then((result) => {
      if ("fault" in result) kill()
      return result
    }),
    kill,
  }
}

type Link = {
  view(): RemoteLink
  target: RemoteTarget
  /** Tries now, or checks a connection that is up. */
  wake(): void
  end(): void
}

type Hooks = {
  ssh: string
  /** The state of a machine changed. */
  changed(): void
  /**
   * The runner of a machine answered on a new connection. The card takes it,
   * or the fault says why it cannot. No request goes there before.
   */
  claim(
    id: string,
    runner: { runnerId: string; name: string },
  ): Promise<RemoteFault | null>
}

function openLink(hooks: Hooks, first: Machine): Link {
  let machine = first
  let state: RemoteLink["state"] = "connecting"
  let why: RemoteFault | null = null
  let now: Connection | null = null
  let current: Dial | null = null
  let over = false
  let checking = false
  let fails = 0
  /** Ends the wait before the next try. */
  let skip: (() => void) | null = null

  const set = (next: RemoteLink["state"], reason: RemoteFault | null) => {
    if (over) return
    state = next
    why = reason
    hooks.changed()
  }

  /** Waits before the next try. A final fault waits for a wake. */
  const pause = (final: boolean) =>
    new Promise<void>((resolve) => {
      const ms = WAITS_MS[Math.min(fails, WAITS_MS.length) - 1] ?? 0
      const timer = final ? undefined : setTimeout(resolve, ms)
      skip = () => {
        clearTimeout(timer)
        resolve()
      }
    }).finally(() => {
      skip = null
    })

  const run = async () => {
    while (!over) {
      let reason: RemoteFault
      try {
        current = dial(hooks.ssh, machine)
        const result = await current.result
        if (over) return
        if ("fault" in result) {
          reason = result.fault
        } else {
          const { runnerId, name } = result
          const refused = await hooks.claim(machine.id, { runnerId, name })
          if (over) return
          if (refused !== null) {
            current.kill()
            // The address is the one of the other card.
            if (machine.runnerId === runnerId)
              machine = { ...machine, runnerId: null }
            reason = refused
          } else {
            machine = { ...machine, runnerId }
            now = result
            const since = performance.now()
            set("up", null)
            reason = await result.ended
            now = null
            if (over) return
            if (performance.now() - since > STEADY_MS) fails = 0
            // One quiet try: a short cut must not read as a machine that is off.
            if (fails === 0) {
              fails = 1
              set("connecting", null)
              await pause(false)
              continue
            }
          }
        }
      } catch (error) {
        // Such as a temp folder that is full or gone.
        current?.kill()
        now = null
        if (over) return
        reason = fault(
          "other",
          "connect",
          "The app could not start the connection.",
          error instanceof Error ? error.message : String(error),
        )
      }
      fails += 1
      const final = FINAL.has(reason.kind)
      set(final ? "stopped" : "away", reason)
      await pause(final)
    }
  }

  /** Asks the runner once, and ends a connection that does not answer. */
  const check = async () => {
    const connection = now
    if (connection === null || checking) return
    checking = true
    const answer = await readInfo(
      connection.socket,
      connection.runnerId,
      CHECK_MS,
    )
    checking = false
    // The end of ssh starts the next try, which starts a dead runner again.
    if ("fault" in answer && now === connection) current?.kill()
  }

  void run()
  return {
    view: () => ({
      id: machine.id,
      runnerId: machine.runnerId,
      state,
      fault: why,
    }),
    target: {
      socket: () => now?.socket ?? null,
      answered: (status) => {
        // Another runner on the same connection.
        if (status === 410) void check()
      },
      reason: (): RunnerReason => {
        // The bridge asks after a request that failed.
        void check()
        return state === "connecting" || state === "up"
          ? "starting"
          : "not-running"
      },
    },
    wake() {
      fails = 0
      if (now === null) skip?.()
      else void check()
    },
    end() {
      over = true
      state = "connecting"
      why = null
      now = null
      current?.kill()
      skip?.()
    },
  }
}

export type MachineLinks = {
  /** Opens the connection to a machine, in place of the one that it has. */
  open(machine: Machine): void
  /** Ends the connection to a machine and keeps its place, until an `open`. */
  hold(id: string): void
  close(id: string): void
  /** The connection to the machine with this runner, for the bridge. */
  at(runnerId: string): RemoteTarget | null
  list(): RemoteLink[]
  /** This Mac woke up. */
  wake(): void
  /** Ends each ssh at once, for the quit. */
  end(): void
}

export function machineLinks(hooks: Hooks): MachineLinks {
  const links = new Map<string, Link>()
  let over = false
  return {
    open(machine) {
      // An add or a removal that the quit cut short ends after it.
      if (over) return
      links.get(machine.id)?.end()
      const { id, host, version, runnerId } = machine
      links.set(id, openLink(hooks, { id, host, version, runnerId }))
      hooks.changed()
    },
    hold(id) {
      links.get(id)?.end()
      hooks.changed()
    },
    close(id) {
      links.get(id)?.end()
      if (links.delete(id)) hooks.changed()
    },
    at(runnerId) {
      // One card has each id (`claim`), also for a host that has two names.
      for (const link of links.values())
        if (link.view().runnerId === runnerId) return link.target
      return null
    },
    list: () => [...links.values()].map((link) => link.view()),
    wake() {
      for (const link of links.values()) link.wake()
    },
    end() {
      over = true
      for (const link of links.values()) link.end()
      links.clear()
    },
  }
}
