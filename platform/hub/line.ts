// The line server of the hub (hub copy spec 5.1, 5.2, 5.4 and 5.6). Each
// runner opens one WebSocket to `GET /v1/runner/line`, with its runner
// credential in `Authorization`. The guard of the server checks the
// credential before the upgrade (sign-in spec 5.9), so a bad one gets a 401
// and no upgrade. Each message is one JSON frame of chat/protocol/line.ts.
//
// The runner sends `hello` first. The hub checks it (`LineCheck`), picks the
// version and answers `welcome`. Then the hub reads the frames of the line in
// order, one at a time. A frame that changes the copy is one transaction of
// the copy store (platform/db/copy.ts), and the hub sends the reply of the
// copy rules after it. The copy never blocks a turn: the runner writes its
// log first, and the line sends later (rule 3).

import {
  AUTOMATION_READ_LIMIT_MS,
  type AutomationDraftAnswer,
  automationDraftAnswerSchema,
  type AutomationDraftRequest,
  type Command,
  type CommandType,
  type FrameRead,
  gitHubTriggerList,
  type HubFrame,
  helloVersions,
  type IndexThread,
  HUB_FEATURES,
  LINE_CLOSE,
  type LineDelta,
  MAX_FILES_IDS,
  noDraft,
  type LineHello,
  lineHelloSchema,
  type LineSnapshot,
  pickVersion,
  PROTOCOL_VERSION,
  RUNNER_FEATURES,
  readFrame,
  frameBytes,
  type NewThreadAnswer,
  newThreadAnswerSchema,
  type RunnerFrame,
  runnerFrameSchema,
  type ThreadHomeAnswer,
  threadHomeAnswerSchema,
  unknownCommandsOf,
  type VersionRange,
} from "@jrnxf/tiller/chat/protocol"

import { connections as openConnections } from "../access/connections"
import { refreshCredentialUse } from "../access/credential"
import { joinLine, lineCheck } from "../access/line"
import {
  publishAutomationChange,
  subscribeAutomationChanges,
} from "../automations/changes"
import { hubIdReader } from "../db/access"
import { listEventAutomations } from "../db/automation-events"
import { readEventTriggers } from "../db/automations"
import {
  type CopyFrame,
  copyFrames,
  copyGone,
  copyIndex,
  copyNewIndex,
  markLineChange,
  openRunner,
  readUnchangedIndex,
  takeRunnerSeen,
  takeRunnerSeens,
} from "../db/copy"
import { missingRunnerFiles } from "../db/hub-files"
import { heardRunner, readSeenMarks, storeMachine } from "../db/hub-line"
import { HttpError, type Route } from "../http/router"
import { createMarkLookup, type MarkLookup } from "../repo/marks"
import { type CopyBus, createCopyBus } from "./bus"
import { createHubMailbox, type HubMailbox } from "./mailbox"

import type { CheckedCredential } from "../access/credential"
import type { Db } from "../db/pool"

/** The path of the line (hub copy spec 5.2). */
export const LINE_PATH = "/v1/runner/line"

/**
 * The largest message of the line. A batch is at most 1 MB, and a `state` or
 * a `snapshot` fits in the rest (spec 5.2). Bun ends a line that sends a
 * larger message: on Bun 1.4.3 the runner sees 1009 or 1006, as the close
 * frame and the end of the socket race.
 */
export const LINE_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024

/**
 * The seconds that a line may stay quiet. Bun pings before the timeout and
 * closes a line that gives no pong (spec 5.3).
 */
export const LINE_IDLE_TIMEOUT_S = 60

/**
 * The hub writes `heard_at` of a runner, and the last use of its credential,
 * at most this often.
 */
const HEARD_WRITE_INTERVAL_MS = 60_000

/**
 * The frames of one line that may wait to be read, the one in reading too.
 * Each may be 4 MB, so a runner that sends faster than the hub reads closes
 * its line with `LINE_CLOSE_BUSY` before it holds much memory (spec 5.2).
 */
export const LINE_MAX_WAITING_FRAMES = 32

/**
 * The frames that one `copyRun` transaction copies at most, so that one
 * transaction holds the row locks of a few threads, not of a whole first
 * sync. `LINE_MAX_WAITING_FRAMES` keeps a run under it today. The cap keeps
 * it so when that limit grows.
 */
const COPY_RUN_MAX_FRAMES = 32

/** The time from the open of a line to its `welcome` (spec 5.2). */
export const LINE_HELLO_TIMEOUT_MS = 10_000

/** The longest runner name that the hub keeps. It cuts a longer one. */
export const RUNNER_NAME_MAX_LENGTH = 200

/** The largest `machine` frame that the hub keeps, as JSON. */
export const MACHINE_MAX_BYTES = 16 * 1024

// The causes that the hub logs for one line. A runner that sends many
// refused thread ids would else grow the set with no end.
const LOGGED_CAUSES_MAX = 100

/** The frames that the hub follows in one transaction (`copyRun`). */
type RunFrame = Extract<
  RunnerFrame,
  { type: "entries" | "state" | "ping" | "pong" }
>

function isRunFrame(frame: RunnerFrame): frame is RunFrame {
  return (
    frame.type === "entries" ||
    frame.type === "state" ||
    frame.type === "ping" ||
    frame.type === "pong"
  )
}

// The value of the text of a frame, or a value that no frame schema takes.
function parseText(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** A close code of the line and its reason. */
export type LineClose = { code: number; reason: string }

/** A restart of the hub: the code of the WebSocket standard (spec 5.2). */
export const LINE_CLOSE_RESTART: LineClose = { code: 1001, reason: "restart" }

// The hub failed on a frame (a database error). The runner connects again
// with the backoff, and the copy rules take the log from where it is.
const LINE_CLOSE_INTERNAL: LineClose = { code: 1011, reason: "internal" }

/**
 * More than `LINE_MAX_WAITING_FRAMES` frames wait to be read: 1013 "Try
 * Again Later" of the IANA WebSocket close code registry (spec 5.2). The
 * runner connects again with the backoff.
 */
export const LINE_CLOSE_BUSY: LineClose = { code: 1013, reason: "busy" }

/**
 * No `welcome` in `LINE_HELLO_TIMEOUT_MS` from the open (spec 5.2). The
 * runner connects again with the backoff.
 */
export const LINE_CLOSE_HELLO_TIMEOUT: LineClose = {
  code: 4408,
  reason: "hello_timeout",
}

/** What a `LineCheck` answers. */
export type LineVerdict =
  | { ok: true }
  | {
      ok: false
      close: (typeof LINE_CLOSE)[keyof typeof LINE_CLOSE]
    }

/**
 * The check of the sign-in spec on a line (sign-in spec 5.8, issue 12).
 *
 * The contract:
 * - The hub calls it once for each line, with the `hello` of the runner and
 *   the credential that proved the upgrade. The guard has checked that this
 *   credential is valid and of the kind runner (sign-in issue 04).
 * - It answers `{ ok: true }` to let the line on. The hub then picks the
 *   version and sends `welcome`.
 * - Else it answers the close code of the line: `LINE_CLOSE.runnerMismatch`
 *   when the runner id of `hello` is not the id bound to the credential, or
 *   `LINE_CLOSE.signinRequired` when the credential is no longer valid. The
 *   hub closes the line with that code and sends no `welcome`.
 * - It may read the database. A throw closes the line with 1011.
 *
 * The default is `lineCheck` of platform/access/line.ts (sign-in issue 12).
 */
export type LineCheck = (
  credential: CheckedCredential,
  hello: LineHello,
) => LineVerdict | Promise<LineVerdict>

/**
 * The check of the sign-in spec: the credential is a runner credential, and
 * the runner id of `hello` is the id bound to it.
 */
export const defaultLineCheck: LineCheck = lineCheck

/**
 * Joins an open line to the map of the sign-in spec from credential id to
 * open connections (sign-in spec 5.10, issue 07). `close` ends the line with
 * `LINE_CLOSE.signinRequired`: a removal of the credential calls it. The
 * answer leaves the map, and the hub calls it when the line closes.
 *
 * The default is the map of platform/access/connections.ts, which a removal
 * of the credential closes, also from another process (sign-in issues 07
 * and 12).
 */
export type JoinConnections = (
  credentialId: string,
  close: () => void,
) => () => void

export const defaultConnections: JoinConnections = joinLine(openConnections)

/** What the hub sends to the app streams of a watched thread. */
export type LiveFrame = LineDelta | LineSnapshot

/**
 * What a command frame did.
 * - sent: the frame went down the line.
 * - held: the line waits for a `drain`. Send it again after `onReady`.
 * - offline: the runner has no open line.
 */
export type CommandSend = "sent" | "held" | "offline"

/** One open line. It is the data of its WebSocket. */
export type Line = {
  readonly credential: CheckedCredential
  socket: Bun.ServerWebSocket<Line> | null
  // The runner of the line, set when the hub sends `welcome`. Null before.
  runner: string | null
  closed: boolean
  // The command types that the runner does not know, from its `hello`.
  unknownCommands: readonly CommandType[]
  // The features that its `hello` names and that this hub knows.
  features: readonly string[]
  // The last `triggers` list of the line, as JSON. Null before the first one.
  triggers: string | null
  // The reads of the frames of the line, one at a time in order.
  chain: Promise<void>
  // The frames that came and wait for the next read of `chain`.
  inbox: string[]
  // The frames that the hub has not read to the end.
  waiting: number
  // Closes a line with no `welcome`. Null after the `welcome` or the close.
  helloTimer: ReturnType<typeof setTimeout> | null
  // The line got -1 from a `send` of a command, and waits for a `drain`.
  held: boolean
  heardAt: number
  // The causes that the hub logged once for this line.
  logged: Set<string>
  // Asks the runner of the line for the icon of a repository.
  want(repository: string): void
  leave: () => void
}

export type LineServer = {
  /** The route of the line, with its mark for a runner credential. */
  readonly routes: readonly Route[]
  /** The `websocket` part of `Bun.serve`. */
  readonly websocket: Bun.WebSocketHandler<Line>
  /**
   * An app stream of a thread opens on the hub. Each one sends `watch` with
   * `watched: true` to the runner of the thread, and a later one sends
   * `watched: false` before it, so the runner sends what is open now to each
   * stream. Its deltas and snapshots then reach `listener`. The hub stores
   * none. The answer closes the stream: the last one sends `watched: false`.
   */
  watch(thread: string, listener: (frame: LiveFrame) => void): () => void
  /** True while an app stream of the thread is open on the hub. */
  isWatched(thread: string): boolean
  /** A device raised the seen mark of a thread on the hub (protocol 5.16). */
  sendSeen(thread: string, seq: number): void
  /** Sends a command from the mailbox to its runner (spec 5.8). */
  sendCommand(runner: string, command: Command): CommandSend
  /**
   * Calls `listener` when a line can take commands: after its `welcome`, and
   * after a `drain`. The answer removes the listener.
   */
  onReady(listener: (runner: string) => void): () => void
  /** True while the runner has a welcomed line. */
  isOpen(runner: string): boolean
  /**
   * True while the runner has a welcomed line that takes a command now: it
   * waits for no `drain`.
   */
  isReady(runner: string): boolean
  /**
   * Asks a runner to read a sentence into a draft of an automation (spec
   * 5.8). `away` with no welcomed line, and for a runner that is too old to
   * read one. An abort of `signal` ends the read on the runner too.
   */
  askDraft(
    runner: string,
    request: AutomationDraftRequest,
    signal: AbortSignal,
  ): Promise<AutomationDraftAnswer>
  /**
   * Asks the runner of a thread for the own folder of the thread (no-folder
   * threads spec 4.3). None with no welcomed line, for a runner that is too
   * old to say, and after `HOME_ASK_MS`.
   */
  askHome(thread: string): Promise<ThreadHomeAnswer>
  /**
   * Asks a runner what a new thread can take (protocol spec 5.28). Null facts
   * with no welcomed line, for a runner that is too old to say, and after
   * `NEW_ASK_MS`.
   */
  askNewThread(runner: string): Promise<NewThreadAnswer>
  /** The icons that the runners read in their repositories (protocol 5.29). */
  readonly marks: Pick<MarkLookup, "check">
  /** The versions that the hub speaks on a line (spec 5.4). */
  readonly versions: VersionRange
  /** Wakes the copy streams after each write of the copy that a frame made. */
  readonly bus: CopyBus
  /** The delivery of the mailbox down the lines (spec 5.8). */
  readonly mailbox: HubMailbox
  /** Closes each line with 1001, for a stop of the hub, and waits for them. */
  close(): Promise<void>
}

export type LineServerOptions = {
  db: Db
  check?: LineCheck
  connections?: JoinConnections
  /** The versions that the hub speaks. Default: `PROTOCOL_VERSION` only, as `GET /v1/info`. */
  versions?: VersionRange
  log?: (message: string) => void
  now?: () => Date
  /** The bus that each copy write wakes. Default: a new one. */
  bus?: CopyBus
}

// How long the hub waits for a draft past the limit of the runner.
const DRAFT_LINE_SLACK_MS = 3_000

// How long the hub waits for the own folder of a thread.
const HOME_ASK_MS = 5_000

// How long the hub waits for the facts of a new thread. A runner that just
// started still reads the models of Codex.
const NEW_ASK_MS = 10_000

const newAsk = (id: string): HubFrame => ({ type: "new.ask", id })

// How long a stop waits for the close of each line.
const CLOSE_WAIT_MS = 1_000

/** The features that this hub knows. Any other name does nothing here. */
function featuresOf({ features = [] }: LineHello): string[] {
  return Object.values(RUNNER_FEATURES).filter((one) => features.includes(one))
}

export function createLineServer(options: LineServerOptions): LineServer {
  const { db } = options
  const check = options.check ?? defaultLineCheck
  const connections = options.connections ?? defaultConnections
  const versions = options.versions ?? {
    min: PROTOCOL_VERSION,
    max: PROTOCOL_VERSION,
  }
  const log =
    options.log ?? ((message: string) => console.warn(`line: ${message}`))
  const now = options.now ?? (() => new Date())
  const bus = options.bus ?? createCopyBus(log)
  // The id of the hub, which `welcome` names (sign-in spec 5.8).
  const hubIdOf = hubIdReader(db)

  // Each socket that is open, welcomed or not.
  const sockets = new Set<Line>()
  // The welcomed line of each runner (rule 2).
  const lines = new Map<string, Line>()
  // The runner that owns each thread, from the `index` frames that the copy
  // took. A delta, a snapshot or a seen mark of a thread passes only from the
  // line of its owner.
  const owners = new Map<string, string>()
  const watchers = new Map<string, Set<(frame: LiveFrame) => void>>()
  const readyListeners = new Set<(runner: string) => void>()
  // The questions of `askDraft` that wait for their answer, by their id.
  const drafts = new Map<
    string,
    { line: Line; end: (answer: AutomationDraftAnswer) => void }
  >()
  // The questions of `askHome` that wait for their answer, by their id.
  const homes = new Map<
    string,
    { line: Line; end: (answer: ThreadHomeAnswer) => void }
  >()
  // The questions of `askNewThread` that wait for their answer, by their id.
  const news = new Map<
    string,
    { line: Line; end: (answer: NewThreadAnswer) => void }
  >()
  const marks = createMarkLookup({ db })
  let closedAll: (() => void) | null = null
  // True from the start of `close()`: an upgrade then gets a 503.
  let stopping = false
  // A read of the event triggers runs, and a change came since its start.
  let readsTriggers = false
  let triggersChanged = false

  function isReady(runner: string): boolean {
    const line = lines.get(runner)
    return line !== undefined && !line.closed && !line.held
  }

  function sendCommand(runner: string, command: Command): CommandSend {
    const line = lines.get(runner)
    if (line === undefined || line.closed) return "offline"
    if (line.held) return "held"
    const status = send(line, { type: "command", command })
    // 0: Bun dropped the frame, for a socket that closes.
    if (status === 0) return "offline"
    // -1: Bun keeps the frame and asks the sender to wait for `drain`.
    if (status === -1) line.held = true
    return "sent"
  }

  function askDraft(
    runner: string,
    request: AutomationDraftRequest,
    signal: AbortSignal,
  ): Promise<AutomationDraftAnswer> {
    const line = lines.get(runner)
    if (
      line === undefined ||
      line.closed ||
      !line.features.includes(RUNNER_FEATURES.automationDraft)
    ) {
      return Promise.resolve(noDraft("away"))
    }
    const id = crypto.randomUUID()
    return new Promise((resolve) => {
      const end = (answer: AutomationDraftAnswer) => {
        if (!drafts.delete(id)) return
        clearTimeout(timer)
        signal.removeEventListener("abort", stop)
        resolve(answer)
      }
      const cancel = (answer: AutomationDraftAnswer) => {
        send(line, { type: "draft.cancel", id })
        end(answer)
      }
      const stop = () => cancel(noDraft("replaced"))
      // The runner has its own limit. This one is for a line that is dead and
      // not closed yet.
      const timer = setTimeout(
        () => cancel(noDraft("timed_out")),
        AUTOMATION_READ_LIMIT_MS + DRAFT_LINE_SLACK_MS,
      )
      drafts.set(id, { line, end })
      signal.addEventListener("abort", stop, { once: true })
      if (signal.aborted) stop()
      else if (send(line, { type: "draft.ask", id, request }) === 0) {
        end(noDraft("away"))
      }
    })
  }

  /**
   * Sends one question down a line, and waits for its answer in `waiting`.
   * `none` is the answer of a line that is gone or silent for `limit` ms.
   */
  function ask<Answer>(
    line: Line,
    waiting: Map<string, { line: Line; end: (answer: Answer) => void }>,
    frame: (id: string) => HubFrame,
    none: Answer,
    limit: number,
  ): Promise<Answer> {
    const id = crypto.randomUUID()
    return new Promise((resolve) => {
      const end = (answer: Answer) => {
        if (!waiting.delete(id)) return
        clearTimeout(timer)
        resolve(answer)
      }
      const timer = setTimeout(() => end(none), limit)
      waiting.set(id, { line, end })
      if (send(line, frame(id)) === 0) end(none)
    })
  }

  async function askHome(thread: string): Promise<ThreadHomeAnswer> {
    const line = lineOfThread(thread)
    const none = { home: null }
    if (line === null || !line.features.includes(RUNNER_FEATURES.threadHome)) {
      return none
    }
    const frame = (id: string) => ({ type: "home.ask" as const, id, thread })
    return ask(line, homes, frame, none, HOME_ASK_MS)
  }

  async function askNewThread(runner: string): Promise<NewThreadAnswer> {
    const line = lines.get(runner)
    const none = { facts: null }
    if (
      line === undefined ||
      line.closed ||
      !line.features.includes(RUNNER_FEATURES.threadNew)
    ) {
      return none
    }
    return ask(line, news, newAsk, none, NEW_ASK_MS)
  }

  /** The line is gone, and its answers with it. */
  function endAsks(line: Line): void {
    for (const home of homes.values()) {
      if (home.line === line) home.end({ home: null })
    }
    for (const one of news.values()) {
      if (one.line === line) one.end({ facts: null })
    }
    for (const draft of drafts.values()) {
      if (draft.line === line) draft.end(noDraft("away"))
    }
  }

  const mailbox = createHubMailbox({
    db,
    line: {
      isReady,
      unknownCommands: (runner) => lines.get(runner)?.unknownCommands ?? [],
      sendCommand,
    },
    bus,
    log,
  })

  /**
   * Sends each runner that can read GitHub events its list, where it differs
   * from the last one of the line (event triggers spec 5.13). One read runs at
   * a time, so an older list never goes out after a newer one.
   */
  async function sendTriggers(): Promise<void> {
    triggersChanged = true
    if (readsTriggers) return
    readsTriggers = true
    while (triggersChanged) {
      triggersChanged = false
      const readers = [...lines.values()].filter(
        (line) =>
          !line.closed &&
          line.features.includes(RUNNER_FEATURES.triggersGithub),
      )
      if (readers.length === 0) continue
      try {
        const triggers = await readEventTriggers(db)
        for (const line of readers) {
          const github = gitHubTriggerList(
            triggers.get(line.runner ?? "") ?? [],
          )
          const text = JSON.stringify(github)
          if (text === line.triggers) continue
          line.triggers = text
          send(line, { type: "triggers", github })
        }
      } catch (error) {
        log(`the event triggers could not be read: ${String(error)}`)
        // A lost list would keep a new automation silent until the next
        // change. The runner connects again, and gets the list then.
        for (const line of readers) closeLine(line, LINE_CLOSE_INTERNAL)
      }
    }
    readsTriggers = false
  }

  /**
   * The line of a runner opened or closed, so its event automations show
   * another state (event triggers spec 5.11). The open apps read them again.
   */
  async function tellApps(runner: string): Promise<void> {
    if (stopping) return
    try {
      const automations = await listEventAutomations(db, runner)
      if (automations.length > 0) publishAutomationChange()
    } catch (error) {
      log(`the automations of ${runner} could not be read: ${String(error)}`)
    }
  }

  const endTriggers = subscribeAutomationChanges(() => void sendTriggers())

  function logOnce(line: Line, cause: string, message: string): void {
    if (line.logged.has(cause) || line.logged.size >= LOGGED_CAUSES_MAX) return
    line.logged.add(cause)
    const who = line.runner ?? "a runner"
    log(`${who}: ${message}`)
    if (line.logged.size === LOGGED_CAUSES_MAX) {
      log(`${who}: logs no more causes on this line.`)
    }
  }

  function stopHelloTimer(line: Line): void {
    if (line.helloTimer === null) return
    clearTimeout(line.helloTimer)
    line.helloTimer = null
  }

  function send(line: Line, frame: HubFrame): number {
    if (line.closed || line.socket === null) return 0
    return line.socket.send(JSON.stringify(frame))
  }

  function closeLine(line: Line, close: LineClose): void {
    if (line.closed) return
    line.closed = true
    endAsks(line)
    line.socket?.close(close.code, close.reason)
  }

  function ready(runner: string): void {
    for (const listener of readyListeners) {
      try {
        listener(runner)
      } catch (error) {
        log(`a ready listener failed: ${String(error)}`)
      }
    }
  }

  function lineOfThread(thread: string): Line | null {
    const owner = owners.get(thread)
    const line = owner === undefined ? undefined : lines.get(owner)
    return line === undefined || line.closed ? null : line
  }

  async function heard(line: Line, runner: string): Promise<void> {
    const at = now()
    if (at.getTime() - line.heardAt < HEARD_WRITE_INTERVAL_MS) return
    line.heardAt = at.getTime()
    await heardRunner(db, runner, at)
    // The guard wrote the last use at the upgrade only. A line that stays up
    // for the idle limit would else leave a credential that the next
    // connect refuses (sign-in spec 5.2).
    await refreshCredentialUse(db, line.credential.id, at)
  }

  async function hello(line: Line, frame: LineHello): Promise<void> {
    const verdict = await check(line.credential, frame)
    if (line.closed) return
    if (!verdict.ok) {
      closeLine(line, verdict.close)
      return
    }
    const version = pickVersion(helloVersions(frame), versions)
    if (version === null) {
      closeLine(line, LINE_CLOSE.versionRunner)
      return
    }
    const hub = await hubIdOf()
    if (line.closed) return
    const at = now()
    // `hub_runners.name` is a text column, which refuses U+0000.
    const name = Array.from(frame.name.replaceAll("\u0000", ""))
      .slice(0, RUNNER_NAME_MAX_LENGTH)
      .join("")
    // The hello passed its checks, so the timer stops before the write. A
    // timer that fired during the write would leave a runner row for a line
    // that never got its `welcome`.
    stopHelloTimer(line)
    const changed = await openRunner(
      db,
      { id: frame.runner, name, version, features: featuresOf(frame) },
      at,
    )
    // A line that cleared the removal mark changes the owner of each copy.
    for (const thread of changed) bus.publish(thread)
    if (line.closed) return
    const old = lines.get(frame.runner)
    if (old !== undefined && old !== line) closeLine(old, LINE_CLOSE.replaced)
    line.unknownCommands = unknownCommandsOf(frame.features)
    line.features = featuresOf(frame)
    lines.set(frame.runner, line)
    line.runner = frame.runner
    // The list streams send each copy of the runner again with
    // `owner.open: true`, after the map holds the line (issue 13).
    bus.publishLine(frame.runner)
    line.heardAt = at.getTime()
    send(line, {
      type: "welcome",
      version,
      hub,
      features: Object.values(HUB_FEATURES),
    })
    // The waiting commands go before the hub reads the next frame of the
    // line, as its `index` (spec 5.8, item 4).
    await mailbox.opened(frame.runner)
    if (line.closed) return
    ready(frame.runner)
    // The join can take a while: the `index` and `ping` of the line do not
    // wait for it. It logs its own errors.
    void sendMissingFiles(line, frame.runner)
    void sendTriggers()
    void tellApps(frame.runner)
  }

  /**
   * The files that the copies of the runner name and that the hub lacks
   * (spec 5.10, issue 18). The sender of the runner hears only an `ack`, so
   * a thread that the hub copied before it, or a batch whose `ack` the line
   * lost, leaves files that no `ack` names again. A file that the hub holds
   * is not in the list, so it does not cross the network again. A failed
   * read leaves the line open: the next line lists them.
   */
  async function sendMissingFiles(line: Line, runner: string): Promise<void> {
    let ids: string[]
    try {
      ids = await missingRunnerFiles(db, runner)
    } catch (error) {
      log(`the files that the hub lacks could not be read: ${String(error)}`)
      return
    }
    for (let at = 0; at < ids.length && !line.closed; at += MAX_FILES_IDS) {
      send(line, { type: "files", ids: ids.slice(at, at + MAX_FILES_IDS) })
    }
  }

  async function index(
    line: Line,
    runner: string,
    threads: readonly IndexThread[],
  ): Promise<void> {
    const taken: IndexThread[] = []
    // The threads that have not changed since the last line need no
    // transaction each (the reconnect of a runner with many threads), and
    // the threads that the hub holds no row of take theirs in one (the
    // first sync into a fresh hub).
    const read = await readUnchangedIndex(db, runner, threads)
    if (line.closed) return
    const added = await copyNewIndex(db, runner, read.absent)
    if (line.closed) return
    for (const item of threads) {
      const result =
        read.unchanged.get(item.thread) ??
        added.get(item.thread) ??
        (await copyIndex(db, runner, item))
      if (line.closed) return
      if (result.kind === "refused") {
        logOnce(
          line,
          `index:${item.thread}:${result.reason.code}`,
          result.reason.message,
        )
        continue
      }
      owners.set(item.thread, runner)
      taken.push(item)
      bus.publish(item.thread)
      for (const reply of result.reply) send(line, reply)
    }
    // The larger seen mark wins (protocol spec 5.16). The `index` carries
    // the mark of the runner: the hub keeps it where it is larger, with no
    // limit by its copy, and sends its own where that is larger.
    const marks = await readSeenMarks(
      db,
      taken.map((item) => item.thread),
    )
    if (line.closed) return
    // The marks to take of the threads that the index names once, in one
    // transaction. A thread named twice takes its marks one at a time.
    const named = new Map<string, number>()
    for (const item of taken) {
      named.set(item.thread, (named.get(item.thread) ?? 0) + 1)
    }
    const seens = await takeRunnerSeens(
      db,
      runner,
      taken.flatMap((item) => {
        const theirs = item.summary.seenSeq ?? 0
        return named.get(item.thread) === 1 &&
          theirs > (marks.get(item.thread) ?? 0)
          ? [{ thread: item.thread, seq: theirs }]
          : []
      }),
    )
    if (line.closed) return
    for (const item of taken) {
      const theirs = item.summary.seenSeq ?? 0
      let held = marks.get(item.thread) ?? 0
      if (theirs > held) {
        const taken =
          seens.get(item.thread) ??
          (await takeRunnerSeen(db, runner, item.thread, theirs))
        if (line.closed) return
        // A refused mark is skipped. The other threads of the index go on.
        if (taken.kind === "refused") {
          logOnce(
            line,
            `seen:${item.thread}:${taken.reason.code}`,
            taken.reason.message,
          )
        } else {
          held = taken.seq
          bus.publish(item.thread)
        }
      }
      if (held > theirs) {
        send(line, { type: "seen", thread: item.thread, seq: held })
      }
      // A new line of the runner: each thread that an app watches now.
      if (watchers.has(item.thread)) {
        send(line, { type: "watch", thread: item.thread, watched: true })
      }
    }
  }

  function live(line: Line, runner: string, frame: LiveFrame): void {
    if (owners.get(frame.thread) !== runner) {
      logOnce(
        line,
        `live:${frame.thread}`,
        "a live frame of a thread that it does not own.",
      )
      return
    }
    for (const listener of watchers.get(frame.thread) ?? []) {
      try {
        listener(frame)
      } catch (error) {
        log(`a watch listener failed: ${String(error)}`)
      }
    }
  }

  async function frame(
    line: Line,
    runner: string,
    each: Exclude<RunnerFrame, RunFrame>,
  ): Promise<void> {
    switch (each.type) {
      case "index":
        await index(line, runner, each.threads)
        return
      case "gone": {
        const result = await copyGone(db, runner, each.thread, now())
        if (result.kind === "refused") {
          logOnce(
            line,
            `gone:${each.thread}:${result.reason.code}`,
            result.reason.message,
          )
          return
        }
        // A later frame of the thread is of a thread that the runner no
        // longer owns, until an `index` takes it again.
        owners.delete(each.thread)
        bus.publish(each.thread)
        return
      }
      case "delta":
      case "snapshot":
        live(line, runner, each)
        return
      case "seen": {
        if (owners.get(each.thread) !== runner) {
          logOnce(
            line,
            `seen:${each.thread}`,
            "a seen mark of a thread that it does not own.",
          )
          return
        }
        const taken = await takeRunnerSeen(db, runner, each.thread, each.seq)
        if (taken.kind === "refused") {
          logOnce(
            line,
            `seen:${each.thread}:${taken.reason.code}`,
            taken.reason.message,
          )
          return
        }
        bus.publish(each.thread)
        // The hub holds a larger mark: the runner keeps the larger one too.
        if (taken.seq > each.seq) {
          send(line, { type: "seen", thread: each.thread, seq: taken.seq })
        }
        return
      }
      case "machine":
        // The schema is loose, so a runner can add fields. The hub keeps a
        // small frame only.
        if (frameBytes(each) > MACHINE_MAX_BYTES) {
          logOnce(
            line,
            "machine:size",
            `skips a machine frame over ${MACHINE_MAX_BYTES} bytes.`,
          )
          return
        }
        await storeMachine(db, runner, each, now())
        return
      case "receipt":
        // Only a command of this runner settles (spec 5.8).
        await mailbox.receipt(
          runner,
          each.thread,
          each.receipt,
          line.credential.id,
        )
        return
      case "draft.answer": {
        const draft = drafts.get(each.id)
        // Nobody waits for it, or it answers a question to another runner.
        if (draft?.line !== line) return
        const answer = automationDraftAnswerSchema.safeParse(each.answer)
        draft.end(answer.success ? answer.data : noDraft("failed"))
        return
      }
      case "home.answer": {
        const home = homes.get(each.id)
        if (home?.line !== line) return
        const answer = threadHomeAnswerSchema.safeParse(each.answer)
        home.end(answer.success ? answer.data : { home: null })
        return
      }
      case "new.answer": {
        const one = news.get(each.id)
        if (one?.line !== line) return
        const answer = newThreadAnswerSchema.safeParse(each.answer)
        one.end(answer.success ? answer.data : { facts: null })
        return
      }
      case "icons":
        await marks.offered(line, each)
        return
      case "icon":
        if (!(await marks.received(line, each))) {
          logOnce(
            line,
            "icon",
            "sent an icon that it did not offer or that is no small SVG.",
          )
        }
        return
      default:
        // Only a second `hello` is left: one `hello` for each line.
        closeLine(line, LINE_CLOSE.frameInvalid)
        return
    }
  }

  /**
   * Follows a run of `entries`, `state`, `ping` and `pong` frames in one
   * transaction (`copyFrames`), then sends the replies and the `pong`
   * frames in the order of the frames. A `pong` tells the runner that the
   * hub read each frame before its `ping`, so it goes after the commit and
   * after the write of the last use (`heard`).
   */
  async function copyRun(
    line: Line,
    runner: string,
    run: readonly RunFrame[],
  ): Promise<void> {
    const copies = run.filter(
      (each): each is CopyFrame =>
        each.type === "entries" || each.type === "state",
    )
    const results =
      copies.length === 0 ? [] : await copyFrames(db, runner, copies)
    if (line.closed) return
    await heard(line, runner)
    if (line.closed) return
    let at = 0
    for (const each of run) {
      if (each.type === "ping") {
        send(line, { type: "pong" })
        continue
      }
      if (each.type === "pong") continue
      const result = results[at]
      at += 1
      if (result === undefined) continue
      if (result.kind === "refused") {
        logOnce(
          line,
          `${each.type}:${each.thread}:${result.reason.code}`,
          result.reason.message,
        )
        continue
      }
      if (result.kind === "followed") {
        if (result.added > 0 || result.dropped) bus.publish(each.thread)
        for (const reply of result.reply) send(line, reply)
      } else if (result.kind === "stored") {
        bus.publish(each.thread)
      } else if (result.kind === "no_list") {
        // A `want` from 0 makes the runner send the state again, whole. The
        // entries that come again are equal, so the copy ignores them.
        send(line, { type: "want", thread: each.thread, seq: 0 })
      }
    }
  }

  /**
   * Reads the frames that wait in the inbox, in order. A run of frames that
   * `copyRun` takes goes in one transaction: a runner with many threads
   * sends an `entries` and a `state` frame for each, and its window keeps
   * up to `LINE_WINDOW` of them waiting here. A run holds at most
   * `COPY_RUN_MAX_FRAMES`.
   */
  async function drain(line: Line): Promise<void> {
    const texts = line.inbox.splice(0)
    let left = texts.length
    let run: RunFrame[] = []
    const done = (count: number) => {
      line.waiting -= count
      left -= count
    }
    const flush = async (runner: string) => {
      if (run.length === 0) return
      const each = run
      run = []
      if (!line.closed) await copyRun(line, runner, each)
      done(each.length)
    }
    try {
      for (const text of texts) {
        const runner = line.runner
        if (line.closed) {
          done(1)
          continue
        }
        if (runner === null) {
          await readHello(line, text)
          done(1)
          continue
        }
        const parsed = readFrame(runnerFrameSchema, parseText(text))
        if (parsed.kind === "frame" && isRunFrame(parsed.frame)) {
          run.push(parsed.frame)
          if (run.length >= COPY_RUN_MAX_FRAMES) await flush(runner)
          continue
        }
        await flush(runner)
        if (!line.closed) await act(line, runner, parsed)
        done(1)
      }
      const runner = line.runner
      if (runner !== null) await flush(runner)
    } finally {
      line.waiting -= left
    }
  }

  async function act(
    line: Line,
    runner: string,
    parsed: FrameRead<RunnerFrame>,
  ): Promise<void> {
    if (parsed.kind === "invalid") {
      closeLine(line, LINE_CLOSE.frameInvalid)
      return
    }
    if (parsed.kind === "unknown") {
      // A frame of a newer runner (protocol rule 7).
      logOnce(
        line,
        `type:${parsed.type}`,
        `skips frames of type ${parsed.type}.`,
      )
      return
    }
    if (isRunFrame(parsed.frame)) {
      await copyRun(line, runner, [parsed.frame])
      return
    }
    await frame(line, runner, parsed.frame)
    if (!line.closed) await heard(line, runner)
  }

  // Before `welcome`, only `hello` (spec 5.2). The hub reads the frames in
  // order, so a frame that the runner sent right after its `hello` comes
  // after the `welcome` of that `hello`.
  async function readHello(line: Line, text: string): Promise<void> {
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      closeLine(line, LINE_CLOSE.frameInvalid)
      return
    }
    const first = lineHelloSchema.safeParse(value)
    if (first.success) {
      await hello(line, first.data)
    } else {
      closeLine(line, LINE_CLOSE.frameInvalid)
    }
  }

  const websocket: Bun.WebSocketHandler<Line> = {
    maxPayloadLength: LINE_MAX_PAYLOAD_BYTES,
    idleTimeout: LINE_IDLE_TIMEOUT_S,
    open(socket) {
      const line = socket.data
      line.socket = socket
      sockets.add(line)
      line.leave = connections(line.credential.id, () =>
        closeLine(line, LINE_CLOSE.signinRequired),
      )
      // A socket with no `welcome` is not in `lines`, so a new line does not
      // replace it. The timer stops one credential from holding many.
      line.helloTimer = setTimeout(() => {
        line.helloTimer = null
        if (line.runner === null) closeLine(line, LINE_CLOSE_HELLO_TIMEOUT)
      }, LINE_HELLO_TIMEOUT_MS)
    },
    message(socket, message) {
      const line = socket.data
      if (line.closed) return
      // Each frame is one text message. No binary message (spec 5.2).
      if (typeof message !== "string") {
        closeLine(line, LINE_CLOSE.frameInvalid)
        return
      }
      if (line.waiting >= LINE_MAX_WAITING_FRAMES) {
        closeLine(line, LINE_CLOSE_BUSY)
        return
      }
      line.waiting += 1
      line.inbox.push(message)
      // A read that waits in the chain takes this frame too.
      if (line.inbox.length > 1) return
      line.chain = line.chain
        .then(() => drain(line))
        .catch((error: unknown) => {
          log(`a frame failed: ${String(error)}`)
          closeLine(line, LINE_CLOSE_INTERNAL)
        })
    },
    drain(socket) {
      const line = socket.data
      if (!line.held || line.runner === null) return
      line.held = false
      mailbox.kick(line.runner)
      ready(line.runner)
    },
    close(socket) {
      const line = socket.data
      line.closed = true
      endAsks(line)
      marks.left(line)
      stopHelloTimer(line)
      sockets.delete(line)
      line.leave()
      if (line.runner !== null && lines.get(line.runner) === line) {
        lines.delete(line.runner)
        // A line that a newer one replaced drops nothing: the open of the
        // newer line dropped its sends already.
        mailbox.closed(line.runner)
        // The list streams send each copy again with `owner.open: false`
        // (issue 13), after the row holds the mark for the streams that
        // come back with a cursor.
        const runner = line.runner
        void tellApps(runner)
        void markLineChange(db, runner)
          .catch((error: unknown) => {
            log(`the line mark of ${runner} failed: ${String(error)}`)
          })
          .finally(() => bus.publishLine(runner))
      }
      if (sockets.size === 0) closedAll?.()
    },
  }

  const route: Route = {
    method: "GET",
    path: LINE_PATH,
    runnerPath: true,
    handler: ({ request, server, credential }) => {
      // The guard lets only a runner credential reach this path.
      if (credential === null) {
        throw new HttpError(
          401,
          "unauthorized",
          "This path takes a runner credential.",
        )
      }
      if (stopping) {
        throw new HttpError(503, "unavailable", "The hub is stopping.")
      }
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        throw new HttpError(
          400,
          "bad_request",
          "This path takes a WebSocket upgrade.",
        )
      }
      const line: Line = {
        credential,
        socket: null,
        runner: null,
        closed: false,
        unknownCommands: [],
        features: [],
        triggers: null,
        chain: Promise.resolve(),
        inbox: [],
        waiting: 0,
        helloTimer: null,
        held: false,
        heardAt: 0,
        logged: new Set(),
        want(repository) {
          send(line, { type: "icon.want", repository })
        },
        leave: () => {},
      }
      if (!server.upgrade(request, { data: line })) {
        throw new HttpError(400, "bad_request", "The WebSocket upgrade failed.")
      }
      // Bun sends the 101 of the upgrade and drops this answer.
      return new Response(null)
    },
  }

  return {
    routes: [route],
    websocket,
    watch(thread, listener) {
      let set = watchers.get(thread)
      if (set === undefined) {
        set = new Set()
        watchers.set(thread, set)
      }
      const listeners = set
      const first = listeners.size === 0
      listeners.add(listener)
      const line = lineOfThread(thread)
      if (line !== null) {
        // The runner sends the `snapshot` of an open step only when a watch
        // starts. So a later stream starts the watch again: without it, a
        // stream that joins in the middle of a step never gets the words
        // before it. The snapshot replaces the text of the other streams.
        if (!first) send(line, { type: "watch", thread, watched: false })
        send(line, { type: "watch", thread, watched: true })
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return
        if (watchers.get(thread) === listeners) watchers.delete(thread)
        const line = lineOfThread(thread)
        if (line !== null) send(line, { type: "watch", thread, watched: false })
      }
    },
    isWatched(thread) {
      return watchers.has(thread)
    },
    sendSeen(thread, seq) {
      const line = lineOfThread(thread)
      if (line !== null) send(line, { type: "seen", thread, seq })
    },
    sendCommand,
    askDraft,
    askHome,
    askNewThread,
    marks,
    onReady(listener) {
      readyListeners.add(listener)
      return () => readyListeners.delete(listener)
    },
    isOpen(runner) {
      const line = lines.get(runner)
      return line !== undefined && !line.closed
    },
    isReady,
    versions,
    bus,
    mailbox,
    async close() {
      stopping = true
      endTriggers()
      // Ends each wait of a command route at once.
      const quiet = mailbox.close()
      if (sockets.size > 0) {
        const done = new Promise<void>((resolve) => {
          closedAll = resolve
        })
        for (const line of sockets) closeLine(line, LINE_CLOSE_RESTART)
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          done,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, CLOSE_WAIT_MS)
          }),
        ])
        clearTimeout(timer)
      }
      await quiet
    },
  }
}
