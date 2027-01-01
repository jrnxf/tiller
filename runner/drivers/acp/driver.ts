// The ACP driver (more drivers spec, section 5.3). It runs the command of
// one ACP agent and speaks ACP v1 to it through `@agentclientprotocol/sdk`.
// One process serves the turns of a thread, in a process group of its own.
// It ends 2m after the last turn when the agent can load a session, and 30m
// after when it cannot: such an agent loses its context with its process.
//
// ACP v1 has no message into a running prompt, so `steer` rejects and the
// thread queues the message (`can.send.whileBusy: "queue"`).
import * as acp from "@agentclientprotocol/sdk"
import { runnerLineId } from "@jrnxf/tiller/chat/protocol"
import { spawn, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { isAbsolute } from "node:path"
import { Readable, Writable } from "node:stream"

import { redactedSink, tokenRedactor } from "../../mcp/redact"
import {
  AskRefused,
  type ApprovalReply,
  type Driver,
  type DriverChoice,
  type DriverData,
  type DriverSink,
  type ToolServerAccess,
} from "../../queue/types"
import {
  findOwnerTool,
  refusedReason,
  scriptCommand,
  shownPath,
  trustedFile,
} from "../../system/tools"
import { cleanChoices } from "../../thread/choices"
import { servedTools } from "../../tools/tool"
import { agentCallSink } from "../agent-calls"
import { endProcessGroup, killGroup } from "../claude/process"
import { liveOutputSink } from "../live-output"
import { scrubSecrets } from "../scrub"
import { approvalAsk, offeredAs, shownTitle } from "./asks"
import {
  countParts,
  makeAcpMap,
  noTokens,
  onlyTitle,
  sameCall,
  saidMore,
  type MapOut,
  type SaidCall,
} from "./map"

import type {
  Draft,
  ResultEvent,
  TokenCounts,
} from "@jrnxf/tiller/chat/protocol"

import type { ThreadSettings } from "../../thread/host"

/** The values of T3 Code (spec section 2.5). */
const defaultIdleMs = 120_000
const defaultIdleNoLoadMs = 1_800_000
const defaultStopGraceMs = 5_000
const defaultStartupMs = 60_000
/** The end of the stderr of the agent that a failure shows. */
const stderrKeep = 4096

/** The JSON-RPC code of an ACP agent that needs a sign-in. */
const authRequired = -32_000

/**
 * The command line of an ACP agent, before its own args. Its program must be
 * in a trusted folder, whether the owner gives a bare name (found on the
 * `PATH` by `findOwnerTool`) or an absolute path. A relative path is
 * refused: it would resolve against the thread folder, which the agent
 * writes. A script runs through its interpreter (`scriptCommand`). When none
 * is found, it throws, with the reason.
 */
export function agentCommand(
  command: string,
  path: string | undefined,
): string[] {
  const name = command.trim()
  if (name === "") throw new Error("The command of this agent is empty.")
  if (isAbsolute(name)) {
    // The real path that passed the check is the one to read and run, so a
    // link that an agent swaps after the check does not change what runs.
    const file = trustedFile(name)
    if (file === null) {
      throw new Error(
        existsSync(name)
          ? `The command ${shownPath(name)} is in a folder that the runner does not trust, such as your home folder, a temp folder or its data folder, or other users can write the file, so the runner does not run it. Install it in a folder such as /usr/local/bin or /opt/homebrew/bin, outside your home folder and the temp folders, that you or root own and that other users cannot write, nor any folder above it, as a file that other users cannot write.`
          : `The command ${name} was not found.`,
      )
    }
    return scriptCommand(file, path)
  }
  if (name.includes("/")) {
    throw new Error(
      `The command ${name} is a relative path. Give an absolute path or a name on the PATH.`,
    )
  }
  const found = findOwnerTool(name, path)
  if (found === null) {
    throw new Error(
      refusedReason(
        `The command \`${name}\``,
        "or give the full path of its command there",
      ),
    )
  }
  return scriptCommand(found, path)
}

/** The command of one ACP agent, as the owner names it (spec section 7.2). */
export type AcpAgent = {
  /** The name that the owner reads, as "Gemini CLI". */
  name: string
  command: string
  args?: readonly string[]
  env?: Readonly<Record<string, string>>
}

/** The picks of a thread. The empty value takes the default of the agent. */
export type AcpOptions = { model: string; mode: string }

export function acpThreadOptions({
  model,
  permissionMode,
}: ThreadSettings): AcpOptions {
  return { model, mode: permissionMode }
}

/**
 * The saved data of an ACP thread. The lists of the last session go with
 * it, so the session frame shows them again after a restart.
 */
export type AcpData = {
  /** Empty after the start of a fresh session that gave no id yet. */
  sessionId: string
  nextStep: number
  /**
   * The folder that the session started in. An agent keeps its sessions by
   * folder, so a resume needs the same one. Absent in data saved before
   * runner issue 24.
   */
  cwd?: string
  modes?: DriverChoice[]
  models?: DriverChoice[]
}

/** How a turn starts: in the session as it is, in a new one, or as a resume. */
type How = "go on" | "fresh" | "resume"

function isChoices(value: unknown): value is DriverChoice[] {
  return (
    Array.isArray(value) &&
    value.every(
      (one: unknown) =>
        typeof one === "object" &&
        one !== null &&
        typeof (one as DriverChoice).value === "string" &&
        typeof (one as DriverChoice).label === "string",
    )
  )
}

export function isAcpData(data: DriverData): data is AcpData {
  return (
    typeof data["sessionId"] === "string" &&
    typeof data["nextStep"] === "number" &&
    (data["cwd"] === undefined || typeof data["cwd"] === "string") &&
    (data["modes"] === undefined || isChoices(data["modes"])) &&
    (data["models"] === undefined || isChoices(data["models"]))
  )
}

/** The timers of the driver. A test passes a fake clock. */
export type Timers = {
  set(run: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export type AcpDriverOptions = {
  sink: DriverSink
  agent: AcpAgent
  /** The place of the thread. */
  cwd: string
  /**
   * Runs before each start of the agent process, such as the call that makes
   * `cwd`. A throw ends the turn with its cause.
   */
  beforeStart?: () => void
  /** The picks of the thread, read at the start of each turn. */
  options: () => AcpOptions
  /** The saved data of the thread, for a driver made after a restart. */
  data?: AcpData
  /** The folder of the shell records (`runner/drivers/claude/process.ts`). */
  records?: string
  /**
   * The tool server of the runner, with the token of this thread (tools for
   * threads spec, section 5.4). Each `session/new` and `session/load` gives
   * it to the agent in `mcpServers`.
   */
  threadTools?: ToolServerAccess
  /**
   * The stdio bridge for an agent that takes no HTTP MCP server: the runner
   * binary with the argument `mcp-bridge`. The URL and the token go in its
   * `env`, never in its arguments, which `ps` shows.
   */
  bridge?: { command: string; args: readonly string[] }
  now?: () => number
  timers?: Timers
  /** The idle time of an agent that can load a session. */
  idleMs?: number
  /** The idle time of an agent that cannot. */
  idleNoLoadMs?: number
  stopGraceMs?: number
  startupMs?: number
  log?: (line: string) => void
  /**
   * Gets the mode and the model lists of each session, for the provider
   * list of the agent (spec 5.7).
   */
  onSession?: (lists: { modes: DriverChoice[]; models: DriverChoice[] }) => void
}

/** How the agent takes a pick: a session mode, or a config option. */
type Setter = { via: "mode" } | { via: "config"; id: string }

/** A value that the driver set, and the value of the agent before it. */
type Pick = { value: string; before: string | null }

type Proc = {
  child: ChildProcess
  connection: acp.ClientConnection
  pid: number
  /** When it started, on the wall clock, for the end of its group. */
  since: number
  sessionId: string | null
  canLoad: boolean
  /** The agent takes an HTTP MCP server (`mcpCapabilities.http`). */
  http: boolean
  /** What the agent says to do for a sign-in. */
  signIn: string
  /** The mode and the model that the agent holds. */
  held: { mode: string | null; model: string | null }
  /** The last turn that used it. */
  owner: string
  gone: boolean
  /** Resolves when the driver handled the exit. */
  handled: Promise<void>
  /** The last bytes of its stderr, for a failure text. Never logged. */
  stderr: () => string
}

/** A permission request that waits for the owner. */
type Asking = {
  /** The call as the agent describes it now. */
  now: SaidCall
  /** Closes the card, which shows the call as it was. */
  changed: () => void
  /** Answers the request `cancelled`, as a stop does. */
  cancel: () => void
  cancelled: boolean
}

type Turn = {
  id: string
  options: AcpOptions
  stopped: boolean
  finished: boolean
  proc: Proc | null
  /** True while `session/prompt` waits for its answer. */
  prompting: boolean
  /** The permission requests that wait for the owner. */
  asking: Set<Asking>
  /** The lines of the requests that the runner denied, each once. */
  denied: Set<string>
  stopTimer: unknown
  done: ReturnType<typeof Promise.withResolvers<void>>
}

function errorResult(
  subtype: string,
  error: string,
  usage: TokenCounts = noTokens(),
  terminalReason: string | null = null,
  stopReason: string | null = null,
): ResultEvent {
  return {
    type: "result",
    status: "error",
    subtype,
    stopReason,
    terminalReason,
    totalCostUsd: null,
    costIsEstimate: true,
    usage,
    text: null,
    structuredOutput: null,
    errors: [error],
  }
}

const stoppedEnd = (usage?: TokenCounts) =>
  errorResult(
    "error_during_execution",
    "The turn was stopped.",
    usage,
    "aborted_streaming",
  )

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function noAttachments(message: Draft) {
  if ((message.attachments?.length ?? 0) > 0) {
    throw new Error(
      "The ACP driver sends no attachments yet (thread protocol 5.9).",
    )
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : 0

/** The token counts of a `PromptResponse.usage`, an unstable ACP field. */
function usageOf(response: unknown): TokenCounts | null {
  const usage = isRecord(response) ? response["usage"] : undefined
  if (!isRecord(usage)) return null
  return {
    inputTokens: count(usage["inputTokens"]),
    outputTokens: count(usage["outputTokens"]),
    cacheReadTokens: count(usage["cachedReadTokens"]),
    cacheCreationTokens: count(usage["cachedWriteTokens"]),
    thinkingTokens: count(usage["thoughtTokens"]),
  }
}

/** What the agent says that a mode does. `cleanChoices` cleans it. */
function lineOf({ description }: { description?: string | null }) {
  return description ? { line: description } : {}
}

function selectValues(
  option: acp.SessionConfigOption,
  from: Parameters<typeof cleanChoices>[1],
): DriverChoice[] {
  if (option.type !== "select") return []
  return cleanChoices(
    option.options
      .flatMap((one) => ("group" in one ? one.options : [one]))
      .map((one) => ({
        value: one.value,
        label: one.name,
        // Only the list of modes shows what a choice does.
        ...(from.list === "mode" ? lineOf(one) : {}),
      })),
    from,
  )
}

const defaultChoice: DriverChoice = { value: "", label: "Default" }

/**
 * The option of the agent that an answer of the owner names. Approve takes
 * only an allow-once option: the card shows Approve and Deny, so the owner
 * never sees a permanent rule, and Approve never makes one.
 */
function chosen(
  reply: ApprovalReply,
  options: readonly acp.PermissionOption[],
): string | null {
  const { answer } = reply
  if (typeof answer === "object") {
    return offeredAs(answer.option, options)?.optionId ?? null
  }
  const kinds =
    answer === "approve" ? ["allow_once"] : ["reject_once", "reject_always"]
  for (const kind of kinds) {
    const one = options.find((option) => option.kind === kind)
    if (one !== undefined) return one.optionId
  }
  return null
}

/** True when an answer of the owner lets the call run. */
function allows(
  { answer }: ApprovalReply,
  options: readonly acp.PermissionOption[],
): boolean {
  if (typeof answer === "string") return answer === "approve"
  return offeredAs(answer.option, options)?.kind.startsWith("allow") === true
}

/**
 * The most cards of one permission request. An agent that changes the call
 * again and again would else fill the thread with cards.
 */
const CARDS_MAX = 5

/** Why an answer of the owner names no option of the agent. */
function unmatched(reply: ApprovalReply) {
  const { answer } = reply
  if (typeof answer === "object") return `no option ${answer.option}`
  return answer === "approve" ? "no allow-once option" : "no reject option"
}

/** Why the runner denies a request with only a title, for the owner. */
const NO_DETAILS = "The agent sent no details"

/**
 * How long a request with only a title waits for the details of its call.
 * OpenCode asks for a skill or a to-do list with an empty input, and sends
 * the input in the next message, before it has an answer.
 */
const LATE_DETAILS_MS = 250

/** Why the runner refuses a request with one id for two answers. */
const ONE_ID = "The agent gave two answers the same id"

/** The most titles of denied requests that a turn names, each on a line. */
const DENIED_LINES_MAX = 10

/**
 * The same for the agent. A permission answer holds only an option, with no
 * text, so this goes after the next message of the owner. It names no title:
 * the words of the agent must not come back as words of the owner.
 */
const NO_DETAILS_NOTE =
  "[Note from the app, not from the user] In the last turn, the app denied one or more of your permission requests by itself, and the user did not see them: each had only a title. If you still need the action, ask again, with the command, the path, the input or the change in the request."

/**
 * A reject-once option lets the turn go on, where cancelled would end it.
 * Reject-always would deny the next calls of the tool too, so the runner
 * never picks it by itself.
 */
function rejected(
  options: readonly acp.PermissionOption[],
): acp.RequestPermissionResponse {
  const once = options.find((one) => one.kind === "reject_once")
  return once === undefined
    ? cancelled
    : { outcome: { outcome: "selected", optionId: once.optionId } }
}

const cancelled: acp.RequestPermissionResponse = {
  outcome: { outcome: "cancelled" },
}

export function makeAcpDriver(
  config: AcpDriverOptions,
): Driver & { dispose(): Promise<void> } {
  const { agent } = config
  // The MCP config of the agent holds the token, and an agent can echo it,
  // so each value and each log line of the driver drops it first.
  const redact = tokenRedactor(config.threadTools)
  const now = config.now ?? Date.now
  const timers = config.timers ?? realTimers
  // The lines of the runner go to `ownSink`, all of the agent to `sink`.
  const ownSink = liveOutputSink(
    redactedSink(config.sink, config.threadTools),
    timers,
    agent.env,
  )
  const sink = agentCallSink(ownSink)
  const idleMs = config.idleMs ?? defaultIdleMs
  const idleNoLoadMs = config.idleNoLoadMs ?? defaultIdleNoLoadMs
  const stopGraceMs = config.stopGraceMs ?? defaultStopGraceMs
  const startupMs = config.startupMs ?? defaultStartupMs
  const write = config.log ?? ((line: string) => console.warn(line))
  const log = (line: string) => write(redact(line))

  let sessionId: string | null = config.data?.sessionId || null
  const map = makeAcpMap({
    now,
    nextStep: config.data?.nextStep ?? 1,
    log,
  })
  // The lists of the last session (spec section 5.7).
  let modes: DriverChoice[] = cleanChoices(config.data?.modes ?? [], {
    agent: agent.name,
    list: "mode",
  })
  let models: DriverChoice[] = cleanChoices(config.data?.models ?? [], {
    agent: agent.name,
    list: "model",
  })
  let toldLists: string | null = null
  let modeSetter: Setter | null = null
  let modelSetter: Setter | null = null
  // The picks that the driver set in the session, each with the value of
  // the agent before it. "Default" undoes only these: a value that the
  // agent switched to by itself stays.
  const set: Record<"mode" | "model", Pick | null> = { mode: null, model: null }
  // The cost of the session so far, from `usage_update`.
  let sessionCost: number | null = null
  let proc: Proc | null = null
  let live: Turn | null = null
  const turns = new Map<string, Turn>()
  // Makes the id of each line for the owner unique, as the Codex driver does.
  let notices = 0
  // The runner denied a request with only a title, and the agent does not
  // know why yet.
  let owesNote = false
  let last: Promise<void> = Promise.resolve()
  let idle: unknown = null
  let disposed = false
  const said = new Set<string>()

  function once(line: string) {
    if (said.has(line)) return
    said.add(line)
    log(line)
  }

  function save() {
    if (sessionId !== null) saveAs(sessionId)
  }

  function saveAs(sessionId: string) {
    // Only a change of the lists goes on: `save` runs a few times a turn.
    const lists = JSON.stringify([modes, models])
    if (lists !== toldLists) {
      toldLists = lists
      config.onSession?.({ modes, models })
    }
    sink.saved({
      sessionId,
      nextStep: map.nextStep(),
      cwd: config.cwd,
      ...(modes.length > 0 ? { modes } : {}),
      ...(models.length > 0 ? { models } : {}),
    })
  }

  function emit(turn: Turn, out: readonly MapOut[], to = sink) {
    for (const one of out) {
      if (one.kind === "event") to.event(turn.id, one.event)
      else to.live(turn.id, one.delta)
    }
  }

  function cancelIdle() {
    if (idle !== null) timers.clear(idle)
    idle = null
  }

  function scheduleIdle() {
    cancelIdle()
    const kept = proc
    if (kept === null || disposed) return
    idle = timers.set(
      () => {
        idle = null
        if (live === null && proc === kept) void close(kept)
      },
      kept.canLoad ? idleMs : idleNoLoadMs,
    )
  }

  function close(p: Proc) {
    if (!p.gone) {
      p.connection.close()
      p.child.stdin?.end()
      if (p.pid > 1) killGroup(p.pid)
    }
    return p.handled
  }

  function finish(turn: Turn, result: ResultEvent) {
    if (turn.finished) return
    turn.finished = true
    timers.clear(turn.stopTimer)
    turns.delete(turn.id)
    if (live === turn) live = null
    sink.ended(turn.id, { result })
    turn.done.resolve()
    if (live === null && proc !== null && !proc.gone) scheduleIdle()
  }

  // The turn that runs in the process, if any.
  function turnOn(p: Proc): Turn | null {
    return live !== null && live.proc === p && !live.finished ? live : null
  }

  // The mode and the model lists of a session, and what the agent holds. An
  // agent with config options of the category `mode` uses them in place of
  // its session modes, as the ACP docs ask of a client.
  function readSession(
    p: Proc,
    session: {
      modes?: acp.SessionModeState | null
      configOptions?: acp.SessionConfigOption[] | null
    },
  ) {
    const options = session.configOptions ?? null
    if (options !== null) {
      const mode = options.find((one) => one.category === "mode")
      const model = options.find((one) => one.category === "model")
      if (mode !== undefined && mode.type === "select") {
        modeSetter = { via: "config", id: mode.id }
        modes = selectValues(mode, { agent: agent.name, list: "mode" })
        p.held.mode = mode.currentValue
      }
      if (model !== undefined && model.type === "select") {
        modelSetter = { via: "config", id: model.id }
        models = selectValues(model, { agent: agent.name, list: "model" })
        p.held.model = model.currentValue
      }
    }
    if (modeSetter?.via !== "config" && session.modes) {
      modeSetter = { via: "mode" }
      modes = cleanChoices(
        session.modes.availableModes.map((one) => ({
          value: one.id,
          label: one.name,
          ...lineOf(one),
        })),
        { agent: agent.name, list: "mode" },
      )
      p.held.mode = session.modes.currentModeId
    }
  }

  function onUpdate(p: Proc, params: acp.SessionNotification) {
    if (params.sessionId !== p.sessionId) return
    const update = params.update
    if (
      update.sessionUpdate === "current_mode_update" &&
      modeSetter?.via === "mode"
    ) {
      p.held.mode = update.currentModeId
    }
    if (update.sessionUpdate === "config_option_update") {
      readSession(p, { configOptions: update.configOptions })
    }
    if (update.sessionUpdate === "usage_update") {
      // A patch: null clears the cost, and a missing field keeps it.
      if (update.cost === null) sessionCost = null
      else if (update.cost?.currency === "USD") {
        sessionCost = count(update.cost.amount)
      }
      return
    }
    // The commands of the agent, for the slash menu. Not an event: the map
    // skips it (more drivers spec 5.4).
    if (update.sessionUpdate === "available_commands_update") {
      sink.commands(
        update.availableCommands.map((command) => {
          const hint = command.input?.hint.trim() ?? ""
          return {
            name: command.name,
            description: command.description,
            ...(hint === "" ? {} : { hint }),
            source: "agent" as const,
          }
        }),
      )
      return
    }
    // The title that the agent gives its session. It can come after the turn.
    if (update.sessionUpdate === "session_info_update") {
      if (typeof update.title === "string") sink.titled(update.title)
      return
    }
    // `session/load` replays the history of the session as updates: only
    // the updates of a prompt belong to a turn.
    const turn = turnOn(p)
    if (turn === null || !turn.prompting) return
    if (
      update.sessionUpdate === "tool_call" ||
      update.sessionUpdate === "tool_call_update"
    ) {
      follow(turn, update)
    }
    emit(turn, map.update(update))
  }

  // A message about a call whose card is open. The card goes when the call is
  // no longer the one that it shows: Approve must allow only what it showed.
  function follow(turn: Turn, call: acp.ToolCall | acp.ToolCallUpdate) {
    for (const asking of turn.asking) {
      if (asking.now.call.toolCallId !== call.toolCallId) continue
      const next = saidMore(asking.now, call)
      if (sameCall(asking.now, next)) continue
      asking.now = next
      asking.changed()
    }
  }

  /**
   * The answer of the owner to the call as it is at the answer. A call that
   * changed meanwhile gets a new card, also after an Approve of the old one.
   */
  async function answerOf(
    turn: Turn,
    step: number | null,
    asking: Asking,
    options: acp.PermissionOption[],
    stopped: Promise<null>,
  ): Promise<ApprovalReply | null> {
    for (let cards = 1; cards <= CARDS_MAX; cards += 1) {
      const shown = asking.now
      const stale = new AbortController()
      const changed = Promise.withResolvers<"changed">()
      asking.changed = () => {
        changed.resolve("changed")
        stale.abort()
      }
      const ask = approvalAsk(agent.name, { step, ...shown }, options)
      const answer = sink.approval(turn.id, ask, stale.signal)
      const reply = await Promise.race([answer, changed.promise, stopped])
      // The host rejects the card that closes.
      answer.catch(() => undefined)
      if (asking.cancelled || turn.finished) {
        // A stop closes each card by itself.
        if (!turn.stopped) stale.abort()
        return null
      }
      if (reply !== "changed") {
        // A deny of the old card still denies the call.
        if (reply === null || asking.now === shown || !allows(reply, options)) {
          return reply
        }
      }
      emit(turn, map.askAgain(shown.call.toolCallId))
    }
    throw new AskRefused(
      `The runner denied this call: it changed ${CARDS_MAX} times while it waited for an answer.`,
    )
  }

  // Waits for the details of a call that has only a title. It stops at the
  // first detail, when the request is cancelled, or when the time is over.
  async function lateDetails(asking: Asking, stopped: Promise<null>) {
    const over = Promise.withResolvers<null>()
    asking.changed = () => {
      if (!onlyTitle(asking.now)) over.resolve(null)
    }
    const timer = timers.set(() => over.resolve(null), LATE_DETAILS_MS)
    await Promise.race([over.promise, stopped])
    timers.clear(timer)
  }

  // The line of a request that the runner denies with no card. An agent that
  // sends it again and again gets the same answer, and the turn shows one line
  // for each title. New titles without end share the last line.
  function sayDenied(turn: Turn, said: SaidCall, reason: string) {
    log(`runner: denied a request of ${agent.name}: ${reason}`)
    const more = turn.denied.size >= DENIED_LINES_MAX
    const title = more ? "more requests" : shownTitle(said)
    const line = `${title} · ${reason}`
    if (turn.denied.has(line)) return
    turn.denied.add(line)
    sink.event(turn.id, { type: "approval.refused", title, reason })
  }

  // The text of the owner, and the note that the agent did not get yet. A
  // command, such as `/clear`, can take each block as its argument, so the
  // note waits for the next message.
  function promptOf(text: string): acp.ContentBlock[] {
    const blocks: acp.ContentBlock[] = [{ type: "text", text }]
    if (!owesNote || /^\s*[/$]/.test(text)) return blocks
    owesNote = false
    return [...blocks, { type: "text", text: `\n\n${NO_DETAILS_NOTE}` }]
  }

  async function onPermission(
    p: Proc,
    params: acp.RequestPermissionRequest,
  ): Promise<acp.RequestPermissionResponse> {
    const turn = turnOn(p)
    if (turn === null || turn.stopped || params.sessionId !== p.sessionId) {
      return cancelled
    }
    const call = params.toolCall
    // An answer has the id of one request. The older request of this call
    // would take the Approve of a card that shows the newer one.
    for (const older of turn.asking) {
      if (older.now.call.toolCallId === call.toolCallId) older.cancel()
    }
    // The request is older than each update that comes in the wait, so the
    // call is never read from it again.
    const stop = Promise.withResolvers<null>()
    const asking: Asking = {
      now: map.said(call),
      changed: () => undefined,
      cancelled: false,
      cancel: () => {
        asking.cancelled = true
        stop.resolve(null)
      },
    }
    // An answer is only an id, so one id for two answers can allow the call
    // where the owner or the runner denies it.
    const ids = new Set(params.options.map((one) => one.optionId))
    if (ids.size < params.options.length) {
      sayDenied(turn, asking.now, ONE_ID)
      return cancelled
    }
    turn.asking.add(asking)
    try {
      if (onlyTitle(asking.now)) {
        await lateDetails(asking, stop.promise)
        if (asking.cancelled || turn.finished) return cancelled
        if (onlyTitle(asking.now)) {
          sayDenied(turn, asking.now, NO_DETAILS)
          owesNote = true
          return rejected(params.options)
        }
      }
      const { out, step } = map.ask(asking.now)
      emit(turn, out)
      const reply = await answerOf(
        turn,
        step,
        asking,
        params.options,
        stop.promise,
      )
      if (reply === null) return cancelled
      const optionId = chosen(reply, params.options)
      if (optionId === null) {
        log(
          `runner: ${agent.name} offered ${unmatched(reply)}, so the permission request answers cancelled`,
        )
        return cancelled
      }
      return { outcome: { outcome: "selected", optionId } }
    } catch (error) {
      // The approval closed with no answer. A refused ask never reached the
      // owner: the turn goes on, and a line tells the owner why.
      if (error instanceof AskRefused) {
        log(`runner: ${error.message}`)
        if (!turn.finished) {
          notices += 1
          emit(
            turn,
            map.notice(
              agent.name,
              runnerLineId(turn.id, call.toolCallId, notices),
              error.message,
            ),
            ownSink,
          )
        }
        return rejected(params.options)
      }
      return cancelled
    } finally {
      turn.asking.delete(asking)
    }
  }

  async function exited(p: Proc) {
    p.gone = true
    if (proc === p) {
      proc = null
      cancelIdle()
    }
    const at = Date.now()
    const left = await endProcessGroup(p.pid, {
      since: p.since,
      until: at,
      ...(config.records === undefined ? {} : { records: config.records }),
    }).catch(() => [p.pid])
    sink.exited(p.owner, p.pid, { at, gone: left.length === 0 })
    const turn = turnOn(p)
    if (turn === null) return
    emit(turn, map.close(turn.stopped ? "stopped" : "error"))
    save()
    finish(
      turn,
      turn.stopped
        ? stoppedEnd()
        : errorResult(
            "error_during_execution",
            withStderr(p, `${agent.name} exited during the turn.`),
          ),
    )
  }

  // The message of a failed request. An auth error names the sign-in of
  // the agent (spec section 5.3).
  function failure(p: Proc | null, method: string, error: unknown) {
    if (error instanceof acp.RequestError) {
      if (error.code === authRequired) {
        return `${agent.name} needs a sign-in. ${p?.signIn ?? ""}`.trim()
      }
      return scrub(`${agent.name} failed ${method}: ${error.message}`)
    }
    return scrub(messageOf(error))
  }

  // The error text of the agent can repeat a key or the thread token, as
  // its stderr can.
  function scrub(text: string) {
    return redact(scrubSecrets(text, process.env, agent.env))
  }

  // The servers of the tools for threads (tools for threads spec, section
  // 5.4): HTTP when the agent takes it, else the stdio bridge.
  function mcpServers(p: Proc): acp.McpServer[] {
    const tools = config.threadTools
    if (tools === undefined) return []
    const value = `Bearer ${tools.token}`
    if (p.http) {
      return servedTools(tools).map(({ name, url }) => ({
        type: "http",
        name,
        url,
        headers: [{ name: "Authorization", value }],
      }))
    }
    const bridge = config.bridge
    if (bridge === undefined) {
      once(
        `runner: ${agent.name} takes no HTTP MCP server and the runner has no bridge, so it gets no thread tools`,
      )
      return []
    }
    return servedTools(tools).map(({ name, url }) => ({
      name,
      command: bridge.command,
      args: [...bridge.args],
      env: [
        { name: "TILLER_MCP_URL", value: url },
        { name: "TILLER_MCP_TOKEN", value: tools.token },
      ],
    }))
  }

  // A failure text with the end of the stderr of the agent.
  function withStderr(p: Proc, text: string) {
    const tail = p.stderr()
    return scrub(
      tail === ""
        ? text
        : `${text}\n${agent.name} stderr (last 4 KB):\n${tail}`,
    )
  }

  async function call<T>(p: Proc, method: string, run: () => Promise<T>) {
    try {
      return await run()
    } catch (error) {
      throw new Error(failure(p, method, error), { cause: error })
    }
  }

  function startProcess(turn: Turn, argv: string[]): Proc {
    const env = { ...process.env, ...agent.env }
    const [command = "", ...head] = argv
    const child = spawn(command, [...head, ...(agent.args ?? [])], {
      cwd: config.cwd,
      env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    })
    let stderr = Buffer.alloc(0)
    let cut = false
    child.stderr?.on("data", (data: Buffer) => {
      const joined = Buffer.concat([stderr, data])
      cut ||= joined.length > stderrKeep
      stderr = joined.subarray(Math.max(0, joined.length - stderrKeep))
    })
    // The cut can split a key, and the scrub knows only whole keys, so the
    // part line before the first newline goes.
    const tail = () => {
      const text = stderr.toString("utf8")
      if (!cut) return text.trim()
      const newline = text.indexOf("\n")
      return newline === -1 ? "" : text.slice(newline + 1).trim()
    }
    const gone = new Promise<void>((resolve) => {
      child.once("exit", () => {
        if (child.pid !== undefined && child.pid > 1) killGroup(child.pid)
      })
      child.once("close", () => resolve())
      child.once("error", () => resolve())
    })
    const { stdin, stdout } = child
    if (child.pid === undefined || stdin === null || stdout === null) {
      throw Object.assign(new Error("no process"), { gone })
    }
    // A write after the exit fails here, not in the stream.
    stdin.on("error", () => undefined)
    let p: Proc | null = null
    const client = acp
      .client()
      .onNotification("session/update", ({ params }) => {
        if (p !== null) onUpdate(p, params)
      })
      .onRequest("session/request_permission", ({ params }) =>
        p === null ? cancelled : onPermission(p, params),
      )
    const stream = acp.ndJsonStream(
      Writable.toWeb(stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(stdout) as ReadableStream<Uint8Array>,
    )
    const connection = client.connect({
      ...stream,
      readable: stream.readable.pipeThrough(
        new TransformStream({
          transform(message, controller) {
            countParts(message)
            controller.enqueue(message)
          },
        }),
      ),
    })
    const started: Proc = {
      child,
      connection,
      pid: child.pid,
      since: Date.now(),
      sessionId: null,
      canLoad: false,
      http: false,
      signIn: `Sign in to ${agent.name} in a terminal.`,
      held: { mode: null, model: null },
      owner: turn.id,
      gone: false,
      handled: Promise.resolve(),
      stderr: tail,
    }
    p = started
    started.handled = gone.then(() => {
      connection.close()
      return exited(started)
    })
    return started
  }

  // The process of the thread and its session, started when there is none.
  async function ensure(turn: Turn): Promise<Proc> {
    const kept = proc
    if (kept !== null) {
      if (!kept.gone && !kept.connection.signal.aborted) return kept
      // Its connection closed before its exit: wait until the driver has
      // handled the exit, so it ends no turn of the new process.
      await close(kept)
    }
    // A refused command says why, as the check of the agent does.
    let argv: string[]
    try {
      config.beforeStart?.()
      argv = agentCommand(agent.command, { ...process.env, ...agent.env }.PATH)
    } catch (error) {
      throw new Error(`${agent.name} did not start: ${messageOf(error)}`, {
        cause: error,
      })
    }
    let started: Proc
    try {
      started = startProcess(turn, argv)
    } catch (error) {
      await (error as { gone?: Promise<void> }).gone
      throw new Error(
        `${agent.name} did not start. Run \`${agent.command}\` in a terminal.`,
        { cause: error },
      )
    }
    proc = started
    sink.process(turn.id, started.pid)
    const startup = timers.set(() => void close(started), startupMs)
    const { agent: peer } = started.connection
    try {
      const init = await call(started, "initialize", () =>
        peer.request("initialize", {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: "tiller", version: "1" },
        }),
      )
      if (init.protocolVersion !== 1) {
        throw new Error(
          `${agent.name} speaks ACP version ${init.protocolVersion}, and the runner speaks only version 1.`,
        )
      }
      started.canLoad = init.agentCapabilities?.loadSession === true
      started.http = init.agentCapabilities?.mcpCapabilities?.http === true
      const method = init.authMethods?.[0]
      if (method !== undefined) {
        started.signIn = scrub(method.description ?? method.name)
      }
      const known = sessionId
      if (known !== null && started.canLoad) {
        const loaded = await call(started, "session/load", () =>
          peer.request("session/load", {
            sessionId: known,
            cwd: config.cwd,
            mcpServers: mcpServers(started),
          }),
        )
        started.sessionId = known
        readSession(started, loaded)
      } else {
        if (known !== null) {
          log(
            `runner: ${agent.name} cannot load a session, so the thread starts a new one`,
          )
        }
        const opened = await call(started, "session/new", () =>
          peer.request("session/new", {
            cwd: config.cwd,
            mcpServers: mcpServers(started),
          }),
        )
        started.sessionId = opened.sessionId
        // A new session holds no pick of the driver and no cost yet.
        set.mode = null
        set.model = null
        sessionCost = null
        readSession(started, opened)
      }
      sessionId = started.sessionId
      save()
      return started
    } catch (error) {
      // The exit handled, the stderr is whole.
      await close(started)
      throw new Error(withStderr(started, messageOf(error)), { cause: error })
    } finally {
      timers.clear(startup)
    }
  }

  // Sets a pick that differs from what the agent holds. The empty value
  // ("Default") undoes the value that the driver set, if the agent still
  // holds it, and keeps any other value of the agent.
  async function pick(
    p: Proc,
    what: "mode" | "model",
    value: string,
    setter: Setter | null,
    choices: readonly DriverChoice[],
  ) {
    const held = p.held[what]
    // The agent switched away from the pick of the driver by itself.
    const mine = set[what]
    if (mine !== null && mine.value !== held) set[what] = null
    const isDefault =
      value === "" ||
      (choices.length > 0 && !choices.some((one) => one.value === value))
    const want = isDefault ? (set[what]?.before ?? null) : value
    if (want === null || want === held) {
      if (isDefault) set[what] = null
      return
    }
    if (setter === null) {
      once(`runner: ${agent.name} takes no ${what} pick, so it keeps its own`)
      return
    }
    const id = p.sessionId ?? ""
    const { agent: peer } = p.connection
    if (setter.via === "mode") {
      await call(p, "session/set_mode", () =>
        peer.request("session/set_mode", { sessionId: id, modeId: want }),
      )
    } else {
      const answer = await call(p, "session/set_config_option", () =>
        peer.request("session/set_config_option", {
          sessionId: id,
          configId: setter.id,
          value: want,
        }),
      )
      readSession(p, answer)
    }
    p.held[what] = want
    set[what] = isDefault
      ? null
      : { value: want, before: set[what]?.before ?? held }
  }

  function result(turn: Turn, stopReason: string, usage: TokenCounts) {
    const text = map.text()
    if (stopReason === "end_turn") {
      const success: ResultEvent = {
        type: "result",
        status: "success",
        subtype: "success",
        stopReason,
        terminalReason: "completed",
        totalCostUsd: sessionCost,
        costIsEstimate: true,
        usage,
        text,
        structuredOutput: null,
        errors: [],
      }
      // The answer came before the agent read the stop.
      return turn.stopped ? { ...stoppedEnd(usage), text } : success
    }
    if (stopReason === "cancelled") {
      return turn.stopped
        ? stoppedEnd(usage)
        : errorResult(
            "error_during_execution",
            `${agent.name} cancelled the turn.`,
            usage,
            null,
            stopReason,
          )
    }
    // A Map, so a reason such as `constructor` finds no inherited key.
    const reasons = new Map([
      ["max_tokens", `${agent.name} reached its token limit.`],
      [
        "max_turn_requests",
        `${agent.name} reached its limit of model requests.`,
      ],
      ["refusal", `${agent.name} refused the turn.`],
    ])
    // The agent names an unknown stop reason, so it goes through the scrub
    // in every field.
    const reason = reasons.has(stopReason) ? stopReason : scrub(stopReason)
    return {
      ...errorResult(
        reason,
        reasons.get(reason) ?? `${agent.name} ended the turn: ${reason}.`,
        usage,
        null,
        reason,
      ),
      totalCostUsd: sessionCost,
      text,
    }
  }

  // A process holds one session, so a fresh one needs a new process. The
  // save makes a turn after a restart start no older session.
  async function leaveSession() {
    if (proc !== null) await close(proc)
    sessionId = null
    owesNote = false
    saveAs("")
  }

  async function run(turn: Turn, text: string, how: How) {
    const resumed = how === "resume"
    try {
      if (how === "fresh") await leaveSession()
      if (turn.stopped) return finish(turn, stoppedEnd())
      const known = sessionId
      const p = await ensure(turn)
      turn.proc = p
      p.owner = turn.id
      // A stop during the start of the process sends no prompt.
      if (turn.stopped) return finish(turn, stoppedEnd())
      map.reset()
      if (!resumed) {
        sink.event(turn.id, {
          type: "run.start",
          model: turn.options.model || (p.held.model ?? ""),
          tools: [],
          sessionId: p.sessionId ?? "",
          resumed: known !== null && known === p.sessionId,
        })
      }
      await pick(p, "mode", turn.options.mode, modeSetter, modes)
      await pick(p, "model", turn.options.model, modelSetter, models)
      if (turn.stopped) return finish(turn, stoppedEnd())
      turn.prompting = true
      const answer = await call(p, "session/prompt", () =>
        p.connection.agent.request("session/prompt", {
          sessionId: p.sessionId ?? "",
          prompt: promptOf(text),
        }),
      )
      turn.prompting = false
      if (turn.finished) return
      const usage = usageOf(answer)
      const ending = answer.stopReason === "end_turn" ? "done" : "stopped"
      emit(turn, map.close(turn.stopped ? "stopped" : ending))
      if (usage !== null) emit(turn, map.usage(usage))
      save()
      finish(turn, result(turn, answer.stopReason, usage ?? noTokens()))
    } catch (error) {
      turn.prompting = false
      // A process that went away ends the turn in `exited`.
      const p = turn.proc
      if (p !== null && p.connection.signal.aborted) await p.handled
      if (!turn.finished) {
        // A stop during a slow `initialize` or `session/new` closes the
        // process, and the start fails: the turn ends as a stop.
        emit(turn, map.close(turn.stopped ? "stopped" : "error"))
        finish(
          turn,
          turn.stopped
            ? stoppedEnd()
            : errorResult("driver_error", scrub(messageOf(error))),
        )
      }
    }
  }

  // It throws before it changes any state, so a rejected request did nothing.
  function begin(id: string, message: Draft, how: How) {
    noAttachments(message)
    if (disposed) throw new Error("The ACP driver is closed.")
    if (turns.has(id)) throw new Error(`The turn ${id} exists already.`)
    if (live !== null) throw new Error(`The turn ${live.id} still runs.`)
    const turn: Turn = {
      id,
      options: { ...config.options() },
      stopped: false,
      finished: false,
      proc: null,
      prompting: false,
      asking: new Set(),
      denied: new Set(),
      stopTimer: null,
      done: Promise.withResolvers<void>(),
    }
    turns.set(id, turn)
    live = turn
    cancelIdle()
    last = last.then(() => run(turn, message.text, how))
  }

  return {
    get modes() {
      return {
        modes: [defaultChoice, ...modes],
        default: "",
        // No ranks: an ACP mode reads as the widest (tools for threads).
        ranks: {},
      }
    },
    agent: agent.name,
    get models() {
      return [defaultChoice, ...models]
    },
    async start(turn, message, setup) {
      begin(turn, message, setup?.session === "fresh" ? "fresh" : "go on")
    },
    async resume(turn, data, note) {
      if (!isAcpData(data) || data.sessionId === "") {
        throw new Error("The saved data names no ACP session.")
      }
      if (live !== null) throw new Error(`The turn ${live.id} still runs.`)
      if (proc === null) sessionId = data.sessionId
      begin(turn, { id: turn, text: note }, "resume")
    },
    async steer(id) {
      throw new Error(
        `The turn ${id} takes no more input: ACP v1 has no message into a running prompt.`,
      )
    },
    // It resolves when the turn has ended. The process stays for the next
    // turn (spec section 5.6), unless the agent did not stop in time.
    async stop(id) {
      const turn = turns.get(id)
      if (turn === undefined) return
      if (!turn.stopped) {
        turn.stopped = true
        for (const asking of turn.asking) asking.cancel()
        const p = turn.proc
        if (turn.prompting && p !== null && !p.gone) {
          p.connection.agent
            .notify("session/cancel", { sessionId: p.sessionId ?? "" })
            .catch(() => undefined)
        }
        turn.stopTimer = timers.set(() => {
          const kept = turn.proc ?? proc
          if (!turn.finished && kept !== null) void close(kept)
        }, stopGraceMs)
      }
      await turn.done.promise
    },
    // The kept process and its MCP servers end now, not at the idle time:
    // the thread host calls this when the owner takes a trust mark back
    // (runner spec 5.11), at a delete and at a stop of the runner. The next
    // turn starts a new process.
    async endTasks() {
      cancelIdle()
      const p = proc
      if (p !== null) await close(p)
    },
    async dispose() {
      disposed = true
      cancelIdle()
      const p = proc
      if (p !== null) await close(p)
    },
  }
}
