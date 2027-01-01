// The Claude driver (runner spec 5.3, runner issue 03). It runs the turns of
// a thread through query() of the Agent SDK in streaming input mode: the
// prompt is an input that stays open, so a steer reaches the live turn as a
// user message with priority "next". A stop calls Query.interrupt(), and
// resolves when the turn has ended.
//
// The turn ends at the final result of the query: one with no queued turn,
// as Claude Code ends a turn at its result. The driver gives the result
// through `ended`, and no result through `event`, so a turn has one result
// in the log. Then the driver closes the input, and Claude Code exits. While
// a task in the background lives (a shell, a monitor, a subagent of
// background_tasks_changed), the input stays open instead, and the next
// message goes into the same process: the task lives across turns, as in
// Claude Code (runner spec 5.13, runner issue 15). It ends by itself, or at
// `endTasks`, which the thread host calls at a delete and at a stop of the
// runner. A new query waits for the end of the one before, so two Claude
// Code processes never write one session.
//
// Claude Code starts a turn of its own when a task ends. At its first model
// call, the driver gives it a turn of the thread, a task turn, through
// `begin` of the sink: its steps, approvals and result belong to that turn
// (runner spec 5.13, runner issue 16). A message of the owner that starts a
// turn before the queue took the task turn takes its steps. A background
// subagent keeps the turn open: its steps belong to the turn, and the turn
// ends at the first final result after the last one ended. A user message
// that Claude Code has not taken into a turn yet keeps the turn open too:
// the driver asks Claude Code to read back each user message as it takes it
// (`--replay-user-messages`), and a result before that read-back is the
// result of a turn without it. The count of queued turns misses such a
// message: a steer that came as the answer ended, and a prompt that came as
// a notice turn ran, each gave a result with no queued turn (measured on
// claude 2.1.332, recordings steer-late and notice-prompt).
//
// Its mapper has no costWeight, so each weight is 0: the cost of a thread on
// the Mac belongs to the limits of a subscription, which the drivers spec
// owns.
//
// When steers start queued turns in Claude Code, the driver keeps only the
// last result, so its usage and cost cover only the last of those turns.
//
// The files of a draft come with a copy of each one (runner spec 5.9). An
// image that fits the API goes as a block, and each other file as a line
// with the path of its copy (`./input.ts`). The folder of the copies is in
// `additionalDirectories`, so the agent reads a copy in each mode. A draft
// whose files have no copy rejects, so the log never shows a file that the
// agent never saw.

import {
  type AccountInfo,
  query as sdkQuery,
  type CanUseTool,
  type EffortLevel,
  type HookCallback,
  type McpHttpServerConfig,
  type Options,
  type PermissionMode,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKTaskNotificationMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk"
import {
  claudeModeNames,
  EXIT_PLAN_TOOL,
  isStored,
  KEEP_PLANNING_DENY,
  OWNER_PLAN_DENY,
  questionItemsSchema,
  type ApprovalGrant,
  type ApprovalOption,
  type JsonObject,
  type QuestionItem,
  type ResultEvent,
  type StoredEvent,
  type StoredEventBody,
  type ThreadTask,
} from "@jrnxf/tiller/chat/protocol"
import {
  createEventMapper,
  initialMapperState,
  type UserContent,
} from "@jrnxf/tiller/chat/server"
import { randomUUID, type UUID } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs"
import { resolve as resolvePath } from "node:path"
import { z } from "zod"

import { runsPushHook } from "../../github/hooks"
import {
  accountKey,
  claudeWindow,
  planLimits,
  type AgentLimits,
} from "../../limits"
import { redactedSink } from "../../mcp/redact"
import { AskRefused, stoppedResult } from "../../queue/types"
import { unwritableCall, writable } from "../../thread/cut"
import { callerRank } from "../../tools/modes"
import { servedTools, TOOL_SERVERS } from "../../tools/tool"
import { agentCallSink } from "../agent-calls"
import {
  grantLabel,
  grantName,
  grantReach,
  pushPlace,
  realFolder,
} from "../grant"
import { liveOutputSink, realTimers } from "../live-output"
import { hideSecrets, scrubSecrets, secretForms, secretsOf } from "../scrub"
import { short, textOf } from "../shown"
import { claudeCard } from "./asks"
import { claudeModelOptions, claudeModes, isClaudeMode } from "./choices"
import { makeCommandList } from "./commands"
import {
  claudeDefault,
  claudeModelChoices,
  defaultKey,
  defaultModelName,
  modelRowOf,
  reportDefaultModel,
} from "./default-model"
import { dropCopy, forkBefore } from "./fork"
import { makeInput, readMessageOf, userContent, type Input } from "./input"
import { denyLaterRun, readCheckoutDeny } from "./later-run"
import { makeLiveLines, type LiveLines } from "./live-lines"
import {
  endProcessGroup,
  killGroup,
  spawnInGroup,
  type SpawnedGroup,
} from "./process"
import { globAbove, rulePath } from "./rule-path"
import {
  FOLDERLESS_SANDBOX,
  sandboxCause,
  sandboxUnavailable,
} from "./sandbox-check"
import { quietExpectedShadow, toolRule } from "./shadow-warning"
import { readTaskOutput } from "./task-output"

import type {
  ApprovalAsk,
  ApprovalReply,
  DriverData,
  DriverDraft,
  DriverSink,
  Driver,
  QuestionAnswer,
  TaskEndFacts,
  TasksEnded,
  ToolServerAccess,
} from "../../queue/types"
import type { ThreadSettings } from "../../thread/host"

/** The options of a thread that reach each query. */
export type ClaudeThreadOptions = {
  model?: string
  effort?: EffortLevel
  /** The mode that the owner set. With none, Claude decides (runner rule 5). */
  mode?: PermissionMode
}

/** Read the host settings anew for each SDK query, including a resume. */
export function claudeThreadOptions({
  model,
  permissionMode,
  effort,
}: ThreadSettings): ClaudeThreadOptions {
  const level = claudeModelOptions
    .find((m) => m.value === model)
    ?.efforts.find((value) => value === effort)
  return {
    ...(model === "" ? {} : { model }),
    ...(isClaudeMode(permissionMode) ? { mode: permissionMode } : {}),
    ...(level === undefined ? {} : { effort: level }),
  }
}

/** What the driver saves to resume the thread. */
export type ClaudeData = {
  /** Empty after the start of a fresh session that gave no id yet. */
  sessionId: string
  /** The number of the next step, so the steps of a thread do not repeat. */
  nextStep: number
  /**
   * The session ran a model that the owner picked. A resume that names no
   * model goes on with that model, so it must name the default by itself.
   */
  ownModel?: true
}

export type ClaudeDriverOptions = {
  sink: DriverSink
  /** The folder of the thread. */
  cwd: string
  /**
   * The main checkout of the worktree that `cwd` is in (runner spec 5.12).
   * The hooks, the permissions and the `.mcp.json` of the session come from
   * it, not from the branch that the worktree has checked out. None for a
   * folder in no worktree of the runner.
   */
  projectConfigRoot?: string
  /**
   * Loads the project and local settings of the folder: its hooks, its MCP
   * servers and its permission rules. False for a thread with no folder,
   * which runs in its own folder with no trust mark (runner spec 5.11), and
   * for a folder whose mark the owner took back. Read at each query start.
   */
  projectSettings: () => boolean
  /**
   * The folder the thread belongs to. A thread with no folder runs in its
   * own folder, and its commands are not commands of a repository.
   */
  folder?: string
  /**
   * The thread has no folder, so `cwd` is its own empty folder
   * (`./thread-home.ts`). Each query then turns on the sandbox of Claude
   * Code for each Bash command, with no way out of it, and refuses each
   * write of a file tool outside `cwd` and the copies, in every mode (runner
   * issue 29, case 2). Where the sandbox cannot start, the turn fails.
   */
  folderless?: boolean
  /** The sandbox of a thread with no folder could not start. */
  onNoSandbox?: () => void
  /** Read at the start of each query, so a changed option reaches the next turn. */
  options: () => ClaudeThreadOptions
  /**
   * The mode that the owner set last. The setting can hold a plan mode
   * that the agent took by itself, so only this tells them apart.
   */
  ownerMode?: () => string
  /**
   * False while an automation or another agent started the turn and the
   * owner did not steer it, so no owner waits for an answer.
   */
  ownerAsks?: () => boolean
  /** The saved data of the thread, from the store. */
  data?: ClaudeData
  /** The query of the SDK. The tests pass a fake that plays recordings. */
  query?: typeof sdkQuery
  pathToClaudeCodeExecutable?: string
  /**
   * The data folder of the runner. Each query denies the agent a write in
   * it (runner spec 5.9), so a thread in home, or in a place folder above
   * the data folder, cannot change its store, its copies or the runner binary.
   * Required, so a driver without the rule does not type-check.
   */
  dataFolder: string
  /** The real path of `dataFolder` that the runner read at its start. */
  realDataFolder?: string
  /**
   * Runs before each query. The runner puts back a CLI copy that another
   * runner of this user removed (`runner/drivers/claude/extract.ts`).
   */
  beforeQuery?: () => Promise<void>
  /** Milliseconds. The tests pass a fake clock. */
  now?: () => number
  /** The timers of the live output. The tests pass their own. */
  timers?: typeof realTimers
  /**
   * How long a stopped turn may take to end before the driver aborts the
   * query, which kills the process group.
   */
  stopGraceMs?: number
  /**
   * How long the process may run after its input closed or its stream
   * ended before the driver kills its group.
   */
  exitGraceMs?: number
  /**
   * How long the driver waits, after a result with no queued turn, for
   * Claude Code to read back a message it sent. Then the turn fails and
   * names the message that got no answer.
   */
  readBackGraceMs?: number
  /**
   * The folder of the shell records (`./process.ts`). The runner core gives
   * a folder in its data folder.
   */
  records?: string
  /**
   * The tool server of the runner, with the token of this thread (tools for
   * threads spec, section 5.4). Each query gives it to Claude Code over
   * stdin, never on the command line.
   */
  threadTools?: ToolServerAccess
  /**
   * The folder of the copies of the files of the thread (runner spec 5.9).
   * Each query passes it in `additionalDirectories`, so the agent reads a
   * copy in each permission mode, also one that a steer brings.
   */
  files?: string
}

type Mapper = ReturnType<typeof createEventMapper>

/** Why a new process ends the live query: a `tasks.ended` with no tasks. */
type EndCause = Omit<TasksEnded, "tasks">

/** A user message of a turn: the prompt, a resume note or a steer. */
type Message = { id: string; content: string | UserContent }

const isUuid = (id: string): id is UUID => z.uuid().safeParse(id).success

const isDefaultCommand = (content: Message["content"] | undefined): boolean =>
  typeof content === "string" && /^\s*\/model\s+default\s*$/i.test(content)

/** A turn of the thread, in the query that runs it. */
type Turn = {
  id: string
  live: Live
  /**
   * The uuid of the message that started the turn. A task turn has no
   * message: its uuid is one that no read-back holds.
   */
  prompt: UUID
  /**
   * The messages of a task turn until the queue took it (`begin` of the
   * sink), or null. A message of the owner that starts a turn first takes
   * them, and the task turn is gone.
   */
  waiting: SDKMessage[] | null
  /** Resolves when the queue took the task turn or not. */
  taken: Promise<void>
  take: () => void
  stopped: boolean
  finished: boolean
  /** SDK uuid to draft id for each message Claude Code has yet to read. */
  unread: Map<string, string>
  /** The abort of a stop that takes too long. */
  grace: ReturnType<typeof setTimeout> | undefined
  /** The wait for the read-back of a message after a final result. */
  readTimer: ReturnType<typeof setTimeout> | undefined
  /** The step of each tool call, for the step of an approval. */
  steps: Map<string, number>
  /** The calls that Claude Code began before their input came. */
  began: Set<string>
  /** The calls with their input that Claude Code did not begin yet. */
  asked: Set<string>
  /** A mapper of its own, made when its query takes its message. */
  mapper: Mapper | null
  /** The last result of the turn. */
  result: ResultEvent | null
  /** The last result counts no queued turn. */
  final: boolean
  /** Claude Code ended while a subagent worked in the background. */
  lostAgents: boolean
  /** The query gave the result of a prompt of the turn. */
  answered: boolean
  /** A model call of the main agent came since the last result. */
  called: boolean
  /** The owner sent `/model default`, and no result came since. */
  toDefault: boolean
  /**
   * Resolves when the message of the turn went into the live query, or null
   * when it went at once. It waits for the tools of the turn, and a steer
   * goes after it.
   */
  sent: Promise<void> | null
  /** Resolves when the turn ended. */
  ended: Promise<void>
  end: () => void
}

/**
 * One query() of the SDK: one Claude Code process. It runs one turn, and
 * more while a task in the background lives (runner spec 5.13).
 */
type Live = {
  /** The turn that started the query: the sink names its process by it. */
  first: string
  /** The options that the query runs with now. */
  options: ClaudeThreadOptions
  /** The query started in the mode bypassPermissions, with its flag. */
  bypass: boolean
  /**
   * Set while the next init frame names the model of the default of the
   * folder: the `defaultKey` from the start of the query.
   */
  asksDefault: string | null
  /**
   * The permission mode that Claude Code reported last, in the init of a
   * turn or in a status message, or null before the first. It can differ
   * from `options.mode`: Claude Code changes its own mode with EnterPlanMode
   * and an approved ExitPlanMode.
   */
  mode: string | null
  /**
   * The mode of `options` when the agent took plan by itself in this
   * process. When the agent leaves plan, `options` takes the mode that
   * Claude Code reports. Only a process that started with no mode and has
   * no `prePlan` goes back to no mode. In a process that started with no
   * mode, a `prePlan` mode means the owner gave it a mode later, so the
   * reported mode stays. It clears when the agent leaves plan.
   */
  prePlan?: ClaudeThreadOptions["mode"]
  /** The folder of the copies in `additionalDirectories` of the process. */
  files: string | null
  /** The URL of the `run` server that the process has, or null. */
  run: string | null
  /** The process can drop the `run` server (see `serveRun`). */
  runNamed: boolean
  /** The process loaded the project and local settings of the folder. */
  project: boolean
  input: Input<SDKUserMessage>
  abort: AbortController
  query: Query | null
  /** The processes that the SDK started for the query. */
  groups: SpawnedGroup[]
  /** The live background tasks, from background_tasks_changed. */
  tasks: readonly ThreadTask[]
  /**
   * The tasks whose stop by the owner is out, by id, with their
   * description and the count of stop requests that wait for an answer.
   * The first sign that a stop took effect tells the sink once: an answer
   * of Claude Code or its `stopped` notice, however late.
   */
  stops: Map<string, { description: string; out: number }>
  /** The command of each open Bash call, by the id of the call. */
  commands: Map<string, string>
  /** Asks for the output of each command that holds its call open. */
  lines: ReturnType<typeof makeLiveLines>
  /** What the stream told of each task that has not ended, by its id. */
  known: Map<string, KnownTask>
  /** The tasks whose stop the sink got and that the list still holds. */
  stopped: Set<string>
  /** The total cost of the last result of the query. */
  costBase: number
  /** The turn of the thread that runs in the query, or null. */
  turn: Turn | null
  /**
   * A task ended with no turn of the thread, so Claude Code may start a
   * turn of its own next. The input stays open for it.
   */
  notice: boolean
  ownTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * The messages of a turn of Claude Code with no turn of the thread,
   * before its model call, or null. A turn with no model call shows
   * nothing.
   */
  early: SDKMessage[] | null
  /**
   * The queue did not take a task turn: the host stopped. Its messages go
   * nowhere until its result.
   */
  orphan: boolean
  /** Why the stream ended, for a task turn that the queue takes later. */
  failure: unknown
  /** endTasks() or a new process ends the query and its tasks. */
  ending: boolean
  /** The last change of the options of the query, in the chain of `change`. */
  changes: Promise<void>
  /** The stream ended. */
  over: boolean
  /** The abort of a process that does not exit after its input closed. */
  hang: ReturnType<typeof setTimeout> | undefined
  /** The query before, which this one waits for. */
  before: Live | null
  /** Resolves when run() is over: the stream ended and the process exited. */
  done: Promise<void>
}

/**
 * A task from its first message to its end. A command that holds its call
 * open is a task too, but it never comes in the list (`listed`).
 */
type KnownTask = {
  startedAt: number
  /** The call that started it. */
  call: string | null
  command: string | null
  /** The file of its output, from the result of its call. */
  output: string | null
  listed: Pick<ThreadTask, "kind" | "description"> | null
}

const defaultStopGraceMs = 10_000
const defaultExitGraceMs = 5_000
// From the last assistant message through the result to the next read-back:
// 29ms in steer-late, 33ms in notice-prompt. A late read-back aborts a turn
// that is fine, while a read-back that never comes has no known cause, so
// the limit leaves room for a starved host. A model call after the
// read-back has no limit.
const defaultReadBackGraceMs = 30_000

/**
 * Resolves with true when the promise settled within `ms`, and else with
 * false. It clears its timer, so no timer keeps the event loop alive.
 */
async function within(promise: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
  })
  try {
    return await Promise.race([promise.then(() => true as const), late])
  } finally {
    clearTimeout(timer)
  }
}

export function isClaudeData(data: DriverData): data is ClaudeData {
  return (
    typeof data["sessionId"] === "string" &&
    typeof data["nextStep"] === "number"
  )
}

function userMessage(
  content: string | UserContent,
  extra: Partial<SDKUserMessage> = {},
): SDKUserMessage {
  return {
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    ...extra,
  }
}

function withoutSeq(event: StoredEvent): StoredEventBody {
  const { seq: _seq, ...body } = event
  return body
}

// Claude Code repeats a bad proxy setting as it is, in quotes, with no escape
// (claude 2.1.332): `Invalid proxy URL in HTTPS_PROXY: "<value>" cannot be
// parsed as a URL.` The value can come from the Claude Code settings, so the
// environment of the runner does not always hold it.
const proxyHead = /Invalid proxy URL in [A-Za-z_][A-Za-z0-9_]*: "/
const proxyTail = '" cannot be parsed as a URL.'
// A `user:password@` with no `scheme://` in front. `git@host:org/repo` has
// no colon before its `@`, and `ssh://git@host` fails the lookahead. The
// bounds keep a long line linear: the open `\S*@` took 8s on 200k characters.
const bareUser = /(^|[\s"'(=,;<[])([^\s:/@"'=]{1,1024}):(?!\/\/)\S{0,1024}@/g

/**
 * The first line of a failure of Claude Code or the SDK, with no secret:
 * the owner reads it in the thread and can share it. For a thread with no
 * folder (`folderless`), which the runner puts in the sandbox, a sandbox
 * that cannot start gets a text that says what to do. A thread with a
 * folder gets the text of Claude Code: only the owner's own settings can
 * ask for the sandbox there.
 */
function causeOf(error: unknown, folderless = false): string {
  const text = error instanceof Error ? error.message : String(error)
  const line = hideProxyUser(text.split("\n")[0] ?? text)
  const safe = scrubSecrets(line, process.env).replace(
    bareUser,
    "$1$2:[redacted]@",
  )
  if (!folderless || !sandboxUnavailable(error)) return safe
  return `This thread has no folder, so it runs in a sandbox, and the sandbox cannot start here: ${sandboxCause(safe)}. Start the thread in a folder.`
}

/**
 * Redacts the whole value of a bad proxy setting and keeps its key name, as an
 * `@` can sit in a password, a path or a query. When the line ends before the
 * closing quote, all text after the opening quote goes.
 */
function hideProxyUser(line: string): string {
  const head = proxyHead.exec(line)
  if (head === null) return line
  const start = head.index + head[0].length
  const end = line.lastIndexOf(proxyTail)
  const rest = end < start ? "" : line.slice(end)
  return `${line.slice(0, start)}[redacted]${rest}`
}

/** The result of a turn that ended with no result from Claude Code. */
function endResult(
  subtype: string,
  error: string,
  ...more: string[]
): ResultEvent {
  return {
    type: "result",
    status: "error",
    subtype,
    stopReason: null,
    terminalReason: null,
    totalCostUsd: null,
    costIsEstimate: true,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
    text: null,
    structuredOutput: null,
    errors: [error, ...more],
  }
}

/**
 * A message that Claude Code gives when it starts a turn of its own, after
 * the result of the turn of the thread: the notice of a background task
 * that ended, then the init of the turn, come before the model call
 * (measured on claude 2.1.332, recording task-turn), and a model call or a
 * result is past it.
 * The progress of a shell that still runs starts no turn, and
 * neither does a message of a background subagent.
 */
function startsOwnTurn(message: SDKMessage): boolean {
  if (message.type === "system") {
    return message.subtype === "task_notification" || message.subtype === "init"
  }
  if (message.type === "result") return true
  // A background subagent speaks with no turn of the thread too. Its
  // messages name the tool call that started it.
  return (
    (message.type === "assistant" ||
      message.type === "stream_event" ||
      message.type === "user") &&
    message.parent_tool_use_id === null
  )
}

/**
 * The permission mode that a message of Claude Code reports, or null. The
 * init of each turn holds it, and a status message holds it when the mode
 * changed (`SDKStatusMessage` of sdk.d.ts): Claude Code sends one
 * when the agent enters plan mode, and one when the owner approves its exit.
 */
function permissionModeOf(message: SDKMessage): string | null {
  if (message.type !== "system") return null
  if (message.subtype !== "init" && message.subtype !== "status") return null
  const mode: unknown = message.permissionMode
  return typeof mode === "string" ? mode : null
}

/** The most places of Bash calls that the driver keeps for an ask. */
const PLACES_MAX = 200

/** The hook matcher of the runner tools: `mcp__thread__send` and the rest. */
const TOOL_MATCHER = `^mcp__(${TOOL_SERVERS.join("|")})__`

/** The hook matcher of the tools of the `run` server. */
const RUN_MATCHER = "^mcp__run__"

/** Runs the work in a task of its own, after the step that asks for it. */
function later<T>(work: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    setTimeout(() => void work().then(resolve, reject), 0)
  })
}

/** How the result of a background command names its output file. */
const OUTPUT_FILE = "Output is being written to: "

/**
 * The exit code at the end of the notice of a task: "completed (exit code
 * 0)", "completed (exit code 1: no matches)", "failed with exit code 1" and
 * "(exit 1)".
 */
const EXIT_CODE =
  /(?:\(exit (?:code )?|with exit code )(-?\d+)(?:: [^)]*)?\)?\.?$/

/** The text of a tool result. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((part: { text?: unknown }) =>
      typeof part.text === "string" ? part.text : "",
    )
    .join("\n")
}

/** The plan mode of Claude Code. */
const PLAN_MODE = "plan" satisfies PermissionMode

/**
 * A command that changes something asks the owner in plan mode, as in the
 * mode `default`. By itself, Claude Code lets the classifier of its auto mode
 * answer there: a `git push` ran with no card. The value holds for the whole
 * process, so also after a change to plan, and for the subagents. It wins
 * over `true` in the settings of the owner and of the folder (all measured on
 * claude 2.1.353).
 */
const ASK_IN_PLAN = { useAutoModeDuringPlan: false }

/** The narrower of two modes. A mode with no rank counts as the narrowest. */
function narrowest(known: string | null, mode: string): string {
  if (known === null) return mode
  return callerRank(claudeModes, mode) < callerRank(claudeModes, known)
    ? mode
    : known
}

/** A message of a model call of the main agent. */
function isModelCall(message: SDKMessage): boolean {
  return (
    (message.type === "assistant" || message.type === "stream_event") &&
    message.parent_tool_use_id === null
  )
}

function toJsonObject(value: Record<string, unknown>): JsonObject {
  const json: unknown = JSON.parse(JSON.stringify(value) ?? "{}")
  return typeof json === "object" && json !== null && !Array.isArray(json)
    ? (json as JsonObject)
    : {}
}

/**
 * The approval of a call. A call that the runner cannot show throws
 * `AskRefused`. The check reads the raw input first, because the card cuts a
 * long one, and the host then sees no depth in it.
 */
function approvalAsk(
  toolName: string,
  input: Record<string, unknown>,
  options: Parameters<CanUseTool>[2],
  step: number | null,
): ApprovalAsk {
  // As a field, so the levels count as in the event that the host stores.
  if (!writable({ input })) throw new AskRefused(unwritableCall(toolName))
  try {
    return {
      step,
      toolName,
      toolUseId: options.toolUseID,
      // The card shows it whole, when it says more than that Claude asks.
      reason:
        options.decisionReason === undefined
          ? null
          : textOf(short(options.decisionReason)),
      ...claudeCard(toolName, toJsonObject(input), options),
      body: null,
      calls: 1,
    }
  } catch {
    throw new AskRefused(
      `The runner denied this ${toolName} call, and the owner did not see it: the runner could not make its card.`,
    )
  }
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error("The call was aborted."))
    if (signal.aborted) return abort()
    signal.addEventListener("abort", abort, { once: true })
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", abort)
    })
  })
}

/** What a PreToolUse hook says of a Bash call: where and how it runs. */
type CallPlace = { cwd: string; mode: string | undefined }

/** The keys of a Bash input that do not change what the command does. */
const QUIET_KEYS = new Set(["command", "description", "timeout"])
/** The rows of a card that shows a command and nothing else about it. */
const QUIET_ROWS = new Set(["Command", "description"])
/**
 * What Claude Code can say about a call that any grant may answer. Each
 * other key marks a call that wants a person (an ask rule, a policy, a
 * path outside the folder, a check that did not run), and so does a key that
 * a later version adds.
 */
const QUIET_FACTS = new Set([
  "signal",
  "suggestions",
  "decisionReason",
  "title",
  "displayName",
  "description",
  "toolUseID",
  "agentID",
  "requestId",
])

/**
 * When a grant ends. The set of the grants belongs to the driver, which lives
 * as long as the thread in one process of the runner. A new session, a stop,
 * another model or mode, and the archive keep it.
 */
export const GRANT_ENDS =
  "Always allow ends with this thread, or when the runner restarts."

/**
 * The modes in which Claude Code asks for each edit of a file, or refuses it
 * (measured on claude 2.1.332). A mode that a later version adds is none of
 * them.
 */
const ASKS_TO_EDIT = new Set(["default", "dontAsk", PLAN_MODE])

/** What held when the owner gave a lasting grant. */
type Granted = {
  /** The command was a push that runs a git hook. */
  hook: boolean
  /** The count of the calls in a mode that edits files with no card. */
  freeCalls: number
}

const off = (value: unknown) => value === undefined || value === false

/** A lasting grant, with the facts of the call that asks for it. */
type Grant = {
  name: string
  key: string
  reach: ApprovalGrant
  push: ReturnType<typeof pushPlace>
  cwd: string
  mode: string
}

/**
 * The lasting grant that this call can get or use, or null. The name is the
 * text of the button, and the key ties it to the folder of the call: the
 * same `git push` in another folder pushes another repository. The rules
 * that Claude Code suggests are wider (`git push *`, with the sandbox off
 * too) and go to a settings file, so none of them is used.
 */
function grantOf(
  ask: ApprovalAsk,
  input: Record<string, unknown>,
  options: Parameters<CanUseTool>[2],
  place: CallPlace | undefined,
  own: string,
): Grant | null {
  const { command } = input
  if (ask.toolName !== "Bash" || typeof command !== "string") return null
  // No grant answers in plan mode, where the owner wants no work.
  if (place?.mode === undefined || place.mode === PLAN_MODE) return null
  const quiet =
    Object.entries(input).every(([k, v]) => QUIET_KEYS.has(k) || off(v)) &&
    Object.entries(options).every(
      ([k, v]) =>
        QUIET_FACTS.has(k) ||
        off(v) ||
        (k === "decisionReasonType" && v === "other"),
    )
  // The card shows the whole command, and no reason for a second look.
  const shown =
    (ask.fields ?? []).every((field) => QUIET_ROWS.has(field.label)) &&
    ask.fields?.some((field) => field.value === command) === true
  if (!quiet || !shown) return null
  const name = grantName(command)
  const reach = grantReach(GRANT_ENDS, place.cwd, own)
  if (name === null || reach === null) return null
  const key = JSON.stringify([realFolder(place.cwd), name])
  const push = pushPlace(command)
  return { name, key, reach, push, cwd: place.cwd, mode: place.mode }
}

/** True when the call is a push that runs a git hook, or that can run one. */
const runsHook = async ({ push, cwd }: Grant) =>
  push === "unknown" || (push === "here" && (await runsPushHook(cwd)))

/** The answer that keeps the grant. */
const ALWAYS = "always"

/** The answers of a card that offers a lasting grant. */
const grantOptions = (name: string): ApprovalOption[] => [
  { id: "approve", label: "Approve", kind: "allow_once" },
  { id: ALWAYS, label: grantLabel(name), kind: "allow_always" },
  { id: "deny", label: "Deny", kind: "reject_once" },
]

// The note of an approve goes nowhere yet: the SDK allow result has no
// message. The options work of the drivers spec owns it.
function permission(
  reply: ApprovalReply,
  input: Record<string, unknown>,
  toolUseID: string,
): PermissionResult {
  // The host refuses an option that the card did not offer.
  const answer =
    typeof reply.answer === "string" ? reply.answer : reply.answer.option
  if (answer === "approve" || answer === ALWAYS) {
    return { behavior: "allow", updatedInput: input, toolUseID }
  }
  if (answer === "deny") {
    return {
      behavior: "deny",
      message: reply.note ?? "The owner denied this call.",
      toolUseID,
    }
  }
  return {
    behavior: "deny",
    message: "The approval offers no such option.",
    toolUseID,
  }
}

/** The tool with which Claude asks the owner a question (Agent SDK). */
export const ASK_TOOL = "AskUserQuestion"

/** The deny that tells the agent that the owner skipped its question. */
export const SKIPPED_MESSAGE =
  "The owner skipped the question. Go on with your best judgment, or ask again later if you must."

/** The answer that the agent reads for a question that the owner skipped. */
export const SKIPPED_ONE_ANSWER = "The owner skipped this question."

/**
 * The answer of the owner, as the Agent SDK takes it back for
 * AskUserQuestion: the questions as asked, and `answers` keyed by the text
 * of each question. The labels of a multiple choice join with ", ", and a
 * text of the owner goes in as it is (Agent SDK docs, "Handle approvals and
 * user input"). A skip of the card is a deny, and a skip of one question
 * reads as a sentence that says so, so the agent does not read a made-up
 * choice.
 */
function questionResult(
  answer: QuestionAnswer,
  questions: readonly QuestionItem[],
  input: Record<string, unknown>,
  toolUseID: string,
): PermissionResult {
  if (answer === "skip") {
    return { behavior: "deny", message: SKIPPED_MESSAGE, toolUseID }
  }
  const answers: Record<string, string> = {}
  for (const [index, question] of questions.entries()) {
    const reply = answer.answers[index]
    if (reply === undefined) continue
    answers[question.question] =
      "labels" in reply
        ? reply.labels.join(", ")
        : "text" in reply
          ? reply.text
          : SKIPPED_ONE_ANSWER
  }
  return {
    behavior: "allow",
    updatedInput: { ...input, answers },
    toolUseID,
  }
}

/** True once the runner logged a failed read of the slash commands. */
let commandsFailed = false

/**
 * The key of the account that Claude Code runs with. Undefined when it names
 * none: a long-lived token gives no email and no organization, so two of them
 * look the same.
 */
function claudeAccount(info: AccountInfo | undefined): string | undefined {
  const { email, organization } = info ?? {}
  if (email === undefined && organization === undefined) return undefined
  return accountKey([email, organization])
}

/**
 * The reads of the checkout rules that run now, by folder. The drivers of
 * one folder whose first queries start together share one read, as when a
 * restart of the runner resumes many cut turns. A read leaves the map as it
 * settles, so the driver that starts next reads again.
 */
const checkoutReads = new Map<string, Promise<string[]>>()

function sharedCheckoutDeny(cwd: string): Promise<string[]> {
  const running = checkoutReads.get(cwd)
  if (running !== undefined) return running
  const read = readCheckoutDeny(cwd).finally(() => {
    checkoutReads.delete(cwd)
  })
  checkoutReads.set(cwd, read)
  return read
}

/**
 * Stops the turn that runs. A plain interrupt leaves an unread steer in the
 * queue of Claude Code, which then runs it as a turn of its own after the
 * stop (measured on claude 2.1.332). So with an unread steer, the stop
 * empties that queue, and the thread queues the steer again. It also drops
 * the waiting notices of tasks, so a stop with no steer does not ask for it.
 * The SDK takes the option, and its types leave it out.
 */
async function interrupt(query: Query, cancelQueued: boolean) {
  const running = query as {
    interrupt(options?: { cancelQueued: true }): Promise<unknown>
  }
  await (cancelQueued
    ? running.interrupt({ cancelQueued: true })
    : running.interrupt())
}

/**
 * The last 8 KiB that a running command wrote. The SDK has the method, and its
 * types leave it out. An SDK with no such method rejects here.
 */
export async function taskOutput(
  query: Query | null,
  task: string,
): Promise<unknown> {
  const running = query as unknown as {
    getTaskOutput(task: string): Promise<unknown>
  }
  return await running.getTaskOutput(task)
}

export function makeClaudeDriver(config: ClaudeDriverOptions): Driver {
  const { threadTools } = config
  // Scrub before the sink can persist SDK text, including tool inputs,
  // approval cards, errors and the live deltas. The query may outlive its
  // own registration.
  const timers = config.timers ?? realTimers
  const sink = agentCallSink(
    liveOutputSink(redactedSink(config.sink, threadTools), timers),
  )

  const query = config.query ?? sdkQuery
  const now = config.now ?? Date.now
  const graceMs = config.stopGraceMs ?? defaultStopGraceMs
  const exitGraceMs = config.exitGraceMs ?? defaultExitGraceMs
  const readBackGraceMs = config.readBackGraceMs ?? defaultReadBackGraceMs
  const turns = new Map<string, Turn>()
  let session: ClaudeData | null = config.data ?? null
  /** The plan limits, as the process of the query reports them. */
  let limits: AgentLimits | null = null
  // The turn that takes a steer: the last one that started and was not
  // stopped. A stopped turn can still end while the next one waits.
  let steerable: Turn | null = null
  // The last query that started. A next message goes into it while its
  // input is open.
  let models = claudeModelChoices(claudeDefault(settingsFolder()))
  let current: Live | null = null
  // The lasting grants of the owner, by `grantOf`. They live here and in no
  // file, so they end with the thread, and before it when the runner restarts.
  const grants = new Map<string, Granted>()
  // The calls so far in a mode that edits files with no card, of a subagent
  // too, and the changes to such a mode (`countFree`). A push hook often runs a file of the work tree, so a grant for a
  // push with a hook holds only while this count stands still. Limits: a rule
  // of the settings can allow an edit in each mode, and a background command
  // can write a file at any time.
  let freeCalls = 0
  // The place of each Bash call that can still ask, by its tool use id.
  const places = new Map<string, CallPlace>()
  // The end of the last query. A new query waits for it, so two Claude Code
  // processes never write one session.
  let last: Promise<void> = Promise.resolve()

  /**
   * Counts a call in the mode, or a change to it, when it edits files with no
   * card. Claude Code reads the mode again after the hooks of a call end, so an
   * edit that began in Ask runs with no card after a change (measured on
   * claude 2.1.353). In the other direction it asks.
   */
  function countFree(mode: string | undefined) {
    if (!ASKS_TO_EDIT.has(mode ?? "")) freeCalls += 1
  }

  /** Keeps the mode of the query, and gives it to the turn that runs. */
  function reportMode(q: Live, mode: string) {
    q.mode = mode
    if (q.turn !== null) sink.mode(q.turn.id, mode)
  }

  /**
   * Gives the mode of each call of a runner tool before the call. Claude
   * Code calls the tool server itself, while the status message of a new
   * mode waits in the queue of the SDK, so a tool in the same assistant
   * message as EnterPlanMode could run on the old mode. A hook goes over
   * the control channel, and the call waits for its answer.
   *
   * A subagent can run in its own mode (AgentDefinition.permissionMode), and
   * its hook carries that mode with agent_id set. The tool server cannot tell
   * the agents apart, so a subagent hook only narrows: a wider subagent must
   * not open the call of a main agent in plan.
   */
  const modeHook =
    (q: Live): HookCallback =>
    async (input) => {
      // A hook with no mode keeps the last one. The bundled Claude Code
      // always sends the field, and the spec asks for one at least as new.
      const mode: unknown = input.permission_mode
      if (typeof mode !== "string") return {}
      reportMode(
        q,
        input.agent_id === undefined ? mode : narrowest(q.mode, mode),
      )
      return {}
    }

  /**
   * Tells when Claude Code begins a call. The commands of one message run in
   * turn, and only this hook says which one runs. The call of a subagent can
   * begin before the message with its input comes. It is the one hook of each
   * call, so it also counts the calls of `freeCalls`.
   */
  const beginHook =
    (q: Live): HookCallback =>
    async (input) => {
      if (input.hook_event_name !== "PreToolUse") return {}
      countFree(input.permission_mode)
      if (q.turn === null) return {}
      const { turn } = q
      const call = input.tool_use_id
      if (turn.asked.has(call)) began(turn, call)
      else turn.began.add(call)
      return {}
    }

  function began(turn: Turn, call: string) {
    turn.asked.delete(call)
    turn.began.delete(call)
    const step = turn.steps.get(call)
    if (step === undefined || turn.stopped || turn.finished) return
    sink.event(turn.id, { type: "tool.start", step, toolUseId: call })
  }

  /** Keeps the folder and the mode of a Bash call: an ask names neither. */
  const placeHook: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {}
    const { cwd, permission_mode: mode } = input
    places.set(input.tool_use_id, { cwd, mode })
    // Most calls never ask, so the oldest ones go.
    for (const id of places.keys()) {
      if (places.size <= PLACES_MAX) break
      places.delete(id)
    }
    return {}
  }

  /**
   * Follows `/model` of the owner. Claude Code tells the new model only to
   * this hook. The options of the query take it at once, so the next message
   * sends no change back to the old model. A change of the runner itself
   * (`sdk`) and a fallback of Claude Code (`auto`) are no pick.
   */
  const modelHook =
    (q: Live): HookCallback =>
    async (input) => {
      if (input.hook_event_name !== "PostModelSwitch") return {}
      if (input.source !== "command") return {}
      const model =
        input.requested_model === null
          ? undefined
          : (modelRowOf(input.to_model) ?? input.to_model)
      q.options = { ...q.options, model }
      keepOwnModel()
      if (model === undefined) toFolderDefault(q, input.to_model)
      sink.modelChanged(model ?? "")
      return {}
    }

  /**
   * Allows the tools of the `run` server while the process has it. No rule
   * of `allowedTools` does: those are fixed at the start of the process, and
   * this server comes and goes with the turns. The owner can have a server
   * with the same name.
   */
  const runHook =
    (q: Live): HookCallback =>
    async () =>
      q.run === null
        ? {}
        : {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "allow",
            },
          }

  /**
   * The answers of the card of a plan: one for each mode that can build it,
   * the first one leads, then "Keep planning". The mode that the owner had
   * before the agent took plan by itself leads, else "Accept edits". Claude
   * Code takes bypassPermissions only with a flag at its start: without it,
   * it runs the plan in `default` (measured on claude 2.1.332).
   */
  function planOptions(q: Live): ApprovalOption[] {
    const modes: PermissionMode[] = ["default", "acceptEdits", "auto"]
    if (q.bypass) modes.push("bypassPermissions")
    const own = config.ownerMode?.()
    const lead = modes.find((mode) => mode === own) ?? "acceptEdits"
    return [
      ...[lead, ...modes.filter((mode) => mode !== lead)].map(
        (mode): ApprovalOption => ({
          id: `build-${mode}`,
          label: `Build it (${claudeModeNames[mode]})`,
          kind: "allow_once",
          mode,
        }),
      ),
      { id: "keep-planning", label: "Keep planning", kind: "reject_once" },
    ]
  }

  /**
   * The answer of the owner to a plan. An allow alone would build it in
   * `default`, whatever the thread shows, so the answer names the mode. The
   * options take that mode at once: the status message that follows is then
   * no change, and one with another mode still reaches the thread.
   */
  function planAnswer(
    q: Live,
    reply: ApprovalReply,
    ask: ApprovalAsk,
    input: Record<string, unknown>,
    toolUseID: string,
  ): PermissionResult {
    const { answer } = reply
    const mode =
      typeof answer === "string"
        ? undefined
        : ask.options?.find((option) => option.id === answer.option)?.mode
    if (mode === undefined || !isClaudeMode(mode)) {
      return {
        behavior: "deny",
        message: reply.note ?? KEEP_PLANNING_DENY,
        toolUseID,
      }
    }
    countFree(mode)
    q.options = { ...q.options, mode }
    q.prePlan = undefined
    return {
      behavior: "allow",
      updatedInput: input,
      updatedPermissions: [{ type: "setMode", mode, destination: "session" }],
      toolUseID,
    }
  }

  const canUseTool =
    (q: Live): CanUseTool =>
    async (toolName, input, options) => {
      let turn = q.turn
      // A task turn asks once the queue took it, in its own turn or in the
      // turn of a message of the owner that took its steps.
      if (turn !== null && turn.waiting !== null) {
        await turn.taken
        turn = q.turn
      }
      // A call with no turn of the thread gets a deny: no owner sees a card
      // of it.
      if (turn === null || turn.finished || q.orphan) {
        return {
          behavior: "deny",
          message: "No turn of the thread runs.",
          toolUseID: options.toolUseID,
        }
      }
      if (toolName === ASK_TOOL) return question(turn, input, options)
      const exitsPlan = toolName === EXIT_PLAN_TOOL
      // An automation or another agent that asked for a plan gets it as text:
      // it must not wait for a card. A plan mode that the agent took by itself
      // still asks.
      if (
        exitsPlan &&
        config.ownerMode?.() === PLAN_MODE &&
        config.ownerAsks?.() === false
      ) {
        return {
          behavior: "deny",
          message: OWNER_PLAN_DENY,
          toolUseID: options.toolUseID,
        }
      }
      try {
        const ask = approvalAsk(
          toolName,
          input,
          options,
          turn.steps.get(options.toolUseID) ?? null,
        )
        const place = places.get(options.toolUseID)
        places.delete(options.toolUseID)
        const grant = grantOf(ask, input, options, place, config.cwd)
        // What the owner grants is what holds before the card shows.
        const held: Granted = { hook: false, freeCalls }
        if (grant !== null) {
          held.hook = await untilAborted(runsHook(grant), options.signal)
          // The mode can change after the hook of the call read it.
          const asksToEdit =
            ASKS_TO_EDIT.has(grant.mode) &&
            ASKS_TO_EDIT.has(q.options.mode ?? grant.mode)
          const given = grants.get(grant.key)
          // Claude can change what a hook runs. So with a hook, a grant holds
          // only when the owner saw each edit since, and knew of a hook.
          const holds =
            !held.hook ||
            (asksToEdit && given?.hook && given.freeCalls === freeCalls)
          if (given !== undefined && holds) {
            return permission({ answer: "approve" }, input, options.toolUseID)
          }
          if (!held.hook || asksToEdit) {
            ask.options = grantOptions(grant.name)
            ask.grant = grant.reach
          }
        }
        if (exitsPlan) ask.options = planOptions(q)
        // An interrupt aborts the signal of an open question (measured on
        // claude 2.1.332, `./fake-query.ts`), so an ask that waits in the
        // lane of the thread behind a stop gets a deny at once.
        const reply = await untilAborted(
          sink.approval(turn.id, ask),
          options.signal,
        )
        const { answer } = reply
        if (
          grant !== null &&
          typeof answer === "object" &&
          answer.option === ALWAYS
        ) {
          grants.set(grant.key, held)
        }
        return exitsPlan
          ? planAnswer(q, reply, ask, input, options.toolUseID)
          : permission(reply, input, options.toolUseID)
      } catch (error) {
        // A refused ask names its cause, so the agent does not try the same
        // call again.
        return {
          behavior: "deny",
          message:
            error instanceof AskRefused
              ? error.message
              : "The approval closed with no answer.",
          toolUseID: options.toolUseID,
        }
      }
    }

  /**
   * Asks the owner the question of the agent, and gives the agent the
   * answer. An input that does not fit the question shape gets a deny, so
   * the agent sees why, and the owner gets no card that they cannot answer.
   */
  async function question(
    turn: Turn,
    input: Record<string, unknown>,
    options: Parameters<CanUseTool>[2],
  ): Promise<PermissionResult> {
    const toolUseID = options.toolUseID
    const parsed = questionItemsSchema.safeParse(input.questions)
    if (!parsed.success) {
      return {
        behavior: "deny",
        message: "The question does not fit the AskUserQuestion input.",
        toolUseID,
      }
    }
    const questions = parsed.data
    try {
      // An interrupt aborts the signal, as for an approval, so a stop ends
      // the wait at once.
      const answer = await untilAborted(
        sink.question(turn.id, {
          step: turn.steps.get(toolUseID) ?? null,
          toolUseId: toolUseID,
          questions,
        }),
        options.signal,
      )
      return questionResult(answer, questions, input, toolUseID)
    } catch (error) {
      return {
        behavior: "deny",
        message:
          error instanceof AskRefused
            ? error.message
            : "The question closed with no answer.",
        toolUseID,
      }
    }
  }

  // A new mapper for each turn. The steps of a thread do not repeat, and
  // the cost of a turn is the change of the total of its query, which adds
  // up across the turns of one process (the measure of runner issue 15).
  function mapperOf(q: Live): Mapper {
    const nextStep = session?.nextStep ?? 1
    if (nextStep === 1 && q.costBase === 0) return createEventMapper({ now })
    return createEventMapper({
      now,
      state: { ...initialMapperState, nextStep, costBaselineUsd: q.costBase },
    })
  }

  function take(turn: Turn, event: ReturnType<Mapper["map"]>[number]) {
    if (!isStored(event)) {
      sink.live(turn.id, event)
      return
    }
    const body = withoutSeq(event)
    // The plan limits of the runner keep the windows of the stream.
    if (body.type === "rate_limit.sample") {
      const window = claudeWindow(body)
      if (window !== null) limits?.update([window])
    }
    if (body.type === "result") {
      turn.result = body
      return
    }
    if (body.type === "step.start" && body.kind === "tool") {
      turn.steps.set(body.toolUseId, body.step)
    }
    sink.event(turn.id, body)
    if (body.type === "tool.input") {
      turn.asked.add(body.toolUseId)
      if (turn.began.has(body.toolUseId)) began(turn, body.toolUseId)
    }
  }

  // The last events of the turn, and the step count of the session.
  function settle(turn: Turn) {
    if (turn.mapper === null) return
    for (const event of turn.mapper.endBackground()) {
      if (event.type === "background.agents") turn.lostAgents = true
      take(turn, event)
    }
    if (session !== null) {
      session = { ...session, nextStep: turn.mapper.state().nextStep }
      sink.saved({ ...session })
    }
  }

  /**
   * The folder whose settings the next session loads, or null when it loads
   * the user settings only.
   */
  function settingsFolder(): string | null {
    if (!config.projectSettings()) return null
    return config.projectConfigRoot ?? config.cwd
  }

  /** Names the default row for the model that the settings of now give. */
  function readModels() {
    models = claudeModelChoices(claudeDefault(settingsFolder()))
  }

  /**
   * The model of a session that follows the default. The default that the
   * settings name goes to each resume, as they can name a new one since the
   * last turn. With no name, only a session that left the default needs one.
   */
  function resumedDefault(resume: string | null): { model?: string } {
    if (resume === null) return {}
    const name = defaultModelName(settingsFolder())
    if (name !== undefined) return { model: name }
    return session?.ownModel === true ? { model: "default" } : {}
  }

  /**
   * `/model default` takes the default of the account, also where the
   * settings of the folder name another model (measured on claude 2.1.332).
   * The thread follows the default of its folder, so the process goes there.
   */
  function toFolderDefault(q: Live, model: string) {
    const name = defaultModelName(settingsFolder())
    if (name === undefined || modelRowOf(name) === modelRowOf(model)) return
    const link = q.changes.then(() => q.query?.setModel(name))
    q.changes = link.catch(() => undefined)
  }

  /**
   * `/model default` on a thread whose own model is the default of the
   * account switches nothing, so Claude Code tells no hook. The thread lets
   * go of that model all the same.
   */
  function followDefault(q: Live) {
    const { model } = q.options
    if (model === undefined) return
    q.options = { ...q.options, model: undefined }
    keepOwnModel()
    toFolderDefault(q, model)
    sink.modelChanged("")
  }

  /** Marks that the session ran a model of the owner (`ownModel`). */
  function keepOwnModel() {
    if (session === null || session.ownModel === true) return
    session = { ...session, ownModel: true }
    sink.saved({ ...session })
  }

  /** The draft ids of the steers that Claude Code has not read. */
  function unreadSteers(turn: Turn): string[] {
    return Array.from(turn.unread).flatMap(([uuid, id]) =>
      uuid === turn.prompt ? [] : [id],
    )
  }

  function finish(turn: Turn, result: ResultEvent) {
    if (turn.finished) return
    turn.finished = true
    clearTimeout(turn.grace)
    clearTimeout(turn.readTimer)
    turns.delete(turn.id)
    if (steerable === turn) steerable = null
    const unread = unreadSteers(turn)
    sink.ended(turn.id, { result, ...(unread.length > 0 ? { unread } : {}) })
    turn.end()
    const q = turn.live
    if (q.turn === turn) {
      q.lines.endAll()
      q.turn = null
      rest(q)
    }
  }

  /**
   * The list of tasks of a query, with the time that the driver first saw
   * each one: the SDK gives none. The thread host shows the list of the
   * last query.
   */
  function setTasks(q: Live, list: readonly ThreadTask[]) {
    for (const { id, kind, description, startedAt } of list) {
      const listed = { kind, description }
      const known = q.known.get(id)
      if (known !== undefined) known.listed = listed
      // The thread has the row of a stopped task already.
      else if (!q.stopped.has(id)) {
        q.known.set(id, {
          startedAt,
          call: null,
          command: null,
          output: null,
          listed,
        })
      }
    }
    const changed = JSON.stringify(list) !== JSON.stringify(q.tasks)
    q.tasks = list
    // A stopped task that left the list can take no second stop.
    for (const id of q.stopped) {
      if (!list.some((task) => task.id === id)) q.stopped.delete(id)
    }
    if (changed && q === current) sink.tasks(list)
  }

  // Each message holds the whole list, which replaces the last one. An
  // ambient task is not activity (the SDK types), so it does not keep
  // Claude Code open. A subagent and a workflow are agents, and the rest
  // run a command.
  function tasksOf(
    q: Live,
    tasks: readonly {
      task_id: string
      task_type: string
      description: string
      ambient?: boolean
    }[],
  ): ThreadTask[] {
    return tasks
      .filter((task) => task.ambient !== true)
      .map((task) => ({
        id: task.task_id,
        kind:
          task.task_type === "local_agent" ||
          task.task_type === "local_workflow"
            ? "agent"
            : "shell",
        description: task.description,
        startedAt:
          q.tasks.find((known) => known.id === task.task_id)?.startedAt ??
          now(),
      }))
  }

  // The input stays open after a turn while a task lives, so the next
  // message goes into the same process and the task lives on (runner spec
  // 5.13). With no task, the input closes and Claude Code exits.
  function rest(q: Live) {
    if (q.turn !== null || q.over) return
    if (q.input.open) {
      // A turn of Claude Code may follow the end of a task.
      const busy = q.tasks.length > 0 || q.notice || q.early !== null
      if (busy && !q.ending) return
      q.input.close()
    }
    // A Claude Code that does not exit ends after the exit grace, so a next
    // query never waits for it for ever. No task lives, so nothing is lost.
    q.hang ??= setTimeout(() => q.abort.abort(), exitGraceMs)
  }

  // Ends the query and each task of it: the abort kills the process group,
  // and run() ends what the group left (runner spec 5.5).
  function end(q: Live) {
    q.ending = true
    q.lines.endAll()
    const own = q.notice || q.early !== null || q.orphan
    if (q.tasks.length > 0 || q.turn !== null || own) {
      q.input.close()
      q.abort.abort()
      return
    }
    rest(q)
  }

  /**
   * A message with no turn of the thread: Claude Code starts a turn by
   * itself when a task in the background ends. At its first model call it
   * gets a task turn (runner spec 5.13). A turn with no model call, as at
   * a resume of a session whose shell the last query stopped, shows
   * nothing.
   */
  function onOwnTurn(q: Live, message: SDKMessage) {
    if (q.orphan) {
      if (message.type === "result") {
        q.orphan = false
        rest(q)
      }
      return
    }
    if (message.type === "result") {
      q.early = null
      q.notice = false
      clearTimeout(q.ownTimer)
      rest(q)
      return
    }
    // A task that was stopped starts no turn (the measure of runner issue
    // 15). A notice with no turn after it lets the input close after the
    // stop grace. A notice in a turn that started is a message of it.
    if (
      message.type === "system" &&
      message.subtype === "task_notification" &&
      q.early === null
    ) {
      if (message.status !== "stopped") {
        q.notice = true
        clearTimeout(q.ownTimer)
        q.ownTimer = setTimeout(() => {
          q.notice = false
          rest(q)
        }, graceMs)
      }
      return
    }
    if (q.early === null && !startsOwnTurn(message)) return
    if (!q.input.open) {
      // No task lives and no turn comes: the process ends now.
      q.abort.abort()
      return
    }
    clearTimeout(q.ownTimer)
    q.early ??= []
    q.early.push(message)
    if (isModelCall(message)) taskTurn(q)
  }

  // The task turn takes the messages of the turn so far, and waits for the
  // queue. A message of the owner that the queue started first takes them.
  // Before the queue, the query takes the options of the thread that a
  // live process can take: a task turn never runs in a mode that the owner
  // left.
  function taskTurn(q: Live) {
    const id: string = randomUUID()
    const turn = makeTurn(id, q, null)
    turn.mapper = mapperOf(q)
    turn.waiting = q.early ?? []
    q.early = null
    q.notice = false
    const took = (taken: boolean) => tookTask(turn, taken)
    void fits(q)
      .then(async (unsafe) => {
        if (unsafe !== null) {
          unfit(turn, unsafe)
          return
        }
        // A message of the owner took the messages of the turn first.
        if (turn.waiting === null || turn.finished) return
        // The run.start of the turn names the model of the live query.
        took(await sink.begin(id, q.options.model, "task"))
      })
      .catch(() => took(false))
  }

  /**
   * Whether a task turn can run in the live query. It applies the options
   * that a live process can take. Only an unsafe run gives false: a mode
   * that Claude Code refused or did not take in time, a link in place of
   * the folder of the copies, or a mark that the owner took back from a
   * process that loaded the settings of the folder. The folder check runs after the changes, as
   * in `joins`, so a swap during them counts. A change that needs a new
   * process waits for the next message of the owner (see `liveOptions`).
   */
  async function fits(q: Live): Promise<EndCause | null> {
    // A process that loaded the hooks of the folder runs no turn of its own
    // after the owner took the mark back (runner spec 5.11): before the
    // changes, which wait on the process, and after them.
    if (!keepsMark(q)) return { reason: "trust" }
    const mode = () => ({ ...q.options, mode: live(q).mode })
    if (!(await settles(change(q, mode)))) return { reason: "refused" }
    // A model or an effort that Claude Code refused is no risk: the turn
    // runs with the value before.
    await settles(change(q, () => live(q)))
    if (!keepsMark(q)) return { reason: "trust" }
    return filesFolder() === q.files ? null : { reason: "folder" }
  }

  /** False when the process loaded the settings of a folder whose mark the owner took back. */
  function keepsMark(q: Live): boolean {
    return !q.project || config.projectSettings()
  }

  // Whether a change settled within the grace time.
  async function settles(change: Promise<void>): Promise<boolean> {
    let ok = false
    const settled = await within(
      change.then(
        () => {
          ok = true
        },
        () => undefined,
      ),
      graceMs,
    )
    return settled && ok
  }

  /** The options of the thread now that the live query can take. */
  function live(q: Live): ClaudeThreadOptions {
    return liveOptions(q, { ...config.options() })
  }

  /**
   * The options that the live query can take now. A change that needs a
   * new process waits for the next message of the owner, and the live
   * query keeps what it has: a switch to bypassPermissions keeps the
   * stricter mode, and a model or an effort that goes back to none keeps
   * the value. A mode that goes back to none runs as `default`, the
   * strictest mode of a turn that can act, until the new process.
   */
  function liveOptions(
    q: Live,
    options: ClaudeThreadOptions,
  ): ClaudeThreadOptions {
    const was = q.options
    const mode =
      options.mode === "bypassPermissions" && !q.bypass
        ? was.mode
        : options.mode === undefined && was.mode !== undefined
          ? "default"
          : options.mode
    return {
      ...options,
      model: options.model ?? was.model,
      mode,
      effort: options.effort ?? was.effort,
    }
  }

  // A task turn that cannot run safely in the live query ends it, with its
  // tasks, as a message of the owner would. The turn never shows.
  function unfit(turn: Turn, cause: EndCause) {
    if (turn.waiting === null || turn.finished) return
    turn.waiting = null
    turn.take()
    drop(turn)
    const q = turn.live
    q.orphan = true
    tellEnded(q, cause)
    end(q)
  }

  // One stop line for each stop of the owner that took effect. A task that
  // got its line and stays in the list gets no second one when the owner
  // sends the stop again. A query that ends, or that a new one replaced,
  // tells no stop: the end of its tasks has its own `tasks.ended` entry,
  // and a task that left its list may have ended by itself.
  function tellStopped(
    q: Live,
    task: string,
    message?: SDKTaskNotificationMessage,
  ) {
    const stop = q.stops.get(task)
    if (stop === undefined) return
    q.stops.delete(task)
    if (q.over || q.ending || q !== current || q.stopped.has(task)) return
    if (q.tasks.some((one) => one.id === task)) q.stopped.add(task)
    const known = q.known.get(task)
    q.known.delete(task)
    sink.taskStopped({
      task,
      description: stop.description,
      ...(known === undefined ? {} : factsOf(task, known, message)),
    })
  }

  /** What the thread keeps of the end of a task. */
  function factsOf(
    task: string,
    { startedAt, command, output, listed }: KnownTask,
    message?: SDKTaskNotificationMessage,
  ): TaskEndFacts {
    const facts = {
      command,
      durationMs: message?.usage?.duration_ms ?? now() - startedAt,
    }
    // The file of an agent is its transcript, so its last words stand in.
    if (listed?.kind === "agent") {
      const words = message?.summary.trim() ?? ""
      return {
        ...facts,
        output:
          words === ""
            ? null
            : hideSecrets(words, secretForms(secretsOf(process.env))),
      }
    }
    // The notice of some ends names no file.
    const path = message?.output_file || output
    const read = path === null ? null : readTaskOutput(path, task)
    return { ...facts, ...(read ?? { output: null }) }
  }

  /**
   * A task ended by itself: the row in the thread names it and shows how it
   * ended. A task that was never in the list held its call open, and the
   * call shows its end.
   */
  function tellTaskEnd(
    q: Live,
    message: SDKTaskNotificationMessage,
    status: "completed" | "failed",
  ) {
    const task = message.task_id
    const known = q.known.get(task)
    q.known.delete(task)
    if (known?.listed == null || q !== current || q.ending) return
    const exit = EXIT_CODE.exec(message.summary.trim())?.[1]
    sink.taskEnded({
      task,
      ...known.listed,
      status,
      exitCode: exit === undefined ? null : Number(exit),
      ...factsOf(task, known, message),
    })
  }

  /** The live lines of a command go into the row of its own call. */
  function showLines(q: Live, call: string, lines: LiveLines | null) {
    const turn = q.turn
    const step = turn?.steps.get(call)
    // The turn of the call ended, or it waits for the queue.
    if (turn === null || step === undefined) return
    sink.live(turn.id, {
      type: "tool.output",
      step,
      toolUseId: call,
      text: lines?.text ?? "",
      ...(lines === null
        ? { last: true as const }
        : lines.part === "end"
          ? { cut: true as const }
          : lines.part === "all"
            ? { replace: true as const }
            : {}),
      stored: false,
    })
  }

  /** Keeps what the stream tells of the tasks before their notices. */
  function noteTasks(q: Live, message: SDKMessage) {
    if (message.type === "system" && message.subtype === "task_started") {
      const { task_id: task, tool_use_id: call = null } = message
      const before = q.known.get(task)
      q.known.set(task, {
        startedAt: before?.startedAt ?? now(),
        call,
        command: call === null ? null : (q.commands.get(call) ?? null),
        output: before?.output ?? null,
        listed: before?.listed ?? null,
      })
      // A command in the background gave its result already, so its row ended.
      // A subagent that goes on after the turn has no open row.
      if (
        call !== null &&
        message.task_type === "local_bash" &&
        message.is_backgrounded !== true &&
        q.turn?.stopped === false &&
        q.turn.steps.has(call)
      ) {
        q.lines.start(call, task)
      }
      return
    }
    if (message.type !== "assistant" && message.type !== "user") return
    const { content } = message.message
    if (typeof content === "string") return
    for (const block of content) {
      if (block.type === "tool_use" && block.name === "Bash") {
        const command = toJsonObject(block.input as Record<string, unknown>)[
          "command"
        ]
        if (typeof command === "string") q.commands.set(block.id, command)
      } else if (block.type === "tool_result") {
        // The task of the call has its command now.
        q.commands.delete(block.tool_use_id)
        q.lines.end(block.tool_use_id)
        const text = resultText(block.content)
        for (const [task, known] of q.known) {
          if (known.call !== block.tool_use_id) continue
          const end = text.indexOf(`${task}.output`)
          const start = text.lastIndexOf(OUTPUT_FILE, end)
          if (end === -1 || start === -1) continue
          known.output =
            text.slice(start + OUTPUT_FILE.length, end) + `${task}.output`
        }
      }
    }
  }

  // The owner sees why a task went away (thread screens issue 13): the
  // thread host writes one `tasks.ended` entry for the tasks that the end
  // of this query takes with it.
  function tellEnded(q: Live, cause: EndCause) {
    if (q.tasks.length === 0) return
    sink.tasksEnded({
      ...cause,
      tasks: q.tasks.map(({ id, kind, description }) => ({
        id,
        kind,
        description,
      })),
    })
  }

  function tookTask(turn: Turn, taken: boolean) {
    const waiting = turn.waiting
    turn.waiting = null
    turn.take()
    // A message of the owner took its messages, and the turn is gone.
    if (waiting === null || turn.finished) return
    const q = turn.live
    if (!taken) {
      drop(turn)
      // The host stopped. An interrupt ends the turn, so no tool of it runs
      // with no owner to see it.
      if (!q.over && !waiting.some((message) => message.type === "result")) {
        q.orphan = true
        void q.query?.interrupt().catch(() => undefined)
      }
      rest(q)
      return
    }
    for (const message of waiting) {
      if (turn.finished) break
      onMessage(turn, message)
    }
    // The stream ended before the queue took the turn.
    if (q.over && !turn.finished) {
      settle(turn)
      endAtStreamEnd(turn, q.failure)
    }
  }

  // A task turn that no turn of the thread runs leaves the driver.
  function drop(turn: Turn) {
    turn.finished = true
    turns.delete(turn.id)
    if (steerable === turn) steerable = null
    if (turn.live.turn === turn) turn.live.turn = null
    turn.end()
  }

  /**
   * A message of the owner that starts a turn while a task turn waits for
   * the queue: the queue started it first, so the task turn is gone, and
   * its messages belong to the turn of the message (the read-back rule of
   * runner spec 5.3).
   */
  function adopt(q: Live): { mapper: Mapper | null; messages: SDKMessage[] } {
    const own = q.turn
    if (own !== null && own.waiting !== null) {
      const messages = own.waiting
      own.waiting = null
      drop(own)
      own.take()
      return { mapper: own.mapper, messages }
    }
    const messages = q.early ?? []
    q.early = null
    q.notice = false
    clearTimeout(q.ownTimer)
    return { mapper: null, messages }
  }

  function onMessage(turn: Turn, message: SDKMessage) {
    const mapper = turn.mapper
    if (mapper === null) return
    const uuid = readMessageOf(message)
    const draft = uuid === undefined ? undefined : turn.unread.get(uuid)
    if (uuid !== undefined && draft !== undefined) {
      turn.unread.delete(uuid)
      if (uuid !== turn.prompt) {
        sink.event(turn.id, { type: "steer.read", id: draft })
      }
      // A new turn took the message. Its answer can take as long as it
      // needs, and an earlier result cannot stand in for it on exit.
      clearTimeout(turn.readTimer)
      turn.readTimer = undefined
      turn.final = false
    }
    if (isModelCall(message)) turn.called = true
    if (message.type === "system" && message.subtype === "init") {
      session = {
        sessionId: message.session_id,
        nextStep: mapper.state().nextStep,
        ...(session?.ownModel === true || turn.live.options.model !== undefined
          ? { ownModel: true }
          : {}),
      }
      sink.saved({ ...session })
    }
    const kept: ResultEvent | null = turn.result
    for (const event of mapper.map(message)) take(turn, event)
    if (message.type !== "result") return
    if (turn.toDefault) {
      turn.toDefault = false
      followDefault(turn.live)
    }
    const noQueue = (message.queued_turn_count ?? 0) === 0
    // Leave stdin open for a late steer, but never wait forever for an idle
    // CLI. Another notice must not extend the deadline.
    if (noQueue && turn.unread.size > 0 && turn.readTimer === undefined) {
      turn.readTimer = setTimeout(() => {
        settle(turn)
        const answer: ResultEvent | null = turn.result
        if (turn.unread.has(turn.prompt) || !turn.final || answer === null) {
          unanswered(turn, null)
          return
        }
        // Only steers wait: the turn has its answer, and the queue sends
        // them again. A Claude Code that did not read them is stuck, so the
        // next message starts a new one.
        finish(turn, answer)
        if (!turn.live.over) end(turn.live)
      }, readBackGraceMs)
    }
    const reason = message.terminal_reason ?? message.stop_reason
    const calledSince = turn.called
    turn.called = false
    // The replay of a defer at the start of a resumed stream. Its result is
    // not the result of this turn. Nor is the result of a turn that Claude
    // Code gives by itself, before the answer, for a background task: a
    // resume of a session whose shell the last query stopped starts with
    // one, an empty result with no model call (measured on claude 2.1.332).
    // A notice turn with a model call counts only after the read-back of
    // the prompt: then it holds the prompt.
    if (
      turn.unread.has(turn.prompt) ||
      reason === "tool_deferred_unavailable" ||
      (message.origin?.kind === "task-notification" &&
        !turn.answered &&
        !calledSince)
    ) {
      turn.result = kept
      return
    }
    turn.answered = true
    turn.final = noQueue
    const answer: ResultEvent | null = turn.result
    if (turn.stopped) {
      // The first result after a stop ends the turn: the interrupt result,
      // or an answer that came before Claude Code read the stop. The host
      // wrote `run.cancel` by then, so the result reads as stopped.
      settle(turn)
      finish(
        turn,
        answer === null
          ? endResult("driver_stopped", "The turn was stopped.")
          : stoppedResult(answer),
      )
      return
    }
    // A user message that no turn took yet gets a turn of its own. A
    // background subagent keeps the turn open.
    const done = turn.final && turn.unread.size === 0
    const agents = mapper.state().backgroundAgents?.length ?? 0
    if (done && answer !== null && agents === 0) {
      settle(turn)
      finish(turn, answer)
    }
  }

  /** The cause of a failure. One of the sandbox makes the runner check again. */
  function startFailure(failure: unknown): string {
    if (config.folderless && sandboxUnavailable(failure)) {
      config.onNoSandbox?.()
    }
    return causeOf(failure, config.folderless)
  }

  /**
   * The result of a turn whose Claude Code ended while a subagent still
   * worked in the background. The answer came before the report of the
   * subagent, so the turn is not done. It keeps the usage and the cost.
   */
  function lostAgentsResult(
    result: ResultEvent,
    failure: unknown,
  ): ResultEvent {
    const lost = "Claude Code ended before its subagent was done"
    return {
      ...result,
      status: "error",
      subtype: "driver_failed",
      stopReason: null,
      terminalReason: null,
      errors: [
        failure === null ? `${lost}.` : `${lost}: ${startFailure(failure)}`,
      ],
    }
  }

  // The turn fails and names each message that Claude Code never read.
  // A failure of Claude Code comes first: the thread shows the first error,
  // and Claude Code, the Agent SDK and Codex CLI each lead with the cause.
  function unanswered(turn: Turn, failure: unknown) {
    const missing = Array.from(turn.unread, ([uuid, id]) =>
      uuid === turn.prompt ? `Prompt ${id}` : `Steer ${id}`,
    )
    const unread = `${missing.join(", ")} got no answer from Claude Code.`
    finish(
      turn,
      failure === null || turn.live.abort.signal.aborted
        ? endResult("driver_failed", unread)
        : endResult("driver_failed", startFailure(failure), unread),
    )
    // A Claude Code that did not read a message is stuck: the next message
    // starts a new one.
    if (!turn.live.over) end(turn.live)
  }

  // The stream ended before the turn did.
  function endAtStreamEnd(turn: Turn, failure: unknown) {
    const result: ResultEvent | null = turn.result
    if (result !== null && turn.stopped) {
      finish(turn, stoppedResult(result))
    } else if (!turn.stopped && turn.unread.has(turn.prompt)) {
      unanswered(turn, failure)
    } else if (result !== null && turn.final) {
      // An abort of the runner is no failure: it ended Claude Code itself.
      const lost = turn.lostAgents && !turn.live.abort.signal.aborted
      finish(turn, lost ? lostAgentsResult(result, failure) : result)
    } else if (turn.stopped) {
      finish(
        turn,
        endResult(
          "driver_stopped",
          "The turn was stopped before Claude Code gave a result.",
        ),
      )
    } else {
      finish(
        turn,
        endResult(
          "driver_failed",
          failure === null
            ? "The Claude Code process ended with no result."
            : startFailure(failure),
        ),
      )
    }
  }

  /**
   * Makes the folder of the copies, and says whether it is a real folder.
   * The agent can put a file or a link in its place: a file blocks no turn,
   * and a link found by this check never goes into `additionalDirectories`,
   * where it would let the agent read what it names. The check holds only
   * at the time it runs: a swap of the folder for a link after it stays
   * possible.
   */
  function filesFolder(): string | null {
    const files = config.files
    if (files === undefined) return null
    try {
      mkdirSync(files, { recursive: true, mode: 0o700 })
      return lstatSync(files).isDirectory() ? files : null
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "EEXIST" || code === "ENOTDIR") return null
      throw error
    }
  }

  // Once for the driver: the data folder of the runner does not move while
  // it runs. The places where a written file runs code later get their
  // rules too (runner spec 5.9, issue 26). Their real paths are read as the
  // driver of the thread starts, and the rule of each path as given holds
  // whatever a link does later.
  const fixedDeny = [
    ...denyWrite(config.dataFolder, config.realDataFolder),
    ...denyLaterRun(),
  ]
  // The git folders of the thread's checkout and the files that the global
  // git config includes, read once with the runner's git at the first query
  // of the driver. Not as the driver starts: the runner opens the driver of
  // each thread at its start, and the read runs git several times. Each
  // later query reuses the read. It rejects only for a git config that the
  // runner cannot read. That turn ends with the reason, and the next query
  // reads again, so a fixed config needs no restart of the runner.
  // A worktree that the thread host makes before the first turn may not
  // exist yet: a read of a folder that is missing is not kept, so the next
  // query reads the git folders of the worktree once it exists.
  let checkoutDeny: Promise<string[]> | null = null

  /** The `run` server of the turn that starts now, or null. */
  function runUrl(): string | null {
    return config.threadTools?.urls.run ?? null
  }

  function serverConfig(url: string): McpHttpServerConfig {
    const headers = {
      Authorization: `Bearer ${config.threadTools?.token ?? ""}`,
    }
    return { type: "http", url, headers, timeout: 3_900_000 }
  }

  /**
   * The `run` server as Claude Code gets it. The first message can name its
   * tools, so they are in the prompt and not behind the tool search.
   */
  function runServer(url: string | null): Record<string, McpHttpServerConfig> {
    return url === null
      ? {}
      : { run: { ...serverConfig(url), alwaysLoad: true } }
  }

  /**
   * Gives a live process the `run` server of the turn that starts, or takes
   * it away. A new process would end the background tasks of the thread.
   * Claude Code drops only a server that an earlier call named, so one of
   * the start of the process goes in two calls (measured on claude 2.1.332).
   * A change that fails is only a missing tool: the turn goes on, and the
   * tool server refuses a tool that the turn does not have.
   */
  function serveRun(q: Live, url: string | null): Promise<boolean> {
    const link = q.changes.then(async () => {
      const running = q.query
      if (running === null || url === q.run) return
      const before = runServer(q.run)
      if (url === null) q.run = null
      if (url === null && !q.runNamed) await running.setMcpServers(before)
      const { errors } = await running.setMcpServers(runServer(url))
      q.runNamed = true
      if (errors.run !== undefined) throw new Error(errors.run)
      q.run = url
    })
    q.changes = link.catch(() => {
      console.error("Claude Code did not take the tools of an automation.")
    })
    return settles(link)
  }

  function queryOptions(
    q: Live,
    resume: string | null,
    files: string | null,
    deny: string[],
  ): Options {
    const thread = q.options
    q.project = config.projectSettings()
    // The tool server (tools for threads spec, section 5.4). `initialize`
    // sends the servers with their header over stdin: the default `argv`
    // puts the token on the command line, where each user of the Mac reads
    // it. The timeout of 65m is above the longest `thread.wait` of 60m.
    // `allowedTools` pre-approves the tools: the server itself refuses a
    // tool that changes something in the narrowest mode.
    const tools = config.threadTools
    const served =
      tools === undefined
        ? []
        : servedTools(tools).filter(({ name }) => name !== "run")
    q.run = runUrl()
    return {
      cwd: config.cwd,
      ...(config.projectConfigRoot === undefined
        ? {}
        : { projectConfigRoot: config.projectConfigRoot }),
      ...(files === null ? {} : { additionalDirectories: [files] }),
      // The data folder stays outside every folder the agent can write
      // (runner spec 5.9). A deny rule holds in every mode, bypass too, and
      // Claude Code adds it to the write rules of the Bash sandbox. The
      // flag settings join the settings of the owner, so their rules stay.
      settings: config.folderless
        ? {
            // A thread with no folder (issue 29, case 2): each Bash command
            // runs in the sandbox, which lets it write only in `cwd` and
            // the copies, and cannot leave it. A file tool writes only
            // there too, in every mode. Where the sandbox cannot start,
            // Claude Code refuses to start (`failIfUnavailable`).
            permissions: { deny, blockWritesOutsideWorkingDirectories: true },
            sandbox: FOLDERLESS_SANDBOX,
            ...ASK_IN_PLAN,
          }
        : { permissions: { deny }, ...ASK_IN_PLAN },
      // The settings of the owner, as Claude Code in the same folder loads
      // them. The default of the SDK, said out loud (runner spec 5.3). A
      // thread with no folder loads the user settings only (spec 5.11).
      settingSources: q.project ? ["user", "project", "local"] : ["user"],
      includePartialMessages: true,
      // Claude Code writes the cause of a failed start into an error result,
      // which the SDK throws, and not only into stderr, which the spawn below
      // leaves on the runner log (`CLAUDE_CODE_STARTUP_FAILURE_RESULTS` of
      // `SDKResultError.startup_failure_reason`). A set `env`
      // replaces the env of the process, and the SDK default is
      // `process.env` (`Options.env`), so this keeps the env of the runner.
      // The spawn adds its own keys on top of it.
      env: { ...process.env, CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1" },
      // Claude Code reads back each user message as it takes it into a turn.
      extraArgs: { "replay-user-messages": null },
      // No perTaskStopAffordance: with it, an interrupt spares background
      // agents and workflows, which then run on with no turn of the
      // thread. A shell lives on without it (the measure of runner issue
      // 15). Runner issue 16 left it off, so a cancel ends a subagent.
      abortController: q.abort,
      canUseTool: canUseTool(q),
      hooks: {
        PreToolUse: [
          { hooks: [beginHook(q)] },
          { matcher: TOOL_MATCHER, hooks: [modeHook(q)] },
          { matcher: RUN_MATCHER, hooks: [runHook(q)] },
          { matcher: "^Bash$", hooks: [placeHook] },
        ],
        PostModelSwitch: [{ hooks: [modelHook(q)] }],
      },
      spawnClaudeCodeProcess: spawnInGroup(
        (group) => {
          q.groups.push(group)
          sink.process(q.first, group.pgid)
        },
        config.records === undefined ? {} : { records: config.records },
      ),
      ...(thread.mode === undefined ? {} : { permissionMode: thread.mode }),
      ...(thread.mode === "bypassPermissions"
        ? { allowDangerouslySkipPermissions: true }
        : {}),
      // Claude Code keeps no effort in a session, so each query sends it.
      ...(thread.effort === undefined ? {} : { effort: thread.effort }),
      // With no model, Claude Code picks its default for a new session, and
      // goes on with the last model of a session that it resumes (measured on
      // claude 2.1.332), so `resumedDefault` names the default then.
      ...(thread.model === undefined
        ? resumedDefault(resume)
        : { model: thread.model }),
      ...(resume === null ? {} : { resume }),
      ...(config.pathToClaudeCodeExecutable === undefined
        ? {}
        : { pathToClaudeCodeExecutable: config.pathToClaudeCodeExecutable }),
      ...(tools === undefined
        ? {}
        : {
            mcpServers: {
              ...Object.fromEntries(
                served.map(({ name, url }) => [name, serverConfig(url)]),
              ),
              ...runServer(q.run),
            },
            mcpServersDelivery: "initialize",
            // The tools check the mode and ask the owner themselves, and
            // chat.show checks its path itself (runner spec 5.10). See
            // shadow-warning.ts for the warning that the SDK gives here. Only
            // the servers of the runner get a rule: a server of the owner
            // can have the name of one that the runner does not serve now.
            allowedTools: served.map(({ name }) => toolRule(name)),
          }),
    }
  }

  // Claude Code exits when its input closes. A process that still runs
  // after the grace time gets killed with its group, and the wait after the
  // kill has the same limit. Then the background shells that Claude Code
  // left (runner issue 06, the measure) and the rest of its group end. The
  // host learns the exit and the end, so it keeps the group only while the
  // group can still exist, with the exit as its bound.
  async function exitOf(q: Live, group: SpawnedGroup) {
    let exited = await within(group.exited, exitGraceMs)
    if (!exited) {
      killGroup(group.pgid)
      exited = await within(group.exited, exitGraceMs)
    }
    // Claude Code is gone, so no process of it starts after now.
    const at = Date.now()
    const left = await endProcessGroup(group.pgid, {
      since: group.since,
      until: at,
      timeoutMs: exitGraceMs,
      ...(config.records === undefined ? {} : { records: config.records }),
    })
    // A leader that still runs can start a process after `at`: the host
    // then bounds the group by the time of its own end.
    if (exited) {
      sink.exited(q.first, group.pgid, { at, gone: left.length === 0 })
    }
  }

  // A query that never started is over: nothing joins it or waits for it.
  function noQuery(q: Live) {
    q.over = true
    clearTimeout(q.hang)
    q.input.close()
  }

  // `from` is the saved data of a resume. It becomes the session only here,
  // after the query before it ended, so the tail of a stopped turn cannot
  // write its own step count into it. A fresh session has no id yet, and
  // its steps go on after those of the thread. The save of that makes a
  // turn after a restart start no older session.
  async function run(q: Live, from: ClaudeData | "fresh" | null) {
    if (from === "fresh") {
      session = { sessionId: "", nextStep: session?.nextStep ?? 1 }
      sink.saved({ ...session })
    } else if (from !== null) session = { ...from }
    // A stop before the query started ended the turn: no query starts.
    if (q.turn === null) return noQuery(q)
    q.turn.mapper = mapperOf(q)
    let failure: unknown = null
    try {
      // Claude Code takes a folder in `additionalDirectories` only when it
      // exists. A steer or a later turn in the live query can bring the
      // first file of the thread.
      const files = filesFolder()
      q.files = files
      await config.beforeQuery?.()
      const read =
        checkoutDeny ??
        sharedCheckoutDeny(config.cwd).catch((error: unknown) => {
          checkoutDeny = null
          throw error
        })
      if (checkoutDeny === null && existsSync(config.cwd)) checkoutDeny = read
      const deny = [...fixedDeny, ...(await read)]
      // A stop during the restore of the CLI starts no query.
      if (q.turn === null) return noQuery(q)
      // The query starts with the options of now. An option change between
      // `begin` and here found no query to take it, and a live change that
      // Claude Code refuses would leave the turn in the mode that the owner
      // left. No await between this read and `q.query`, so no change falls
      // in a gap.
      const options = { ...config.options() }
      q.options = options
      q.bypass = options.mode === "bypassPermissions"
      quietExpectedShadow()
      const resume = session?.sessionId || null
      const started = queryOptions(q, resume, files, deny)
      // A resumed session with no name goes on with its last model, which
      // can be an older default.
      q.asksDefault =
        options.model === undefined &&
        (resume === null || started.model !== undefined)
          ? defaultKey(settingsFolder())
          : null
      readModels()
      const running = query({ prompt: q.input.iterable, options: started })
      q.query = running
      // The rows of the slash menu come from the start of the query, and
      // their tags from its `init` message (commands.ts).
      const commandList = makeCommandList(config.folder, (list) =>
        sink.commands(list),
      )
      const reported = planLimits.agent("claude")
      limits = reported
      running
        .initializationResult()
        .then((result) => {
          // It comes before the first message of the turn.
          reported.signedIn(claudeAccount(result.account))
          return commandList.rows(result.commands)
        })
        .catch((error: unknown) => {
          if (q.abort.signal.aborted || commandsFailed) return
          commandsFailed = true
          console.error("The slash menu could not read the commands.", error)
        })
      for await (const message of running) {
        // A message only narrows the mode. It can come after a newer mode
        // that a hook gave: the SDK queues each message, while it answers
        // a hook at once. The hook before each thread tool widens it again.
        noteTasks(q, message)
        const mode = permissionModeOf(message)
        if (mode !== null) {
          countFree(mode)
          reportMode(q, narrowest(q.mode, mode))
        }
        // A status message holds a mode that the main agent took by itself.
        // The setting of the thread follows it, in the order of the stream.
        if (
          mode !== null &&
          message.type === "system" &&
          message.subtype === "status" &&
          isClaudeMode(mode) &&
          mode !== q.options.mode
        ) {
          // The options take the mode that Claude Code reports, so a later
          // change of the owner compares with the true mode. Two cases keep
          // no mode, as the setting does, so the next message of the owner
          // joins the process, and its tasks live on. Options with no mode
          // take only plan: Claude Code whose settings start it in
          // plan reports the mode that it leaves plan for (measured on
          // claude 2.1.332). A process that started with no mode and leaves
          // the plan mode that it took goes back to no mode, unless the
          // owner gave it a mode before that plan (`prePlan`).
          const { mode: was, ...noMode } = q.options
          let next: ClaudeThreadOptions["mode"] = mode
          if (mode === PLAN_MODE) q.prePlan = was
          else if (was === undefined) next = undefined
          else if (was === PLAN_MODE) {
            if (q.prePlan === undefined && options.mode === undefined) {
              next = undefined
            }
            q.prePlan = undefined
          }
          q.options = next === undefined ? noMode : { ...noMode, mode: next }
          sink.modeChanged(mode)
        }
        if (
          message.type === "system" &&
          message.subtype === "background_tasks_changed"
        ) {
          setTasks(q, tasksOf(q, message.tasks))
          rest(q)
          continue
        }
        // The stop of the owner took effect, also after the stop grace: one
        // stop line names the task (thread screens issue 13). A task that
        // stopped by itself, as at a restart of the worker, gets none.
        // A task that ended by itself while a stop was out takes no line
        // when its stop answers after: the notice says how it ended. The
        // driver keys this on the notice and not on the list, because the
        // order of the list and the answer of a stop is not measured.
        if (
          message.type === "system" &&
          message.subtype === "task_notification"
        ) {
          const { status, task_id: task } = message
          if (status === "stopped") {
            tellStopped(q, task, message)
            q.known.delete(task)
          } else {
            q.stops.delete(task)
            // The host queues this entry before `begin` of the task turn,
            // so the row comes above the turn that it starts.
            tellTaskEnd(q, message, status)
          }
        }
        if (message.type === "system" && message.subtype === "init") {
          // A turn that names no model runs the default of Claude Code.
          if (q.asksDefault !== null) {
            reportDefaultModel(q.asksDefault, message.model)
          }
          // Only the first turn: Claude Code can fall back to another model.
          q.asksDefault = null
          readModels()
          commandList.tags({
            skills: message.skills,
            terminal: message.terminal_slash_commands ?? [],
          })
        }
        // Claude Code sends the whole list again, and the SDK says to
        // replace the list with it.
        if (
          message.type === "system" &&
          message.subtype === "commands_changed"
        ) {
          commandList.rows(message.commands)
        }
        const turn = q.turn
        if (turn === null) onOwnTurn(q, message)
        else if (turn.waiting !== null) turn.waiting.push(message)
        else onMessage(turn, message)
        if (message.type === "result") q.costBase = message.total_cost_usd
      }
    } catch (error) {
      failure = error
    }
    // The stream ended: the next query has no process to wait for.
    q.over = true
    q.lines.endAll()
    q.failure = failure
    clearTimeout(q.hang)
    clearTimeout(q.ownTimer)
    q.input.close()
    setTasks(q, [])
    // A task turn that waits for the queue ends when the queue took it.
    const turn = q.turn?.waiting === null ? q.turn : null
    if (turn !== null && !turn.finished) settle(turn)
    await Promise.all(q.groups.map((group) => exitOf(q, group)))
    if (turn !== null && !turn.finished) endAtStreamEnd(turn, failure)
  }

  // A task turn has no message.
  function makeTurn(
    id: string,
    q: Live,
    message: Message | null,
    ready?: Promise<unknown>,
  ): Turn {
    const { promise: ended, resolve: end } = Promise.withResolvers<void>()
    const { promise: taken, resolve: take } = Promise.withResolvers<void>()
    // Claude Code keeps the uuid in the session, so the id of the turn finds
    // the message again for `fork`. The queue makes each id with randomUUID.
    const prompt: UUID = isUuid(id) ? id : randomUUID()
    const turn: Turn = {
      id,
      live: q,
      prompt,
      waiting: null,
      taken,
      take,
      stopped: false,
      finished: false,
      unread: new Map(message === null ? [] : [[prompt, message.id]]),
      grace: undefined,
      readTimer: undefined,
      steps: new Map(),
      began: new Set(),
      asked: new Set(),
      mapper: null,
      result: null,
      final: false,
      lostAgents: false,
      answered: false,
      called: false,
      toDefault: isDefaultCommand(message?.content),
      sent: null,
      ended,
      end,
    }
    turns.set(id, turn)
    steerable = turn
    q.turn = turn
    // A turn in the live query runs in the mode that Claude Code is in, also
    // one that it entered by itself in an earlier turn.
    if (q.mode !== null) sink.mode(id, q.mode)
    if (message !== null) {
      const send = () => {
        if (turn.finished || turn.stopped || !q.input.open) return
        q.input.push(userMessage(message.content, { uuid: prompt }))
      }
      if (ready === undefined) send()
      else turn.sent = ready.then(send)
    }
    return turn
  }

  // A live query takes the next message while its input is open, also
  // while a task turn waits for the queue.
  function joinable(q: Live | null): q is Live {
    return (
      q !== null &&
      q.query !== null &&
      (q.turn === null || q.turn.waiting !== null) &&
      q.input.open &&
      !q.ending &&
      !q.over
    )
  }

  // Every change of the options of a query runs in one chain, in order. A
  // link reads the options when it runs, not when it joins the chain, so an
  // older choice never lands after a newer one. A link that outlives the
  // grace time of its caller still ends before the next link starts.
  function change(q: Live, pick: () => ClaudeThreadOptions): Promise<void> {
    const link = q.changes.then(() => apply(q, pick()))
    q.changes = link.catch(() => undefined)
    return link
  }

  // Claude Code takes a new model, mode or effort while it runs. Only the
  // mode bypassPermissions needs a flag at the start: a query without it
  // refuses that mode (measured on claude 2.1.332). Only `change` calls it.
  async function apply(q: Live, options: ClaudeThreadOptions) {
    const running = q.query
    if (running === null) return
    // Each value that Claude Code took counts at once, so a later call
    // that fails leaves q.options true to the process.
    if (options.model !== q.options.model) {
      await running.setModel(options.model)
      q.options = { ...q.options, model: options.model }
      keepOwnModel()
    }
    if (options.mode !== q.options.mode) {
      const asked = options.mode ?? "default"
      // Claude Code answers with the mode now in effect, which is not
      // always the one asked for (sdk.d.ts).
      // Before the change, for a grant that the owner gave already, and after
      // it, for one that they give in between.
      countFree(asked)
      const answer = await running.setPermissionMode(asked)
      countFree(asked)
      q.options = { ...q.options, mode: options.mode }
      const resolved: unknown = answer?.mode
      reportMode(q, typeof resolved === "string" ? resolved : asked)
    }
    if (options.effort !== q.options.effort) {
      await running.applyFlagSettings({ effortLevel: options.effort ?? null })
      q.options = { ...q.options, effort: options.effort }
    }
  }

  // A value that goes back to unset means "Claude decides": the default of
  // the settings that a new process reads. A live process cannot go back
  // to it, so a new process starts, as for the mode bypassPermissions.
  //
  // The folder of the copies counts too: the agent can put a link in its
  // place after a turn, and a process keeps the folder that it started with
  // in `additionalDirectories`.
  function newProcessCause(
    q: Live,
    options: ClaudeThreadOptions,
    files: string | null,
  ): EndCause | null {
    if (files !== q.files) return { reason: "folder" }
    const waiting = waitingOptions(q, options)
    return waiting.length === 0 ? null : { reason: "option", options: waiting }
  }

  // The options whose change only a new process can take, in the order of
  // the composer.
  function waitingOptions(q: Live, options: ClaudeThreadOptions): string[] {
    const was = q.options
    return [
      ...(was.model !== undefined && options.model === undefined
        ? ["model"]
        : []),
      ...((options.mode === "bypassPermissions" && !q.bypass) ||
      (was.mode !== undefined && options.mode === undefined)
        ? ["mode"]
        : []),
      ...(was.effort !== undefined && options.effort === undefined
        ? ["effort"]
        : []),
    ]
  }

  // Whether the next turn can go into the live query. A change that
  // Claude Code refuses ends it, so the thread is never stuck on it. The
  // agent can swap the folder of the copies for a link during the changes,
  // so the check of the folder runs again after them: the gap is then no
  // wider than at the start of a new process.
  // It gives null when the turn joins, or why it needs a new process.
  async function joins(
    q: Live,
    options: ClaudeThreadOptions,
  ): Promise<EndCause | null> {
    const cause = newProcessCause(q, options, filesFolder())
    if (cause !== null) return cause
    if (!(await settles(change(q, () => live(q))))) return { reason: "refused" }
    if (filesFolder() !== q.files) return { reason: "folder" }
    return joinable(q) ? null : { reason: "other" }
  }

  function takesInput(id: string): { turn: Turn; q: Live } {
    const turn = turns.get(id)
    const q = turn?.live
    if (
      turn === undefined ||
      q === undefined ||
      turn.stopped ||
      !q.input.open
    ) {
      throw new Error(`The turn ${id} takes no more input.`)
    }
    return { turn, q }
  }

  // It throws before it changes any state, so a rejected request did nothing.
  async function begin(
    id: string,
    message: Message,
    from: ClaudeData | "fresh" | null,
  ) {
    if (turns.has(id)) throw new Error(`The turn ${id} exists already.`)
    // A task turn that waits for the queue gives way: the queue started
    // this turn first.
    if (steerable !== null && steerable.waiting === null) {
      throw new Error(`The turn ${steerable.id} still runs.`)
    }
    // The options of now decide whether the turn joins the live query. A
    // new query reads them again when it starts (see `run`).
    const options = { ...config.options() }
    const open = current
    if (from === null && joinable(open)) {
      const cause = await joins(open, options)
      if (cause === null) {
        // The next message goes into the live query: no new process. It
        // takes the steps of a turn of Claude Code that ran first.
        const own = adopt(open)
        // The tools of the turn change while its message waits. Claude Code
        // asks the tool server for them, which answers only a turn that the
        // thread runs, so `start` does not wait for it.
        const run = runUrl()
        const ready =
          run === open.run ? undefined : later(() => serveRun(open, run))
        const turn = makeTurn(id, open, message, ready)
        turn.mapper = own.mapper ?? mapperOf(open)
        for (const early of own.messages) {
          if (turn.finished) break
          onMessage(turn, early)
        }
        return
      }
      // A new process: the tasks of the live query end.
      tellEnded(open, cause)
      end(open)
    } else if (from !== null && open !== null && !open.over) {
      // A resume names a saved session, and a fresh one is new: the live
      // query of another one ends, and the owner sees which tasks went
      // with it.
      tellEnded(open, { reason: from === "fresh" ? "session" : "resume" })
      end(open)
    }
    const q: Live = {
      first: id,
      options,
      bypass: options.mode === "bypassPermissions",
      asksDefault: null,
      mode: null,
      files: null,
      run: null,
      runNamed: false,
      project: false,
      input: makeInput<SDKUserMessage>(),
      abort: new AbortController(),
      query: null,
      groups: [],
      tasks: [],
      stops: new Map(),
      commands: new Map(),
      known: new Map(),
      lines: makeLiveLines(
        (task) => taskOutput(q.query, task),
        (call, lines) => showLines(q, call, lines),
        timers,
      ),
      stopped: new Set(),
      costBase: 0,
      turn: null,
      notice: false,
      ownTimer: undefined,
      early: null,
      orphan: false,
      failure: null,
      ending: false,
      changes: Promise.resolve(),
      over: false,
      hang: undefined,
      before: open,
      done: Promise.resolve(),
    }
    makeTurn(id, q, message)
    current = q
    // The new process takes each option that waited for it.
    sink.pending([])
    // The tasks of the query before end with it.
    if (open !== null && open.tasks.length > 0) sink.tasks([])
    // The process of the query before still runs: it is about to exit. The
    // query of this turn waits for that end, so two Claude Code processes
    // never write one session.
    q.done = last.then(() => run(q, from)).catch(() => undefined)
    last = q.done
  }

  return {
    modes: claudeModes,
    // The default row names the model that Claude Code runs, as "Opus 5.5".
    get models() {
      return models
    },
    attachments: true,
    steers: true,
    async start(turn, message: DriverDraft, setup) {
      const content = await userContent(message)
      // The query goes on in the session of the turn before, which may
      // still end now: run() reads the session after that end.
      await begin(
        turn,
        { id: message.id, content },
        setup?.session === "fresh" ? "fresh" : null,
      )
    },
    async resume(turn, data, note) {
      if (!isClaudeData(data) || data.sessionId === "") {
        throw new Error("The saved data names no Claude session.")
      }
      await begin(
        turn,
        { id: turn, content: note },
        {
          sessionId: data.sessionId,
          nextStep: data.nextStep,
          ...(data.ownModel === true ? { ownModel: true } : {}),
        },
      )
    },
    async steer(id, message: DriverDraft) {
      takesInput(id)
      const content = await userContent(message)
      await turns.get(id)?.sent
      // The turn can end while the driver reads an image.
      const { turn, q } = takesInput(id)
      // A fresh uuid for each user message: its read-back names it.
      const uuid: UUID = randomUUID()
      turn.unread.set(uuid, message.id)
      turn.toDefault ||= isDefaultCommand(content)
      q.input.push(userMessage(content, { uuid, priority: "next" }))
    },
    // It resolves when the turn has ended, also for a second stop of a turn
    // that still ends.
    async stop(id) {
      const turn = turns.get(id)
      if (turn === undefined) return
      if (!turn.stopped) {
        turn.stopped = true
        if (steerable === turn) steerable = null
        const q = turn.live
        q.lines.endAll()
        const running = q.query
        if (running === null) {
          // No query yet: Claude Code never got the message.
          finish(turn, endResult("driver_stopped", "The turn was stopped."))
          // The query before has no task, or this one would have joined
          // it, so it ends now, not after the exit grace.
          if (running === null && q.before?.input.open === false) {
            q.before.abort.abort()
          }
        } else {
          // An interrupt stops the turn and leaves the tasks. A turn that
          // takes too long to end gets aborted, which kills the process.
          turn.grace = setTimeout(() => q.abort.abort(), graceMs)
          // An interrupt while Claude Code is idle gives no result, as for
          // a message that it has not taken yet (claude 2.1.332).
          const after = () => {
            if (turn.finished || q.abort.signal.aborted) return
            const answer: ResultEvent | null = turn.result
            if (
              !turn.unread.has(turn.prompt) &&
              turn.final &&
              answer !== null
            ) {
              // The turn had its final result and waited only for a
              // background subagent. Claude Code was idle, so the interrupt
              // gives no result: the turn ends with the one it had.
              settle(turn)
              finish(turn, stoppedResult(answer))
            } else if (turn.unread.has(turn.prompt)) {
              finish(
                turn,
                endResult(
                  "driver_stopped",
                  "The turn was stopped before Claude Code gave a result.",
                ),
              )
            } else if (q.tasks.length === 0) {
              // With no task, the input closes, and Claude Code exits after
              // its interrupt result, or with none when it was idle.
              q.input.close()
            }
          }
          void interrupt(running, unreadSteers(turn).length > 0).then(
            after,
            after,
          )
        }
      }
      await turn.ended
      // With no task, the process exits now. The stop waits for it, so a
      // new driver of the thread never resumes the session beside it. A
      // live task keeps it until `endTasks`.
      if (!turn.live.input.open) await turn.live.done
    },
    // It resolves when the process of the live query exited and its group
    // ended (runner spec 5.5).
    async endTasks() {
      if (current !== null && !current.over) end(current)
      await last
    },
    // The owner changed a model, a mode or an effort. The live query takes
    // what a live process can take at once, as Claude Code applies /model
    // and a mode change in its process. So a task turn never runs in a mode
    // that the owner left. It never ends the query: the background tasks
    // of the owner live on, and a change that needs a new process waits for
    // the next message of the owner. A change that Claude Code refuses gets
    // one more try there.
    async optionsChanged() {
      const q = current
      // With no live query, no option waits: the next message starts a
      // process with the options of then.
      if (q === null || q.over || q.ending) {
        sink.pending([])
        return
      }
      if (q.query === null) return
      await settles(change(q, () => live(q)))
      // What the live query cannot take waits for the next message, and
      // the composer says so (thread screens issue 13).
      if (q === current && !q.over && !q.ending) {
        sink.pending(waitingOptions(q, { ...config.options() }))
      }
    },
    // The process and the other tasks live on. Claude Code gives a notice
    // with the status `stopped`, which starts no turn. The answer or the
    // notice, whichever comes first, tells the sink of the stop, with no
    // deadline: a stop that takes effect late still gets its line. It gives
    // false when the task was gone or Claude Code refused the stop, so the
    // owner can stop it again. Each call reaches Claude Code and gives its
    // own answer, so a stop sent again after one that hangs still goes. The
    // guard is on the line: a task gets one, however many stops took.
    async stopTask(task) {
      const q = current
      const running = q?.query
      if (q === null || running == null || q.over) return false
      const known = q.tasks.find((one) => one.id === task)
      if (known === undefined) return false
      const stop = q.stops.get(task) ?? {
        description: known.description,
        out: 0,
      }
      stop.out += 1
      q.stops.set(task, stop)
      return running.stopTask(task).then(
        () => {
          stop.out -= 1
          tellStopped(q, task)
          return true
        },
        () => {
          stop.out -= 1
          // A refusal leaves a stop that is still out to give the line.
          if (stop.out === 0 && q.stops.get(task) === stop) q.stops.delete(task)
          return false
        },
      )
    },
    // The steps of the copy go on from the steps of this thread, so no step
    // of the new thread has the number of a copied one.
    async fork(point, title) {
      const nextStep = session?.nextStep ?? 1
      const sessionId = point === null ? "" : await forkBefore(point, title)
      return {
        sessionId,
        nextStep,
        ...(sessionId !== "" && session?.ownModel === true
          ? { ownModel: true }
          : {}),
      } satisfies ClaudeData
    },
    dropFork: (made) => dropCopy((made as ClaudeData).sessionId),
  }
}

/**
 * A data folder that the deny rule cannot pin. A glob character in a folder
 * above the last one leaves that folder free to move: in a live run of
 * Claude Code 2.1.332, sandboxed Bash moved `d[x]` past the rule
 * `d?x?/runner/**`. The agent could then put a link there, and the runner
 * would open a store that the agent owns.
 */
export class DataFolderRefused extends Error {
  constructor(path: string) {
    super(
      `The data folder ${path} has one of * ? [ ] \\ in a folder above its last one, so the deny rule of a Claude thread cannot hold it. Set TILLER_RUNNER_DATA to a folder with no such character above its last one.`,
    )
    this.name = "DataFolderRefused"
  }
}

/**
 * The `Edit` deny rules for a folder: its path and, when a link sits on the
 * way, its real path. `//` starts an absolute path in a rule of Claude Code.
 * Each path goes through `rulePath`. It throws `DataFolderRefused` for a
 * path that the rule cannot pin.
 */
export function denyWrite(folder: string, real?: string): string[] {
  const paths = [resolvePath(folder)]
  try {
    // `real` is the real path that the runner read at its start. A thread
    // can point a link on the way elsewhere later, so a path read now may
    // name a folder of the agent.
    const resolved = real ?? realpathSync(folder)
    if (resolved !== paths[0]) paths.push(resolved)
  } catch {
    // The runner makes the data folder before a thread starts.
  }
  for (const path of paths) {
    if (globAbove(path)) throw new DataFolderRefused(path)
  }
  return paths.map((path) => `Edit(/${rulePath(path)}/**)`)
}
