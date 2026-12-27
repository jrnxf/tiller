// The line client of the runner (hub copy spec 5.2 to 5.4, issue 04). The
// runner opens one WebSocket to its hub, `GET /v1/runner/line` with its
// bearer, and keeps the copy of the hub in step with its logs by the rules
// of `chat/protocol/copy.ts`.
//
// - After each connect it sends `hello`, then `index` of each thread. It
//   sends a batch only after a `want` or an `ack`, so it never pushes from a
//   `seq` that the copy may not hold.
// - The copy never blocks a turn (rule 3): the store wrote each entry
//   before the line reads it, and each send goes to the socket buffer.
// - The liveness and the backoff are in `liveness.ts`. The checks of the
//   hub id and of a 401 are in `check.ts` (sign-in issue 13).
//
// The bearer goes only in the `Authorization` header: never in the URL, a
// log line or a frame.
import {
  automationDraftRequestSchema,
  type Command,
  commandsOnChange,
  type CommandsOnChange,
  HUB_FEATURES,
  hubFrameSchema,
  type IndexThread,
  LINE_CLOSE,
  type LineDraftAsk,
  type LineHomeAsk,
  type LineNewAsk,
  type LineEntries,
  type LineMachine,
  type Log,
  type NewThreadAnswer,
  MAX_BATCH_ENTRIES,
  nextBatch,
  noDraft,
  type PlanLimits,
  PROTOCOL_VERSION,
  type ProviderInfo,
  RUNNER_FEATURES,
  readFrame,
  readGitHubTriggerList,
  type HubFrame,
  type RunnerFrame,
  type RunnerHub,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { statfs } from "node:fs/promises"
import { cpus, freemem, totalmem } from "node:os"
import { join } from "node:path"

import { threadHomeAnswer } from "../drivers/claude/thread-home"
import { fitState } from "../queue/size"
import {
  checkClose,
  checkInfo,
  checkUpgrade,
  checkWelcome,
  type InfoNext,
  type WelcomeNext,
} from "./check"
import {
  createFileSender,
  FILE_RETRY,
  fetchCommandFiles,
  HubFilesUnavailable,
  type HubTarget,
} from "./files"
import { createIconSender, type ReadIcon } from "./icons"
import {
  BACKOFF_RESET_MS,
  type LineWatch,
  MACHINE_EVERY_MS,
  makeBackoff,
  systemTimers,
  type Timers,
  watchLine,
  watchWake,
} from "./liveness"
import { newThreadAnswer } from "./new-thread"
import {
  HUB_FILE,
  openHubPairing,
  type HubPairing,
  type PairedFile,
} from "./pairing"

import type { Runner } from "../core/core"
import type { TriggerList } from "../events/triggers"

/** The path of the line on the hub (`LINE_PATH` of `platform/hub/line.ts`). */
const LINE_PATH = "/v1/runner/line"

/** The most items in one `index` frame, so a large runner fits the 4 MB limit. */
const INDEX_CHUNK = 200

/**
 * The longest wait of a change of state that the core watch does not name
 * before the line sends it, while a thread changes. Before, the line read
 * the state of each thread at each change: about 3ms of CPU for each entry
 * with 300 threads.
 */
const SWEEP_MS = 1000

/**
 * The most frames that the hub may not have read yet. The hub closes a line
 * with 1013 when more than 32 frames wait to be read
 * (`LINE_MAX_WAITING_FRAMES` of `platform/hub/line.ts`), so a runner with
 * many threads that sent a `state` and a batch for each at once never got
 * its copy through. The rest of the 32 is room for the `ping` frames that
 * count the reads.
 */
const LINE_WINDOW = 24

/**
 * The line sends a `ping` after this many frames. The hub reads the frames
 * of a line in order and answers each `ping` with a `pong`, so a `pong`
 * tells the runner that the hub read each frame before its `ping`. Each hub
 * version answers `ping`, so the window needs no new frame.
 */
const LINE_MARK_EVERY = 8

/** How long the request that reads the status of a refused upgrade may take. */
const PROBE_TIMEOUT_MS = 10_000

/**
 * Why the line stopped its tries, as `GET /v1/hub` reports it next to the
 * codes of `check.ts`. Only a new pairing clears it, or a restart of the
 * runner.
 * - `runner_mismatch`: the hub closed with 4403.
 * - `version_runner`: the hub closed with 4426. "Update the runner."
 * - `version_hub`: `welcome` named a version that the runner does not speak,
 *   or no hub id. "Update the hub."
 * - `hub_mismatch`: `GET /v1/info`, `welcome` or the server of a 401
 *   named another hub id. The line stops here whatever `pairing.ts` could
 *   record, so a refusal that the pairing lost still holds until a new
 *   pairing.
 */
export type LineHalt =
  | "runner_mismatch"
  | "version_runner"
  | "version_hub"
  | "hub_mismatch"

/** What the line needs of the runner core. */
export type LineCore = Pick<
  Runner,
  | "id"
  | "command"
  | "refuseFirst"
  | "state"
  | "follow"
  | "threads"
  | "thread"
  | "markSeen"
  | "watch"
  | "logAfter"
> &
  // The store of the files that a command of the hub names. With none, the
  // line gets no files. `drafts`: with none, no sentence of a phone is read.
  // `repositories`: with none, a hub reads no facts of a new thread.
  Partial<Pick<Runner, "attachments" | "drafts" | "repositories">>

/** One WebSocket of the line. */
export type LineSocket = {
  send(text: string): void
  close(code: number, reason: string): void
  /** Drops the socket at once, with no close handshake. */
  terminate(): void
}

export type LineSocketEvents = {
  open(): void
  message(text: string): void
  /** `opened` is false when the upgrade failed. */
  close(code: number, opened: boolean): void
}

/** Opens a WebSocket with the bearer in its `Authorization` header. */
export type Connect = (
  url: string,
  authorization: string,
  on: LineSocketEvents,
) => LineSocket

/**
 * The HTTP status of the line path for this bearer, or null when the hub
 * gave none. A WebSocket of Bun does not give the status of a refused
 * upgrade, so the runner asks again with no `Upgrade` header: the guard of
 * the hub answers 401 or 403 before the path answers 400.
 */
export type Probe = (
  url: string,
  authorization: string,
) => Promise<number | null>

export type HubLineOptions = {
  core: LineCore
  pairing: HubPairing
  /** The computer name of the Mac, for `hello`. */
  name: string
  /** The data folder, for the free disk of the `machine` frame. */
  folder: string
  /**
   * Holds what the hub wants read on GitHub, for the loop of the reads. With
   * none, no loop runs, and `hello` does not name `triggers.github`.
   */
  triggers?: TriggerList
  /**
   * The providers of `GET /v1/providers`, for the new thread page of a phone.
   * With none, `hello` does not name `thread.new`.
   */
  providers?: () => Promise<ProviderInfo[]>
  /** The plan limits of `GET /v1/limits`, for the `machine` frame. */
  limits?: () => Promise<PlanLimits[]>
  connect?: Connect
  probe?: Probe
  timers?: Timers
  /** Reads the icon of the repository of a folder. A test gives a fake one. */
  readIcon?: ReadIcon
  log?: (message: string) => void
}

/**
 * The hub pairing of the `/v1/hub` paths, with the line. `GET` reports
 * whether the line is open, `PUT` opens the line of the new pairing, and
 * `DELETE` closes the line before it leaves the hub.
 */
export type HubLine = HubPairing & {
  /** Starts the line, and the timer that finds a wake once it has a hub. */
  start(): void
  /**
   * Where a request to the hub goes while the line is open, or null. The
   * `welcome` proved that the hub is the one of the pairing, so the
   * credential may go there.
   */
  target(): HubTarget | null
  /** Closes the line and stops each timer. */
  stop(): Promise<void>
}

function textOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The WebSocket URL of the line of a hub origin. */
export function lineUrl(origin: string): string {
  const url = new URL(LINE_PATH, origin)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  return url.toString()
}

export const bunConnect: Connect = (url, authorization, on) => {
  const socket = new WebSocket(url, {
    headers: { Authorization: authorization },
  })
  let opened = false
  socket.addEventListener("open", () => {
    opened = true
    on.open()
  })
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") on.message(event.data)
  })
  socket.addEventListener("close", (event) => on.close(event.code, opened))
  return {
    send: (text) => socket.send(text),
    close: (code, reason) => socket.close(code, reason),
    terminate: () => socket.terminate(),
  }
}

export const fetchProbe: Probe = async (url, authorization) => {
  try {
    // No redirect: a 401 of another server must not refuse the pairing.
    // `pairing.ts` uses "error", but the probe needs the status, so it uses
    // "manual". A 3xx goes to `checkUpgrade`, which tries again.
    const response = await fetch(new URL(LINE_PATH, url), {
      headers: { Authorization: authorization },
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    await response.body?.cancel()
    return response.status
  } catch {
    return null
  }
}

/** The CPU times of all cores, for the busy share between two samples. */
function cpuSample(): { busy: number; total: number } {
  let busy = 0
  let total = 0
  for (const cpu of cpus()) {
    const { user, nice, sys, idle, irq } = cpu.times
    busy += user + nice + sys + irq
    total += user + nice + sys + irq + idle
  }
  return { busy, total }
}

/** The copy of one thread on the hub, as this line knows it. */
type Copy = {
  /** The log id that the last `index` item named. */
  log: string
  /** The last `seq` of the copy, from the last `want` or `ack`. Null before one. */
  hub: number | null
  /** The `want` and `ack` frames that the hub still owes. */
  waiting: number
  /** The summary of the last `index` item, as JSON. */
  summary: string
  /** The state of the last `state` frame, as JSON. */
  state: string
  /**
   * Counts the `state` frames of this line, and each drop of the state on
   * the hub, so that only the read of the last one counts as held.
   */
  stateTries: number
  /** The slash command list that the hub holds from this line. */
  commands: CommandsOnChange
  /** The seen mark that both sides hold. */
  seen: number
  /** The batch in flight: its files go to the hub after its `ack`. */
  sent: Pick<LineEntries, "log" | "entries"> | null
}

/** One connect: a socket and what it knows of the copy. */
type Connection = {
  socket: LineSocket | null
  /** The pairing count when the line opened (`pairings` of `openHubLine`). */
  pairing: number
  paired: PairedFile
  authorization: string
  welcomed: boolean
  /** The hub takes a `state` with no list for "no change" (`HUB_FEATURES`). */
  commandsOnChange: boolean
  /** When the line got its `welcome`, or null before it. */
  welcomedAt: number | null
  /** The timer that logs the end of a run of short lines, or null. */
  steady: unknown
  watch: LineWatch | null
  machine: unknown
  copies: Map<string, Copy>
  /** The `watch` frames of the hub: the stream of each watched thread. */
  follows: Map<string, { close(): void }>
  /** Frames are read one at a time, in order. */
  frames: Promise<void>
  /**
   * Aborted when the connection is let go (`drop`): its close, or a newer
   * line. A fetch of the files of a command stops on it at once.
   */
  closing: AbortController
  /** The sentences that the runner reads for the hub now, by their id. */
  drafts: Map<string, AbortController>
  stopCore: (() => void) | null
  /** The threads that the core named since the last `flush`. */
  changed: Set<string>
  /** The timer of the next full `flush`, or null. */
  sweep: unknown
  flushing: boolean
  logged: Set<string>
  /** The frames that wait for room in the window, in order. */
  outbox: Outgoing[]
  /**
   * The frames that go before the outbox, in order: the live frames of a
   * watched thread, receipts and pings. They need no answer of a copy, so
   * they wait behind no batch of a large sync.
   */
  urgent: Outgoing[]
  /** The count of frames that went on the socket. */
  sent: number
  /** The count of the first frames that the hub read for sure. */
  read: number
  /** The `sent` count at each `ping` that waits for its `pong`, in order. */
  marks: number[]
  /** The `sent` count at the last `ping`. */
  marked: number
  /** What to do once the hub read a frame, by its `sent` count, in order. */
  unread: { at: number; done: () => void }[]
}

/** A frame that waits for room in the window of the line. */
type Outgoing = { text: string; ping: boolean; done?: () => void }

const PING = JSON.stringify({ type: "ping" })

/** The frames that go before the frames of the copy (`urgent`). */
const URGENT: ReadonlySet<RunnerFrame["type"]> = new Set([
  "delta",
  "snapshot",
  "receipt",
  "draft.answer",
  "home.answer",
  "new.answer",
  "ping",
  "pong",
])

export function openHubLine(options: HubLineOptions): HubLine {
  const { core, pairing, name, folder, triggers, providers } = options
  const { repositories } = core
  const connect = options.connect ?? bunConnect
  const probe = options.probe ?? fetchProbe
  const timers = options.timers ?? systemTimers
  const log = options.log ?? console.log

  let backoff = makeBackoff()
  /**
   * A 403 on the upgrade logs once for each run of them: a hub that keeps
   * answering 403 would log at each try. A `welcome` or a new pairing ends
   * the run.
   */
  let forbiddenLogged = false
  /**
   * The lines in a row that the hub closed within `BACKOFF_RESET_MS` of
   * their `welcome`. A hub that welcomes each line and closes it at once
   * would log "open" at each try. The first short line logs once. The next
   * line that stays open logs the count. A new pairing ends the run.
   */
  let shortLines = 0
  let running = false
  let halt: LineHalt | null = null
  /** A newer line of the same runner took over (4409): no tries from here. */
  let replaced = false
  let current: Connection | null = null
  /**
   * Counts each new pairing, each leave and each stop, so a line or a try
   * of before knows it is stale.
   */
  let pairings = 0
  let wait: unknown = null
  /**
   * The pairing count of the try of `open()` that runs (it awaits the read
   * of `hub.json` or `GET /v1/info`), or null.
   */
  let opening: number | null = null
  /** `open()` was called while a try ran. */
  let reopen = false
  let stopWake: (() => void) | null = null
  let cpu = cpuSample()
  /**
   * The state of each thread, as JSON, that the hub read on a line of this
   * pairing. A new line sends a `state` only when it differs, so a
   * reconnect of a runner with many threads sends no `state` for each one.
   * An answer `want` from 0 means that the hub holds no copy, and so no
   * state: the thread then gets its `state` again.
   */
  let hubStates = new Map<string, string>()
  /**
   * The commands of each thread run one at a time, in order. Each thread
   * has its own chain, so a slow command holds back no other thread (a
   * `turn.cancel` too). The chains outlive a line: a command that the hub
   * sends again on a new line runs after the first run, not beside it.
   */
  const commands = new Map<string, Promise<void>>()
  /**
   * Sends the files that the acked entries name to the hub (hub copy spec
   * 5.10). None without an attachment store. Its `stop` is for good, as the
   * runner stops the line only when it exits.
   */
  const files =
    core.attachments === undefined
      ? null
      : createFileSender({ store: core.attachments, hub: openHub, log })

  /** The icons of the repositories of the threads (protocol 5.29). */
  const icons = createIconSender({
    threads: () => core.threads(),
    now: () => timers.now(),
    ...(options.readIcon === undefined ? {} : { read: options.readIcon }),
  })

  /**
   * Where a request goes: the hub of the line that got `welcome`.
   * With no such line, null, and the sender waits for the next `welcome`.
   */
  function openHub(): HubTarget | null {
    if (current === null || !current.welcomed) return null
    return { url: current.paired.url, credential: current.paired.credential }
  }

  function logOnce(line: Connection, key: string, message: string): void {
    if (line.logged.has(key)) return
    line.logged.add(key)
    log(message)
  }

  /**
   * Sends a frame in its turn: the frames go in order, and at most
   * `LINE_WINDOW` of them wait to be read on the hub. `done` runs once a
   * `pong` shows that the hub read the frame.
   */
  function send(line: Connection, frame: RunnerFrame, done?: () => void): void {
    if (current !== line || line.socket === null) return
    const queue = URGENT.has(frame.type) ? line.urgent : line.outbox
    queue.push({
      text: JSON.stringify(frame),
      ping: frame.type === "ping",
      ...(done === undefined ? {} : { done }),
    })
    sendOut(line)
  }

  /** Sends what waits while the window has room, the urgent frames first. */
  function sendOut(line: Connection): void {
    while (line.sent - line.read < LINE_WINDOW) {
      if (current !== line) return
      const next = line.urgent.shift() ?? line.outbox.shift()
      if (next === undefined) return
      write(line, next)
      if (!next.ping && line.sent - line.marked >= LINE_MARK_EVERY) {
        write(line, { text: PING, ping: true })
      }
    }
    // A full window waits for a `pong` that counts its last frame.
    const waiting = line.urgent.length + line.outbox.length
    if (waiting > 0 && line.marked < line.sent) {
      write(line, { text: PING, ping: true })
    }
  }

  function write(line: Connection, frame: Outgoing): void {
    if (current !== line || line.socket === null) return
    try {
      line.socket.send(frame.text)
    } catch (error) {
      logOnce(line, "send", `The line could not send a frame: ${textOf(error)}`)
      return
    }
    line.sent += 1
    if (frame.ping) {
      line.marks.push(line.sent)
      line.marked = line.sent
    }
    if (frame.done !== undefined) {
      line.unread.push({ at: line.sent, done: frame.done })
    }
  }

  /** A `pong`: the hub read each frame up to its `ping`. */
  function pong(line: Connection): void {
    const at = line.marks.shift()
    if (at === undefined) return
    line.read = Math.max(line.read, at)
    for (
      let first = line.unread[0];
      first !== undefined && first.at <= line.read;
      first = line.unread[0]
    ) {
      line.unread.shift()
      first.done()
    }
    sendOut(line)
  }

  /** Lets go of a connection: its timers, its streams and its core watch. */
  function drop(line: Connection): void {
    if (current === line) {
      current = null
      icons.close()
    }
    line.closing.abort()
    line.watch?.stop()
    if (line.steady !== null) timers.clearTimeout(line.steady)
    line.steady = null
    if (line.machine !== null) timers.clearInterval(line.machine)
    if (line.sweep !== null) timers.clearTimeout(line.sweep)
    line.sweep = null
    line.stopCore?.()
    for (const follow of line.follows.values()) follow.close()
    line.follows.clear()
  }

  function clearWait(): void {
    if (wait !== null) timers.clearTimeout(wait)
    wait = null
  }

  function schedule(): void {
    if (!running || halt !== null || replaced) return
    clearWait()
    wait = timers.setTimeout(() => {
      wait = null
      void open()
    }, backoff.next(timers.random()))
  }

  function stopTries(why: LineHalt, message?: string): void {
    halt = why
    clearWait()
    endWake()
    if (message !== undefined) log(message)
  }

  /** No tries until a new pairing: no wake timer either. `open()` starts it again. */
  function endWake(): void {
    stopWake?.()
    stopWake = null
    // No hub takes an event now. The stop of the runner comes here too, so
    // this is not an empty list: that one clears the memory of the reads.
    triggers?.set(null)
  }

  /**
   * One try for each pairing at a time. No socket is open while a try reads
   * `hub.json` and asks the URL for its id, so a wake in that wait would
   * start a second try: a second request, and a second step of the backoff.
   * A pairing, a leave or a stop makes the try stale, and the next call does
   * not wait for it. A call in a try runs again after it only when the try
   * left nothing in motion: no line and no wait for the next try.
   */
  async function open(): Promise<void> {
    if (opening === pairings) {
      reopen = true
      return
    }
    const mine = pairings
    opening = mine
    try {
      await tryOpen()
    } finally {
      if (opening === mine) opening = null
    }
    if (opening !== null || !reopen) return
    reopen = false
    if (current === null && wait === null) await open()
  }

  async function tryOpen(): Promise<void> {
    if (!running || halt !== null || replaced || current !== null) return
    // The count before the read: a pairing or a leave in the read makes the
    // file of this read stale, and the `open()` of that change connects.
    const count = pairings
    let paired: PairedFile | null
    try {
      paired = await pairing.line()
    } catch (error) {
      // A stale read: the try of the newer pairing owns the backoff.
      if (count !== pairings) return
      log(`The runner could not read its hub: ${textOf(error)}`)
      schedule()
      return
    }
    // No hub, or a refused one: no line, and no wake timer, until a new
    // pairing. A stale read leaves the wake timer of the newer try alone.
    if (paired === null) {
      if (count !== pairings) return
      endWake()
      return
    }
    if (
      !running ||
      halt !== null ||
      replaced ||
      current !== null ||
      count !== pairings
    ) {
      return
    }
    stopWake ??= watchWake(timers, wake)
    // The hub id before the credential: `GET /v1/info` carries none. The
    // `welcome` check still runs after the upgrade.
    const outdated = () =>
      !running ||
      halt !== null ||
      replaced ||
      current !== null ||
      count !== pairings
    let id: string | null
    try {
      id = await pairing.hubIdAt(paired.url)
    } catch {
      id = null
    }
    if (outdated()) return
    let info: InfoNext
    try {
      info = await checkInfo(pairing, paired, id, log)
    } catch (error) {
      // As in `closed`: a check that throws stops the line.
      if (outdated()) return
      endWake()
      log(`The runner stopped the line: ${textOf(error)}`)
      return
    }
    if (outdated()) return
    if (info === "stop") {
      stopTries("hub_mismatch")
      return
    }
    if (info === "retry") {
      schedule()
      return
    }
    const line: Connection = {
      socket: null,
      pairing: count,
      paired,
      authorization: `Bearer ${paired.credential}`,
      welcomed: false,
      commandsOnChange: false,
      welcomedAt: null,
      steady: null,
      watch: null,
      machine: null,
      copies: new Map(),
      follows: new Map(),
      frames: Promise.resolve(),
      closing: new AbortController(),
      drafts: new Map(),
      stopCore: null,
      changed: new Set(),
      sweep: null,
      flushing: false,
      logged: new Set(),
      outbox: [],
      urgent: [],
      sent: 0,
      read: 0,
      marks: [],
      marked: 0,
      unread: [],
    }
    current = line
    // The silence limit counts from the connect, and a frame counts only
    // after a good `welcome`. So a server that never answers the upgrade, or
    // that sends only `ping` or `pong` and never a `welcome`, is dropped
    // too. Another frame before `welcome` closes the line with 4400. The
    // ping waits for `welcome`: the hub closes a line that sends another
    // frame before it.
    line.watch = watchLine(timers, {
      ping: () => {
        if (line.welcomed) send(line, { type: "ping" })
      },
      silent: () => {
        if (current !== line) return
        log(
          line.welcomed
            ? `The line to ${paired.url} gave no frame for a while. It connects again.`
            : `The line to ${paired.url} sent no welcome in time. It connects again.`,
        )
        terminate(line)
        backoff.closed(timers.now(), 1006)
        schedule()
      },
    })
    try {
      line.socket = connect(lineUrl(paired.url), line.authorization, {
        open: () => {
          if (current !== line) return
          send(line, {
            type: "hello",
            version: PROTOCOL_VERSION,
            versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
            runner: core.id,
            name,
            features: Object.values(RUNNER_FEATURES).filter(
              (one) =>
                (one !== RUNNER_FEATURES.triggersGithub ||
                  triggers !== undefined) &&
                (one !== RUNNER_FEATURES.threadNew ||
                  (providers !== undefined && repositories !== undefined)),
            ),
          })
        },
        message: (text) => {
          if (current !== line) return
          // A frame before `welcome` does not count: `welcome` resets it.
          // The frames run in one chain, so no frame overtakes a `welcome`
          // that the runner still checks.
          if (line.welcomed) line.watch?.heard()
          line.frames = line.frames
            .then(() => (current === line ? frame(line, text) : undefined))
            .catch((error: unknown) => {
              log(`The line failed on a frame of the hub: ${textOf(error)}`)
            })
        },
        close: (code, opened) => {
          if (current !== line) return
          drop(line)
          void closed(line, code, opened)
        },
      })
    } catch (error) {
      drop(line)
      log(
        `The runner could not open the line to ${paired.url}: ${textOf(error)}`,
      )
      schedule()
    }
  }

  function terminate(line: Connection): void {
    drop(line)
    try {
      line.socket?.terminate()
    } catch {
      // A socket that never opened has nothing to drop.
    }
  }

  function close(line: Connection, code: number, reason: string): void {
    drop(line)
    try {
      line.socket?.close(code, reason)
    } catch {
      line.socket?.terminate()
    }
  }

  async function closed(
    line: Connection,
    code: number,
    opened: boolean,
  ): Promise<void> {
    const at = timers.now()
    backoff.closed(at, code)
    // A probe or a check takes time. A pairing of now, or a newer line, may
    // come in it: the answer of this line must then stop nothing.
    const stale = () => line.pairing !== pairings || current !== null
    try {
      if (!opened) {
        const status = await probe(line.paired.url, line.authorization)
        if (stale()) return
        if (status !== null) {
          const next = await checkUpgrade(pairing, line.paired, status, log)
          if (stale()) return
          if (next === "mismatch") {
            stopTries("hub_mismatch")
            return
          }
          if (next === "stop") {
            endWake()
            return
          }
          if (status === 403 && !forbiddenLogged) {
            // The peer rule and the Host check of the guard both answer 403
            // `forbidden`, so the log names no cause.
            forbiddenLogged = true
            log(
              `The hub at ${line.paired.url} refused the line (403). The runner is still paired, and tries again with the backoff.`,
            )
          }
        }
        schedule()
        return
      }
      const next = await checkClose(pairing, line.paired, code, log)
      if (stale()) return
      if (next === "stop") {
        endWake()
        return
      }
    } catch (error) {
      if (stale()) return
      // A check that throws stops the line (`check.ts`).
      endWake()
      log(`The runner stopped the line: ${textOf(error)}`)
      return
    }
    switch (code) {
      case LINE_CLOSE.runnerMismatch.code:
        stopTries(
          "runner_mismatch",
          "The hub says that the credential belongs to another runner. Pair this runner again.",
        )
        return
      case LINE_CLOSE.versionRunner.code:
        stopTries(
          "version_runner",
          "The hub does not speak the protocol of this runner. Update the runner.",
        )
        return
      case LINE_CLOSE.replaced.code:
        replaced = true
        clearWait()
        endWake()
        log("A newer line of this runner opened on the hub. This line stops.")
        return
      default:
        noteShort(line, at)
        schedule()
    }
  }

  /**
   * A line that the hub closed within `BACKOFF_RESET_MS` of its `welcome`
   * joins the run of short lines. Only the first one of a run logs. A line
   * that lived that long ends the run and logs its count: at its steady
   * timer, or at its close when the timer has not fired yet (a late timer
   * or a jump of the clock).
   */
  function noteShort(line: Connection, at: number): void {
    if (line.welcomedAt === null) return
    if (at - line.welcomedAt >= BACKOFF_RESET_MS) {
      endRun(line)
      return
    }
    shortLines++
    if (shortLines > 1) return
    log(
      `The hub ${line.paired.hub.name} closed the line right after it opened. The runner tries again with the backoff, and logs again when a line stays open.`,
    )
  }

  /** Ends a run of short lines, and logs its count. */
  function endRun(line: Connection): void {
    if (shortLines === 0) return
    const lines =
      shortLines === 1
        ? "1 line that closed right after it opened"
        : `${shortLines} lines that closed right after they opened`
    log(`The line to the hub ${line.paired.hub.name} is open, after ${lines}.`)
    shortLines = 0
  }

  async function frame(line: Connection, text: string): Promise<void> {
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      // Before `welcome`, the line is not the hub that this runner speaks.
      if (!line.welcomed) {
        closeInvalid(line)
        return
      }
      logOnce(
        line,
        "json",
        "The hub sent a frame that is not JSON. It is skipped.",
      )
      return
    }
    const read = readFrame(hubFrameSchema, value)
    if (read.kind === "unknown") {
      if (!line.welcomed) {
        closeInvalid(line)
        return
      }
      logOnce(
        line,
        `type:${read.type}`,
        `The hub sent a frame of type ${read.type}, which this runner does not know. It is skipped.`,
      )
      return
    }
    if (read.kind === "invalid") {
      const type =
        typeof value === "object" && value !== null && "type" in value
          ? value.type
          : undefined
      // A `welcome` that fails its schema:
      // - no hub id, or an empty one: a hub older than this runner (thread
      //   protocol spec 5.7). The tries stop.
      // - else it names a hub id, of any type: `welcome` checks the id before
      //   the version, so a server with another id never keeps the
      //   credential (sign-in spec 5.8), and the right hub of another
      //   version stops with `version_hub`.
      if (type === "welcome") {
        const hub =
          typeof value === "object" && value !== null && "hub" in value
            ? value.hub
            : undefined
        if (hub === undefined || hub === "") {
          close(line, 1000, "version_hub")
          stopTries(
            "version_hub",
            "The hub is older than this runner. Update the hub.",
          )
          return
        }
        await welcome(line, value)
        return
      }
      if (!line.welcomed) {
        closeInvalid(line)
        return
      }
      logOnce(
        line,
        `invalid:${String(type)}`,
        `The hub sent a ${String(type)} frame that fails its schema. It is skipped.`,
      )
      return
    }
    await take(line, read.frame)
  }

  /**
   * A frame of the hub before `welcome` other than `ping` or `pong`, or a
   * `welcome` that the check reads as other: the runner closes the line with
   * 4400 and connects again with the backoff (hub copy spec 5.2, the 4400
   * row).
   */
  function closeInvalid(line: Connection): void {
    close(line, LINE_CLOSE.frameInvalid.code, LINE_CLOSE.frameInvalid.reason)
    backoff.closed(timers.now(), LINE_CLOSE.frameInvalid.code)
    schedule()
  }

  async function take(line: Connection, each: HubFrame): Promise<void> {
    // Before `welcome`, only `ping` and `pong` pass, as in graphql-ws. The
    // runner does not answer the `ping`: the hub closes a line that sends a
    // frame before its `welcome`.
    if (each.type !== "welcome" && !line.welcomed) {
      if (each.type !== "ping" && each.type !== "pong") closeInvalid(line)
      return
    }
    switch (each.type) {
      case "welcome":
        await welcome(line, each)
        return
      case "want":
      case "ack": {
        const copy = line.copies.get(each.thread)
        if (copy === undefined) return
        if (each.type === "want" && each.seq === 0) {
          // The hub holds no copy, or dropped it, and so holds no state. A
          // state sent before the first answer came after the `index`, so
          // the hub holds that one.
          hubStates.delete(each.thread)
          copy.stateTries += 1
          if (copy.hub !== null) {
            copy.state = ""
            copy.commands.forget()
          }
        } else if (copy.hub === null && copy.state === "") {
          // The first answer of this line: the hub still holds the state
          // that it read on a line of before.
          copy.state = hubStates.get(each.thread) ?? ""
        }
        copy.waiting = Math.max(0, copy.waiting - 1)
        copy.hub = each.type === "want" || each.log === copy.log ? each.seq : 0
        if (each.type === "ack") {
          // The copy holds the entries of the batch up to `seq`, so the
          // files that they name go to the hub now. `acked` returns at
          // once: a file never holds back the next batch (rule 3).
          const sent = copy.sent
          copy.sent = null
          if (sent !== null && sent.log === each.log) {
            files?.acked(sent.entries.filter((entry) => entry.seq <= each.seq))
          }
        }
        pump(line, each.thread, copy)
        return
      }
      case "seen": {
        const copy = line.copies.get(each.thread)
        if (copy !== undefined) copy.seen = Math.max(copy.seen, each.seq)
        // The hub limited its mark already. The runner limits it by its own
        // log (raiseSeen), never by the copy.
        core.markSeen(each.thread, each.seq)
        return
      }
      case "watch":
        if (each.watched) watch(line, each.thread)
        else {
          line.follows.get(each.thread)?.close()
          line.follows.delete(each.thread)
        }
        return
      case "command":
        runCommand(line, each.command)
        return
      case "files":
        // The hub lacks these files of its copies: a thread that it copied
        // before the sender, or a batch whose `ack` a drop lost (issue 18).
        files?.missing(each.ids)
        return
      case "draft.ask":
        // Not awaited: the frames after it do not wait for a model.
        void readDraft(line, each)
        return
      case "home.ask":
        // Not awaited: the frames after it do not wait for the disk.
        void readHome(line, each)
        return
      case "new.ask":
        // Not awaited: the frames after it do not wait for a provider.
        void readNewThread(line, each)
        return
      case "draft.cancel":
        line.drafts.get(each.id)?.abort()
        return
      case "triggers":
        takeTriggers(line, each.github)
        return
      case "icon.want":
        icons.want(each.repository)
        return
      case "ping":
        send(line, { type: "pong" })
        return
      case "pong":
        pong(line)
        return
    }
  }

  /**
   * Holds the new list. A value that is no list changes nothing: the last
   * list still holds, and a stop of its reads would lose events.
   */
  function takeTriggers(line: Connection, value: unknown): void {
    if (triggers === undefined) return
    const read = readGitHubTriggerList(value)
    if (read === null || read.refused > 0) {
      logOnce(
        line,
        "triggers",
        read === null
          ? "The hub sent a list of GitHub events that is not valid. The runner keeps the last one."
          : `The hub asked for ${read.refused} GitHub events or repositories that this runner cannot read. They are skipped.`,
      )
    }
    if (read !== null) triggers.set(read.list)
  }

  /**
   * Reads a sentence of a phone (automations spec 5.13). The answer goes on
   * the line that asked, or nowhere: the hub forgets the question with it.
   */
  async function readDraft(line: Connection, ask: LineDraftAsk): Promise<void> {
    const stop = new AbortController()
    line.drafts.set(ask.id, stop)
    const request = automationDraftRequestSchema.safeParse(ask.request)
    const answer =
      core.drafts === undefined || !request.success
        ? noDraft("failed")
        : await core.drafts.read(
            request.data,
            AbortSignal.any([stop.signal, line.closing.signal]),
          )
    line.drafts.delete(ask.id)
    if (!stop.signal.aborted) {
      send(line, { type: "draft.answer", id: ask.id, answer })
    }
  }

  /** Reads the own folder of a thread (no-folder threads spec 4.3). */
  async function readHome(line: Connection, ask: LineHomeAsk): Promise<void> {
    const answer = await threadHomeAnswer(
      options.folder,
      core.thread(ask.thread),
    ).catch((error: unknown) => {
      console.error("The own folder of a thread could not be read.", error)
      return { home: null }
    })
    send(line, { type: "home.answer", id: ask.id, answer })
  }

  /** Reads what a new thread can take (protocol spec 5.28). */
  async function readNewThread(
    line: Connection,
    ask: LineNewAsk,
  ): Promise<void> {
    let answer: NewThreadAnswer = { facts: null }
    if (providers !== undefined && repositories !== undefined) {
      try {
        answer = newThreadAnswer(await providers(), repositories.list())
      } catch (error) {
        console.error("The facts of a new thread could not be read.", error)
      }
    }
    send(line, { type: "new.answer", id: ask.id, answer })
  }

  function runCommand(line: Connection, command: Command): void {
    const { thread } = command
    const next = (commands.get(thread) ?? Promise.resolve()).then(async () => {
      try {
        // A refusal that needs no file goes first: a command to a thread
        // that is gone, or a message over the limit, fetches nothing.
        const first = core.refuseFirst(command)
        // The files that the command names come from the hub next (hub
        // copy spec 5.10). A file that the hub lacks refuses the command.
        const files = first === null ? await commandFiles(line, command) : null
        // The line closed first: the hub sends the command again.
        if (files === "closed") return
        const receipt =
          first ??
          (files === null || files.kind === "ready"
            ? await core.command(command)
            : {
                command: command.id,
                state: "refused" as const,
                reason: files.reason,
              })
        // The receipt goes on the line of now, which may be a newer one.
        if (current?.welcomed === true) {
          send(current, { type: "receipt", thread, receipt })
        }
      } catch (error) {
        log(`A command from the hub failed: ${textOf(error)}`)
      }
    })
    commands.set(thread, next)
    void next.then(() => {
      if (commands.get(thread) === next) commands.delete(thread)
    })
  }

  /**
   * Gets the files of a command from the hub. It tries again, with longer
   * waits, while the hub does not answer and the line of the command is
   * open. `closed`: that line closed, so the hub sends the command again on
   * the next line. A fetch stops when its line closes, or after 60s with
   * no byte from the hub, and then tries again. The tries hold the later
   * commands of the thread while the line is open, and end when it closes.
   */
  async function commandFiles(
    line: Connection,
    command: Command,
  ): Promise<Awaited<ReturnType<typeof fetchCommandFiles>> | "closed"> {
    const store = core.attachments
    if (store === undefined) return { kind: "ready" }
    const hub = { url: line.paired.url, credential: line.paired.credential }
    // The close of the line aborts this signal, so a fetch stops in the
    // same tick, and a new line that replaces this one stops it too. Each
    // command has a signal of its own, so the signal of the line, which
    // lives as long as the line, keeps one listener per command at most,
    // and the `finally` removes it.
    const commandAbort = new AbortController()
    const onClose = () => commandAbort.abort()
    if (line.closing.signal.aborted) commandAbort.abort()
    else line.closing.signal.addEventListener("abort", onClose, { once: true })
    const closing = commandAbort.signal
    // The idle limit starts again with each chunk of a file, so a large file
    // on a slow link gets through, and a hub that stops sending does not.
    const idleMs = 60_000
    let idle: unknown = null
    const fetchIdle = async (
      input: string,
      init?: RequestInit,
    ): Promise<Response> => {
      const stop = new AbortController()
      const touch = () => {
        if (idle !== null) timers.clearTimeout(idle)
        idle = timers.setTimeout(() => stop.abort(), idleMs)
      }
      touch()
      const signals = [closing, stop.signal]
      if (init?.signal) signals.push(init.signal)
      const response = await fetch(input, {
        ...init,
        signal: AbortSignal.any(signals),
      })
      touch()
      if (response.body === null) return response
      const body = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, out) {
            touch()
            out.enqueue(chunk)
          },
        }),
      )
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    }
    try {
      let delay: number = FILE_RETRY.firstMs
      for (;;) {
        if (current !== line) return "closed"
        try {
          return await fetchCommandFiles(command, {
            store,
            hub,
            fetch: fetchIdle,
          })
        } catch (error) {
          // An abort comes back as `HubFilesUnavailable` too.
          if (!(error instanceof HubFilesUnavailable)) throw error
          if (current !== line) return "closed"
          logOnce(
            line,
            "files",
            `The files of a command did not come from the hub. The line tries again. ${error.message}`,
          )
        }
        // The close of the line ends the wait at once.
        await new Promise<void>((resolve) => {
          if (closing.aborted) {
            resolve()
            return
          }
          const timer = timers.setTimeout(done, delay)
          closing.addEventListener("abort", done, { once: true })
          function done() {
            timers.clearTimeout(timer)
            closing.removeEventListener("abort", done)
            resolve()
          }
        })
        delay = Math.min(delay * 2, FILE_RETRY.maxMs)
      }
    } finally {
      line.closing.signal.removeEventListener("abort", onClose)
      if (idle !== null) timers.clearTimeout(idle)
    }
  }

  /**
   * The first frame of the hub: a `welcome` that passed its schema, or one
   * that fails it and names a hub id of any type. `frame` stops a hub with
   * no id.
   */
  async function welcome(line: Connection, frame: unknown): Promise<void> {
    if (line.welcomed) return
    // The hub id first: a foreign server must not keep the credential as a
    // hub of another version would. Each answer has its own path here.
    const field = (name: string): unknown =>
      typeof frame === "object" && frame !== null && name in frame
        ? (frame as Record<string, unknown>)[name]
        : undefined
    const hub = field("hub")
    const version = field("version")
    let next: WelcomeNext | "threw"
    try {
      next = await checkWelcome(pairing, line.paired, frame, log)
    } catch (error) {
      log(`The runner stopped the line: ${textOf(error)}`)
      next = "threw"
    }
    if (current !== line) return
    if (next === "threw") {
      // `check.ts`: a check that throws stops the line, as in `closed`. It
      // recorded no refusal, so only the wake timer could connect again.
      close(line, 1000, "stop")
      endWake()
      return
    }
    if (next === "other") {
      // Not a `welcome` that the check reads: a bad frame. Hub copy spec 5.2,
      // the 4400 row: "Connects again with the backoff".
      // Keep it: it stops a welcome with the right id and version that
      // fails its schema.
      closeInvalid(line)
      return
    }
    if (next === "stop") {
      if (hub !== undefined && hub !== "" && hub !== line.paired.hub.id) {
        // Another hub id. `check.ts` tried to record the refusal and logged
        // the result. The halt does not count on that record: a refusal that
        // the pairing could not keep still stops the line.
        close(line, 1000, "hub_mismatch")
        stopTries("hub_mismatch")
        return
      }
      // The right hub with a version that this runner does not speak
      // (thread protocol spec 5.10). The pairing stays.
      close(line, 1000, "version_hub")
      stopTries(
        "version_hub",
        "The hub sent a version that this runner does not speak. Update the hub.",
      )
      return
    }
    if (version !== PROTOCOL_VERSION) {
      close(line, 1000, "version_hub")
      stopTries(
        "version_hub",
        `The hub speaks protocol version ${String(version)}, which this runner does not. Update the hub.`,
      )
      return
    }
    // Each other answer returned above: a new member of `WelcomeNext` fails
    // typecheck here, not a good `welcome` with no notice.
    const go: "go" = next
    void go
    line.welcomed = true
    const features = field("features")
    line.commandsOnChange =
      Array.isArray(features) &&
      features.includes(HUB_FEATURES.commandsOnChange)
    // The files that wait for a hub go to this one.
    files?.resume()
    // The first frame that counts. Each bad `welcome` returned above.
    line.watch?.heard()
    backoff.opened(timers.now())
    forbiddenLogged = false
    line.welcomedAt = timers.now()
    if (shortLines === 0) {
      log(`The line to the hub ${line.paired.hub.name} is open.`)
    } else {
      line.steady = timers.setTimeout(() => {
        line.steady = null
        if (current !== line) return
        endRun(line)
      }, BACKOFF_RESET_MS)
    }
    const items: IndexThread[] = []
    for (const summary of core.threads()) {
      const item = indexItem(line, summary)
      if (item !== null) items.push(item)
    }
    for (let at = 0; at < items.length; at += INDEX_CHUNK) {
      send(line, { type: "index", threads: items.slice(at, at + INDEX_CHUNK) })
    }
    // The states go after the answer of each thread (`pump`), which tells
    // whether the hub still holds the state of a line of before.
    const ids = new Set(items.map((item) => item.thread))
    for (const thread of hubStates.keys()) {
      if (!ids.has(thread)) hubStates.delete(thread)
    }
    let flushQueued = false
    line.stopCore = core.watch((thread) => {
      line.changed.add(thread)
      if (flushQueued) return
      flushQueued = true
      queueMicrotask(() => {
        flushQueued = false
        if (current === line) flush(line)
      })
    })
    void sendMachine(line)
    line.machine = timers.setInterval(() => {
      void sendMachine(line)
      icons.refresh()
    }, MACHINE_EVERY_MS)
    icons.open((frame) => send(line, frame))
  }

  /**
   * The `index` item of a thread, and the copy that waits for its answer.
   * Null for a thread whose log the store no longer holds.
   */
  function indexItem(
    line: Connection,
    summary: ThreadSummary,
  ): IndexThread | null {
    const head = core.logAfter(summary.id, summary.seq, 1)
    if (head === null) return null
    icons.saw(summary)
    const known = line.copies.get(summary.id)
    const json = JSON.stringify(summary)
    if (known === undefined) {
      line.copies.set(summary.id, {
        log: head.id,
        hub: null,
        waiting: 1,
        summary: json,
        state: "",
        stateTries: 0,
        commands: commandsOnChange(),
        seen: summary.seenSeq ?? 0,
        sent: null,
      })
    } else {
      // The hub drops the copy of another log, and its state with it.
      if (known.log !== head.id) known.commands.forget()
      known.log = head.id
      known.summary = json
      known.waiting++
      known.seen = Math.max(known.seen, summary.seenSeq ?? 0)
    }
    return { thread: summary.id, log: head.id, seq: summary.seq, summary }
  }

  function sendIndex(line: Connection, summary: ThreadSummary): void {
    const item = indexItem(line, summary)
    if (item !== null) send(line, { type: "index", threads: [item] })
  }

  function sendState(line: Connection, summary: ThreadSummary): void {
    const copy = line.copies.get(summary.id)
    const held = core.state(summary.id)
    if (copy === undefined || held === null) return
    const { state, json } = fitState(held)
    if (json === copy.state) return
    // Before the first answer, the hub may hold this state from a line of
    // before: the answer tells (`take`).
    if (copy.hub === null && hubStates.get(summary.id) === json) return
    copy.state = json
    copy.stateTries += 1
    const tries = copy.stateTries
    const thread = summary.id
    send(
      line,
      {
        type: "state",
        thread,
        seq: summary.seq,
        // An older hub stores the state as it comes, so it gets the list.
        state: line.commandsOnChange ? copy.commands.next(state) : state,
        ...(summary.stateSince === undefined
          ? {}
          : { since: summary.stateSince }),
      },
      () => {
        // A later `state`, or a drop of the copy on the hub, came after it.
        if (line.copies.get(thread)?.stateTries === tries) {
          hubStates.set(thread, json)
        }
      },
    )
  }

  function sendSeen(line: Connection, summary: ThreadSummary): void {
    const copy = line.copies.get(summary.id)
    const mark = summary.seenSeq ?? 0
    if (copy === undefined || mark <= copy.seen) return
    copy.seen = mark
    send(line, { type: "seen", thread: summary.id, seq: mark })
  }

  /**
   * Sends what the copy of a thread lacks, once the hub named its `seq`
   * and owes no answer: the next batch, then the summary when it changed,
   * the state and the seen mark.
   */
  function pump(
    line: Connection,
    thread: string,
    copy: Copy,
    known?: ThreadSummary,
  ): void {
    if (copy.waiting > 0 || copy.hub === null) return
    const summary = known ?? core.thread(thread)
    if (summary === null) return
    const read: Log | null = core.logAfter(thread, copy.hub, MAX_BATCH_ENTRIES)
    if (read === null || read.id !== copy.log) {
      // The log was built again, or the copy holds more than the log: the
      // `index` item makes the hub drop its copy and ask from 1.
      sendIndex(line, summary)
    } else {
      const batch = nextBatch(thread, read, 0)
      if (batch !== null) {
        copy.waiting++
        copy.sent = batch
        send(line, batch)
      }
      // After the batch, so the hub never asks again for what the batch
      // carries.
      if (JSON.stringify(summary) !== copy.summary) sendIndex(line, summary)
    }
    sendState(line, summary)
    sendSeen(line, summary)
  }

  /**
   * After a change of the list: new threads, gone threads and new entries.
   * A summary changes only with a call of the core watch that names its
   * thread, so a pass reads only the threads that the core named, not the
   * state of each idle thread. A state can change with no call (a thread
   * of the same folder got a new list of slash commands), so a full pass
   * comes `SWEEP_MS` after a pass that read only the named threads.
   */
  function flush(line: Connection, all = false): void {
    const changed = line.changed
    line.changed = new Set()
    if (all) {
      if (line.sweep !== null) timers.clearTimeout(line.sweep)
      line.sweep = null
    } else if (line.sweep === null) {
      line.sweep = timers.setTimeout(() => {
        line.sweep = null
        if (current === line) flush(line, true)
      }, SWEEP_MS)
    }
    const summaries = core.threads()
    const ids = new Set<string>()
    for (const summary of summaries) {
      ids.add(summary.id)
      const copy = line.copies.get(summary.id)
      if (copy === undefined) {
        sendIndex(line, summary)
        sendState(line, summary)
      } else if (!all && !changed.has(summary.id)) {
        continue
      } else if (JSON.stringify(summary) !== copy.summary) {
        pump(line, summary.id, copy, summary)
      } else {
        sendState(line, summary)
      }
    }
    for (const thread of line.copies.keys()) {
      if (ids.has(thread)) continue
      line.copies.delete(thread)
      hubStates.delete(thread)
      line.follows.get(thread)?.close()
      line.follows.delete(thread)
      send(line, { type: "gone", thread })
    }
  }

  /** An app watches a thread on the hub: pass its live frames up the line. */
  function watch(line: Connection, thread: string): void {
    if (line.follows.has(thread)) return
    const summary = core.thread(thread)
    const head = summary === null ? null : core.logAfter(thread, summary.seq, 1)
    // The cursor at the end of the log: the copy carries the entries.
    const source = core.follow(
      thread,
      head === null || summary === null
        ? null
        : { log: head.id, seq: summary.seq },
    )
    if (source === null) return
    line.follows.set(thread, source)
    void (async () => {
      try {
        for await (const each of source.frames) {
          if (current !== line || line.follows.get(thread) !== source) break
          if (each.type === "delta") {
            send(line, {
              type: "delta",
              thread,
              turn: each.turn,
              event: each.delta,
            })
          } else if (each.type === "snapshot") {
            send(line, { type: "snapshot", thread, open: each.open })
          } else if (each.type === "gone") {
            break
          }
        }
      } catch (error) {
        log(`The live frames of a thread stopped: ${textOf(error)}`)
      } finally {
        source.close()
        if (line.follows.get(thread) === source) line.follows.delete(thread)
      }
    })()
  }

  async function sendMachine(line: Connection): Promise<void> {
    const next = cpuSample()
    const total = next.total - cpu.total
    const share = total > 0 ? (next.busy - cpu.busy) / total : 0
    cpu = next
    let free = 0
    try {
      const disk = await statfs(folder)
      free = disk.bavail * disk.bsize
    } catch (error) {
      logOnce(
        line,
        "disk",
        `The runner could not read its free disk: ${textOf(error)}`,
      )
    }
    let limits: PlanLimits[] | undefined
    try {
      limits = await options.limits?.()
    } catch (error) {
      logOnce(
        line,
        "limits",
        `The runner could not read its plan limits: ${textOf(error)}`,
      )
    }
    const all = totalmem()
    const frame: LineMachine = {
      type: "machine",
      turns: core.threads().filter((one) => one.turn !== undefined).length,
      cpu: Math.min(1, Math.max(0, share)),
      memory: { used: Math.max(0, all - freemem()), total: all },
      disk: { free },
      ...(limits === undefined ? {} : { limits }),
    }
    send(line, frame)
  }

  /** A wake: drop the line, which may have died in the sleep, and connect at once. */
  function wake(): void {
    if (!running || halt !== null || replaced) return
    log("The Mac woke. The line connects again.")
    clearWait()
    if (current !== null) {
      terminate(current)
      backoff.closed(timers.now(), 1006)
    }
    void open()
  }

  /** Closes the line of before and connects with the pairing of now. */
  function restart(): void {
    pairings++
    if (current !== null) close(current, 1000, "pairing")
    clearWait()
    // The tries of the pairing of before count no more.
    backoff = makeBackoff()
    hubStates = new Map()
    forbiddenLogged = false
    shortLines = 0
    halt = null
    replaced = false
    void open()
  }

  async function state(): Promise<RunnerHub> {
    const base = await pairing.state()
    if (base.state !== "paired") return base
    if (halt !== null) return { state: "refused", url: base.url, code: halt }
    return { ...base, line: current?.welcomed === true }
  }

  return {
    state,
    async pair(body) {
      const was = await pairing.hubId()
      const after = await pairing.pair(body)
      // Another hub: the files of the hub of before go to no hub. A pairing
      // again with the hub of a refused `hub.json` (`signin_required`)
      // keeps them, as `hubId` reads the hub of a refused file too.
      const now = after.state === "paired" ? after.hub.id : null
      if (was === null || was !== now) {
        files?.forget()
        triggers?.set([])
      }
      if (running) restart()
      return state()
    },
    async leave() {
      // The line closes first, so the removal on the hub closes no open line.
      pairings++
      if (current !== null) close(current, 1000, "leave")
      hubStates = new Map()
      clearWait()
      endWake()
      halt = null
      replaced = false
      // The files that wait for the hub stay on the Mac.
      files?.forget()
      triggers?.set([])
      return pairing.leave()
    },
    line: () => pairing.line(),
    refuse: (code, credential) => pairing.refuse(code, credential),
    hubIdAt: (url) => pairing.hubIdAt(url),
    hubId: () => pairing.hubId(),
    target: openHub,
    start() {
      if (running) return
      running = true
      void open()
    },
    async stop() {
      running = false
      // A try in motion is stale now: a start after a new pairing must not
      // connect with the credential of before.
      pairings++
      endWake()
      clearWait()
      if (current !== null) close(current, 1000, "stop")
      // The holds stay: the files go after the next start of the runner.
      await files?.stop()
    },
  }
}

/** The line of the runner: the pairing in `hub.json` of its data folder. */
export function openRunnerHubLine(input: {
  folder: string
  core: LineCore
  name: string
  triggers?: TriggerList
  providers?: HubLineOptions["providers"]
  limits?: HubLineOptions["limits"]
}): HubLine {
  const { folder, core, name, triggers, providers, limits } = input
  return openHubLine({
    core,
    name,
    folder,
    ...(triggers === undefined ? {} : { triggers }),
    ...(providers === undefined ? {} : { providers }),
    ...(limits === undefined ? {} : { limits }),
    pairing: openHubPairing({
      file: join(folder, HUB_FILE),
      runner: { id: core.id, name },
    }),
  })
}
