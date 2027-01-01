// The Codex driver (more drivers spec, section 5.2). It runs one
// `codex app-server` for each thread and keeps it across turns, so a turn
// needs no cold start and no `thread/resume`. The process ends 2m after the
// last turn ended, or when it exits by itself; the next turn then starts a
// new process that resumes the Codex thread.
//
// A command or a file change approval and a question of Codex go to the
// owner (section 5.5). Each answer that the owner did not give is a decline
// or a cancel: a stop, a closed card and a lost answer never let a command
// run.

import { runnerLineId } from "@jrnxf/tiller/chat/protocol"
import { randomUUID } from "node:crypto"
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { redactedSink, tokenRedactor } from "../../mcp/redact"
import {
  codexModes,
  checkCodex,
  recordCodexLimits,
} from "../../providers/codex"
import {
  AskRefused,
  type Driver,
  type DriverData,
  type DriverSink,
  type ToolServerAccess,
} from "../../queue/types"
import { findRepository } from "../../repositories/git-config"
import { covers, realFolder } from "../../repositories/path"
import { servedKey, servedTools } from "../../tools/tool"
import { agentCallSink } from "../agent-calls"
import { endProcessGroup } from "../claude/process"
import { liveOutputSink } from "../live-output"
import { hideSecrets, secretForms, secretsOf } from "../scrub"
import {
  agentLine,
  approvalAsk,
  type AskingAgent,
  askedCommand,
  COMMAND_KEY,
  type Decision,
  decisionOf,
  declines,
  defaultIdleMs,
  ELICITATION,
  NO_NOTE_LINE,
  NOT_KEPT_LINE,
  noteSteer,
  PERMISSIONS,
  questionPlan,
  questionResult,
  SECRET_LINE,
  TOOL_KEY,
  UNFIT_QUESTION_LINE,
  type Writes,
} from "./asks"
import { endCommands, endLeftovers } from "./commands"
import { configFault, openFault } from "./config-fault"
import { dropCopy, forkBefore } from "./fork"
import {
  codexServerName,
  makeCodexMap,
  noTokens,
  turnMethods,
  type MapOut,
} from "./map"
import { approvalConfig, at, toolConfig } from "./owner-limits"
import { followed } from "./permissions"
import { CodexEnded, startCodex } from "./rpc"
import {
  agentRead,
  agentSource,
  configLayers,
  configRead,
  itemNotice,
  mcpServerStartup,
  mcpServerStatus,
  rateLimitSnapshot,
  resolvedNotice,
  terminalEnd,
  terminalList,
  threadOpened,
  turnNotice,
  turnStarted,
  userMessageNotice,
  type McpServers,
} from "./schema"
import { holdsGrant } from "./steady"
import { callsPlainly, httpsServers, isElsewhere } from "./web-address"
import {
  declineLine,
  permissionWish,
  toolCalls,
  toolWish,
  type Wish,
} from "./wishes"
import { isIdle, itemKey, makeWorkLog, type Work, type WorkLog } from "./work"

import type {
  Draft,
  ResultEvent,
  StoredEventBody,
  TokenCounts,
} from "@jrnxf/tiller/chat/protocol"
import type { z } from "zod"

import type { AgentLimits } from "../../limits"
import type { ThreadSettings } from "../../thread/host"

const defaultStopGraceMs = 5_000
const defaultStartupMs = 60_000
// How long the steers of a turn wait for the answers of Codex, all together.
// A time with no steer that is this long makes the wait full again.
const steerAnswerMs = 1_000
/** The longest time for the leftovers of a turn when Codex must end too. */
const leftoverMs = 1_000
/** The longest wait for the state of an MCP server, before a card. */
const serverMs = 2_000
/** The longest wait for the address of a name, before a card. */
const nameMs = 300
const ENDED_EARLIER_LINE =
  "What an earlier turn left running in the background ended too."
/** The time between two looks at the sub-agents that a stop interrupted. */
const lookMs = 20

export type CodexOptions = { model: string; effort?: string; mode: string }

/**
 * The settings of a thread as the driver reads them. A mode of another
 * provider becomes the default of Codex, and an effort that the model does
 * not list stays out, so Codex picks its own.
 */
export function codexThreadOptions(
  { model, permissionMode, effort }: ThreadSettings,
  models: Driver["models"] = [],
): CodexOptions {
  const efforts = models.find((one) => one.value === model)?.efforts
  const level =
    effort !== undefined && (efforts === undefined || efforts.includes(effort))
      ? effort
      : undefined
  const mode = codexModes.modes.some((one) => one.value === permissionMode)
    ? permissionMode
    : codexModes.default
  return { model, mode, ...(level === undefined ? {} : { effort: level }) }
}

/**
 * The saved data of a Codex thread. The id is empty after the start of a
 * fresh thread that gave no id yet.
 */
export type CodexData = { threadId: string; nextStep: number }

export function isCodexData(data: DriverData): data is CodexData {
  return (
    typeof data["threadId"] === "string" && typeof data["nextStep"] === "number"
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

/** How a turn starts: in the thread as it is, in a new one, or as a resume. */
type How = "go on" | "fresh" | "resume"

export type CodexDriverOptions = {
  sink: DriverSink
  /** The `codex` executable. */
  path: string
  /** The place of the thread. */
  cwd: string
  /** The settings of the thread, read at the start of each turn. */
  options: () => CodexOptions
  /** The models of `model/list`, as the provider list knows them. */
  models?: () => Driver["models"]
  /** The saved data of the thread, for a driver made after a restart. */
  data?: CodexData
  /** The folder of the shell records (`runner/drivers/claude/process.ts`). */
  records?: string
  /**
   * The tool server of the runner, with the token of this thread (tools for
   * threads spec, section 5.4). Each `thread/start` and `thread/resume`
   * gives it to Codex in its `config`, never on the command line.
   */
  threadTools?: ToolServerAccess
  /**
   * True when the thread has no folder, or its folder lies inside the folder
   * of another thread. Codex then trusts no folder of the thread (runner
   * issue 33). Read at each process start. Absent: true.
   */
  inside?: () => boolean
  /**
   * True when the working folder of the thread holds the data folder: the
   * thread has no folder and runs in the home folder, or its folder is the
   * data folder or one above it (`holdsDataFolder`). The auto mode then takes
   * the read-only sandbox: workspace-write would let its agent write each
   * file there but the `.git`, `.codex` and `.agents` at its top, the store
   * of the runner too (runner issues 24 and 29). Read at each start and
   * resume, as a link on the way can change. Absent: false.
   */
  holdsData?: () => boolean
  now?: () => number
  timers?: Timers
  idleMs?: number
  stopGraceMs?: number
  startupMs?: number
  log?: (line: string) => void
}

type Rpc = ReturnType<typeof startCodex>

type Proc = {
  rpc: Rpc
  /** Takes the plan limits that it reports (`checkCodex`). */
  limits?: AgentLimits | undefined
  pid: number
  /** When it started, on the wall clock, for the end of its group. */
  since: number
  threadId: string | null
  /** The tool servers that Codex got as it opened the thread (`servedKey`). */
  served: string
  /**
   * The commands and the sub-agents that run, by the Codex turn that started
   * them. One can outlive its turn.
   */
  work: WorkLog
  /**
   * The items that an approval can name, while they are open, by `itemKey`: the
   * file changes of the sub-agents, and each command. A command can take input
   * in a later turn.
   */
  items: Map<string, unknown>
  /** The calls of the tools of MCP servers that run. */
  calls: ReturnType<typeof toolCalls>
  /** The approvals of sub-agents that wait, by the id of the request. */
  agentAsks: Map<string | number, AgentAsk>
  model: string
  /** The access that the owner's Codex config gives (`readOwnerAccess`). */
  access: OwnerAccess
  /**
   * Whether a lasting answer of a command can hold in this process
   * (`canLast`). The first write elsewhere that the owner allows ends it.
   */
  lasting: boolean
  /** The owner allowed a write outside the folder of the thread. */
  wrote: boolean
  /**
   * How often Codex started each MCP server of the thread. A server that starts
   * again can be another program, so a lasting answer of its tool counts for
   * one start (`Wish.asked`).
   */
  starts: Map<string, number>
  /**
   * The MCP servers whose tools get no lasting answer (`runOf`), until Codex
   * starts one again: a server at a web address that is not in `web`, and one
   * whose state did not come in time.
   */
  unsure: Set<string>
  /**
   * The `https` address of each MCP server whose tools can get a lasting
   * answer (`httpsServers`). The driver gives it to Codex too, over each file,
   * so it stays the address for the whole process.
   */
  web: Map<string, string>
  /**
   * The lasting answers of the owner (`Asked.keys`). The driver keeps them and
   * Codex does not: its process has no way to end one. After a plain `accept`
   * it asks again for the same command, change or tool (measured on Codex CLI
   * 0.172.0). Null once the agent got access to write elsewhere.
   */
  grants: Set<string> | null
  /** The settings that Codex holds for the thread. */
  applied: CodexOptions
  /** The last turn that used it. */
  owner: string
  gone: boolean
  /** The thread says that the work of an earlier turn ended with it. */
  toldEnd: boolean
  /** The processes of its commands that did not end with it (`kill`). */
  stuck: Promise<number[]>
  /** Resolves when the driver handled the exit. */
  handled: Promise<void>
  /** The temp folder of the process (`makeTemp`). */
  temp: Temp
}

/** A request of Codex that waits for the answer of the owner. */
type Ask = {
  proc: Proc
  id: string | number
  /** The answer that a stop gives. */
  cancel: unknown
  /** What an allow lets the agent write, which can end lasting answers. */
  writes?: Writes | null
  /** What the lasting answer of the card allows (`Asked.keys`). */
  keys?: string[]
  /** Stops the sub-agent that asks, when no answer does that. */
  interrupt?: () => void
  answered: boolean
  /** The answer that went to Codex, once one did. */
  sent?: unknown
  /** Aborts when Codex takes an approval back. */
  withdrawn?: AbortController
}

/** An approval of a sub-agent. */
type AgentAsk = Ask & {
  /** The thread of the sub-agent, and its turn. */
  threadId: string
  turnId: string
  withdrawn: AbortController
}

/** How Codex ended a turn. */
type CodexEnd = { status: string; error?: { message: string } | null }

type Turn = {
  id: string
  options: CodexOptions
  stopped: boolean
  /** The owner stopped it with "Deny and stop" on a card. */
  stoppedByAnswer: boolean
  finished: boolean
  proc: Proc | null
  /** The id of the Codex turn, once Codex gave it. */
  codexTurn: string | null
  /** Codex ended the turn, and the driver ends the work that it left. */
  ending: boolean
  /**
   * The end that Codex gave, while the turn stays open for the card of a
   * sub-agent (`release`). A turn that the driver opened for such a card has
   * it from the start.
   */
  held: CodexEnd | null
  /** The error of a held end that failed. A later stop does not replace it. */
  failure: string | null
  /** True once `turn/start` went out. */
  requested: boolean
  /** The notifications of a turn that came before Codex named the turn. */
  early: { method: string; params: unknown }[]
  /** The steers that the agent has not read, by draft id. */
  unread: Set<string>
  /** What is left of the wait that the steers share, and when one ended. */
  steerWait: { leftMs: number; endedAt: number }
  /** Codex sent the first message of the turn back with no id. Null before. */
  noIds: boolean | null
  /** The notes on an answer that the agent has not read, by id. */
  notes: Map<string, Note>
  /** The lines for the owner since the stop: the thread takes no event then. */
  lines: StoredEventBody[]
  /** The last error that Codex sent for the turn. */
  error: string | null
  stopTimer: unknown
  /** The requests of Codex in the turn that wait for the owner. */
  asks: Map<string | number, Ask>
  done: Deferred<void>
}

/**
 * The owner's note on an approval. `reader` is who reads it: the main agent, a
 * sub-agent of the turn (`own`), or a sub-agent of an earlier turn.
 */
type Note = { toolUseId: string; reader: "main" | "own" | "earlier" }

/** The error of a turn that Codex ended as failed. */
const failureOf = (turn: Turn, codex: CodexEnd): string =>
  codex.error?.message ?? turn.error ?? "The Codex turn failed."

const newTurn = (id: string, options: CodexOptions): Turn => ({
  id,
  options,
  stopped: false,
  stoppedByAnswer: false,
  finished: false,
  proc: null,
  codexTurn: null,
  ending: false,
  held: null,
  failure: null,
  requested: false,
  early: [],
  unread: new Set(),
  steerWait: { leftMs: steerAnswerMs, endedAt: 0 },
  noIds: null,
  notes: new Map(),
  lines: [],
  error: null,
  stopTimer: null,
  asks: new Map(),
  done: deferred(),
})

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: Error) => void
}

function deferred<T>(): Deferred<T> {
  const one = Promise.withResolvers<T>()
  // A steer may never wait for it.
  one.promise.catch(() => undefined)
  return one
}

type Preset = {
  sandbox: string
  approvalPolicy: string
  sandboxPolicy: { [key: string]: unknown }
}

/**
 * The workspace-write sandbox of Codex also lets the agent write `/tmp` and
 * the `TMPDIR` of the Codex process, unless the policy leaves them out. A
 * git config, hook or program that the agent puts in a shared temp folder
 * runs outside the sandbox at the next git call there. So the policy leaves
 * out `/tmp`, and keeps `TMPDIR`, which is the private folder of the process
 * (`makeTemp`). The roots and the network come from the owner's config
 * (`policyOf`). The same four keys go in the `config` of `thread/start` and
 * `thread/resume` (`sandboxConfig`), which take no sandbox policy.
 */
const autoPreset: Preset = {
  sandbox: "workspace-write",
  approvalPolicy: "on-request",
  sandboxPolicy: {
    type: "workspaceWrite",
    writableRoots: [],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: true,
  },
}

/** What the owner's own Codex config says about access and approvals. */
type OwnerAccess = {
  writableRoots: string[]
  networkAccess: boolean
  /** The variables that the owner sets for each command. */
  variables: Record<string, string>
  /** Who answers an approval: `user`, or the model reviewer of Codex. */
  reviewer: string
  /** The MCP servers of the owner. An entry can hold a secret. */
  servers: McpServers
  /** The texts that the owner gives the model reviewer. Empty means none. */
  reviewPolicy: string
  reviewHistory: string
  /** The whole config of the owner, for `toolConfig`. It can hold a secret. */
  all: unknown
}

/** The access with no value of the owner. */
const noAccess: OwnerAccess = {
  writableRoots: [],
  networkAccess: false,
  variables: {},
  reviewer: "user",
  servers: {},
  reviewPolicy: "",
  reviewHistory: "",
  all: {},
}

/**
 * Reads the access that the owner gave in their Codex config. A trusted
 * folder can set the same keys in its `.codex/config.toml`, and its value
 * wins over the owner's file: its agent could then write the data folder of
 * the runner and reach its socket, with no card. `config/read` with no `cwd`
 * gives the config of the owner and of the system, and no config of a folder.
 * A failed read fails the start, so the owner's access is never lost silently.
 * The error names the config file of the owner, `file`.
 */
async function readOwnerAccess(rpc: Rpc, file: string): Promise<OwnerAccess> {
  const { config } = await rpc
    .read("config/read", {}, configRead)
    .catch((error: unknown) => {
      throw configFault(error, "your", file)
    })
  const own = config.sandbox_workspace_write
  return {
    writableRoots: own?.writable_roots ?? noAccess.writableRoots,
    networkAccess: own?.network_access ?? noAccess.networkAccess,
    variables: config.shell_environment_policy?.set ?? noAccess.variables,
    reviewer: config.approvals_reviewer ?? noAccess.reviewer,
    servers: config.mcp_servers ?? noAccess.servers,
    reviewPolicy: config.auto_review?.policy ?? noAccess.reviewPolicy,
    reviewHistory:
      config.auto_review?.experimental_conversation_history_prompt ??
      noAccess.reviewHistory,
    all: config,
  }
}

/** What the `.codex/config.toml` files of a thread folder set. */
type FolderConfig = {
  /** Whether one sets how a command gets its variables. */
  setsVariables: boolean
  /** The `mcp_servers` table of each file. */
  servers: unknown[]
  /** The file of the thread folder itself: Codex loads no file above it. */
  nearest: unknown
}

/**
 * Reads what the folder of a thread sets in its own Codex config, before
 * Codex loads it. It counts in an untrusted folder too: that costs only the
 * lasting answer. A failed read fails the start, as a tool that only the
 * folder names would else keep the mode of the folder.
 */
async function readFolderConfig(rpc: Rpc, cwd: string): Promise<FolderConfig> {
  const dots = join(resolve(cwd), ".codex")
  const { layers } = await rpc
    .read("config/read", { cwd, includeLayers: true }, configLayers)
    .catch((error: unknown) => {
      const file = join(dots, "config.toml")
      throw configFault(error, "this folder's", file)
    })
  const own = layers.filter(({ name }) => name.type === "project")
  return {
    setsVariables: own.some(({ config }) =>
      Object.hasOwn(config, "shell_environment_policy"),
    ),
    servers: own.map(({ config }) => at(config, "mcp_servers")),
    nearest: own.find(({ name }) => at(name, "dotCodexFolder") === dots)
      ?.config,
  }
}

/**
 * True when the agent can write its thread folder and its own temp folder
 * only. In a further folder it could change what a granted command runs
 * outside the sandbox: a hook of a local remote, a program that `PATH`
 * finds, or the thread folder itself, which it moves away with the folder
 * above it. A test of what each root holds would miss a way (a credential
 * helper, a file that the ssh config includes), so each root counts. The
 * roots count in each mode: Codex keeps them, and the grant, when the mode
 * changes.
 *
 * The folder must also set no variable of a command: with `GIT_SSH_COMMAND`
 * or `PATH` it names a program that its agent can write. No test of the name
 * or the value is safe, as each program reads its own variables. A session
 * override cannot take such a key away: Codex merges the tables.
 */
function canLast(
  { writableRoots, variables }: OwnerAccess,
  { setsVariables }: FolderConfig,
): boolean {
  return (
    writableRoots.length === 0 &&
    variables["TMPDIR"] === undefined &&
    !setsVariables
  )
}

/**
 * Each key of the workspace-write sandbox, as `-c` overrides of the Codex
 * CLI. They win over the config of the folder. Codex keeps the writable roots
 * of the start for the whole thread, in each later mode too. On Linux the
 * sandbox takes its temp folder from the `TMPDIR` of the command, which the
 * folder can set to any path. So the command gets the one of the owner, or
 * else `temp`, the one of the process.
 */
function sandboxConfig(
  { writableRoots, networkAccess, variables }: OwnerAccess,
  temp: string,
) {
  return {
    "sandbox_workspace_write.writable_roots": writableRoots,
    "sandbox_workspace_write.network_access": networkAccess,
    "sandbox_workspace_write.exclude_slash_tmp": true,
    "sandbox_workspace_write.exclude_tmpdir_env_var": false,
    "shell_environment_policy.set.TMPDIR": variables["TMPDIR"] ?? temp,
  }
}

/**
 * The texts of the model reviewer, as `-c` overrides. Codex takes an empty
 * text as none. With the text of a folder, the agent that asks could also
 * write the rules of the reviewer that answers.
 */
function reviewConfig({ reviewPolicy, reviewHistory }: OwnerAccess) {
  return {
    "auto_review.policy": reviewPolicy,
    "auto_review.experimental_conversation_history_prompt": reviewHistory,
  }
}

/** The sandbox policy of a preset, with the access of the owner. */
function policyOf(
  { sandboxPolicy }: Preset,
  { writableRoots, networkAccess }: OwnerAccess,
) {
  return sandboxPolicy["type"] === "workspaceWrite"
    ? { ...sandboxPolicy, writableRoots, networkAccess }
    : sandboxPolicy
}

type Temp = {
  /** The prefix that `mkdtemp` got. */
  prefix: string
  path: string
}

/**
 * A new temp folder for one Codex process, mode 0700, in the temp folder of
 * the runner. Codex gets it as its `TMPDIR`, so builds and test runners have
 * a temp folder, and no other thread or user can write it. The runner never
 * marks a folder in the temp folder as trusted (runner spec 5.11), so it runs
 * no git call there. The driver removes it when the process exits. A crash of
 * the runner leaves it behind.
 */
async function makeTemp(): Promise<Temp> {
  const prefix = join(resolve(tmpdir()), "tiller-codex-")
  return { prefix, path: await mkdtemp(prefix) }
}

/** Removes the folder of `makeTemp`, and only a path that it made. */
async function removeTemp(temp: Temp) {
  const { prefix, path } = temp
  const rest = path.slice(prefix.length)
  if (!path.startsWith(prefix) || rest === "" || rest.includes(sep)) return
  await rm(path, { recursive: true, force: true }).catch(() => undefined)
}

const readOnlyPreset: Preset = {
  sandbox: "read-only",
  approvalPolicy: "on-request",
  sandboxPolicy: { type: "readOnly", networkAccess: false },
}

/** The sandbox and the approval policy of each mode (spec section 5.2). */
const presets: Partial<Record<string, Preset>> = {
  "read-only": readOnlyPreset,
  auto: autoPreset,
  "full-access": {
    sandbox: "danger-full-access",
    approvalPolicy: "never",
    sandboxPolicy: { type: "dangerFullAccess" },
  },
}

/**
 * A thread whose working folder holds the data folder gets the read-only
 * sandbox in the auto mode (runner issues 24 and 29).
 */
function presetOf(mode: string, holdsData: boolean) {
  const preset = presets[mode] ?? autoPreset
  return holdsData && preset === autoPreset ? readOnlyPreset : preset
}

/**
 * True when Codex would run in a folder that holds the real data folder: a
 * thread with no folder runs in the home folder, and a folder of a thread
 * counts by its real path. The workspace-write sandbox of Codex 0.180 has no
 * path that it keeps closed inside a writable folder, so only the read-only
 * sandbox keeps the data folder out of reach (runner spec 5.9).
 */
export function holdsDataFolder(
  folder: string | undefined,
  dataFolder: string,
): boolean {
  if (folder === undefined) return true
  // Both sides as the disk spells them: a macOS disk takes a name in another
  // case or Unicode form, and `realpathSync` keeps the spelling it gets.
  return covers(
    realFolder(folder) ?? resolve(folder),
    realFolder(dataFolder) ?? resolve(dataFolder),
  )
}

/** The time limit of a tool call, above the longest `thread.wait` of 60m. */
const toolTimeoutSec = 3900

/**
 * The folder of each MCP server with a relative `cwd`, as `mcp_servers`
 * entries. Codex takes such a folder from the folder of its process, which is
 * `/`, so the server would not start, with no error in the thread. The file of
 * the thread folder wins, then the one of the owner. A file that Codex does
 * not load must give no entry: a server with a `cwd` only fails the start.
 */
function cwdConfig(
  owner: McpServers,
  folder: FolderConfig,
  loads: boolean,
  cwd: string,
): McpServers {
  const nearest = loads ? at(folder.nearest, "mcp_servers") : undefined
  const tables = [nearest, owner]
  const names = new Set(tables.flatMap((table) => Object.keys(table ?? {})))
  return Object.fromEntries(
    [...names].flatMap((name) => {
      const given = tables
        .map((table) => at(at(table, name), "cwd"))
        .find((one) => typeof one === "string")
      return typeof given !== "string" || isAbsolute(given)
        ? []
        : [[name, { cwd: resolve(cwd, given) }]]
    }),
  )
}

/** The names of the servers at a web address, of `mcp_servers` tables. */
const webServers = (...tables: unknown[]) =>
  new Set(
    tables.flatMap((table) =>
      Object.keys(table ?? {}).filter(
        (name) => typeof at(at(table, name), "url") === "string",
      ),
    ),
  )

/** Two tables of `mcp_servers` entries as one, key by key. */
function joined(one: McpServers, other: McpServers): McpServers {
  const names = [...Object.keys(one), ...Object.keys(other)]
  return Object.fromEntries(
    names.map((name) => [name, { ...one[name], ...other[name] }]),
  )
}

/**
 * The servers of the tools for threads, as `mcp_servers` entries of the
 * `config` of `thread/start` and `thread/resume` (tools for threads spec,
 * section 5.4). The name of each has a prefix, so it does not merge with a
 * server of the owner's Codex config (`codexServerName`). `approve`
 * pre-approves the tools, as `allowedTools` does for Claude: the tool server
 * refuses a change in the narrowest mode itself.
 */
function mcpConfig(
  tools: ToolServerAccess | undefined,
): Record<string, unknown> {
  if (tools === undefined) return {}
  const server = (url: string) => ({
    url,
    http_headers: { Authorization: `Bearer ${tools.token}` },
    tool_timeout_sec: toolTimeoutSec,
    default_tools_approval_mode: "approve",
  })
  return Object.fromEntries(
    servedTools(tools).map(({ name, url }) => [
      codexServerName(name),
      server(url),
    ]),
  )
}

/**
 * The environment of a Codex process. The process does not start in the thread
 * folder, so a relative folder of Codex becomes the path that it had there.
 */
function codexEnv(cwd: string, temp: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: temp }
  for (const name of ["CODEX_HOME", "CODEX_SQLITE_HOME"]) {
    const given = env[name]
    if (given) env[name] = resolve(cwd, given)
  }
  return env
}

/** The config file of the owner, for the environment of `codexEnv`. */
function ownerConfigFile(env: NodeJS.ProcessEnv): string {
  return join(codexHome(env), "config.toml")
}

/** The folder of Codex itself, for the environment of `codexEnv`. */
const codexHome = (env: NodeJS.ProcessEnv) =>
  env["CODEX_HOME"] || join(env["HOME"] || homedir(), ".codex")

/**
 * The trust decision of the runner for each folder from the thread folder up
 * to `/`, as a `projects` table in the `config` of `thread/start` and
 * `thread/resume` (runner issue 33). Codex loads the `.codex/config.toml` of
 * each folder from the project root down to the thread folder, only for a
 * trusted folder, and such a file can widen the sandbox or start an MCP
 * command outside it. With no decision, `codex app-server` trusts the
 * project by itself and writes that to `CODEX_HOME/config.toml`, the owner's
 * file. So each folder above the thread folder is untrusted, and the thread
 * folder is trusted unless `untrusted` (`inside`, or `ownerUntrusts`). Both
 * the given path and its real path get an entry. The key is the one word
 * `projects` with a table: a dotted key splits the path at its dots.
 */
function trustConfig(cwd: string, untrusted: boolean): Record<string, unknown> {
  const starts = [resolve(cwd)]
  try {
    starts.push(realpathSync(cwd))
  } catch {
    // A folder that is gone keeps only its given path.
  }
  const projects: Record<string, { trust_level: string }> = {}
  for (const start of starts) {
    for (let at = dirname(start); ; at = dirname(at)) {
      projects[at] = { trust_level: "untrusted" }
      if (dirname(at) === at) break
    }
  }
  const level = untrusted ? "untrusted" : "trusted"
  for (const start of starts) projects[start] = { trust_level: level }
  return { projects }
}

/**
 * True when the owner's own Codex config marks the thread folder untrusted.
 * The table of `trustConfig` wins over the owner's file, so without this read
 * the runner would trust a folder that the owner told Codex not to trust. It
 * reads `config.toml` in the folder that Codex itself reads: `CODEX_HOME` of
 * `env`, the env that the driver gives Codex (`codexEnv`); or `~/.codex` when
 * `CODEX_HOME` is unset or empty (`find_codex_home` in
 * `codex-rs/utils/home-dir`). It reads only the `trust_level` of `projects`.
 * It looks the folder up as Codex does
 * (`ProjectTrustContext::decision_for_dir` in
 * `codex-rs/config/src/loader/mod.rs`): the folder of the thread, then the
 * root of its checkout, then, for a linked worktree, its main checkout. Each
 * one by its real path first, then by its given path, with exact, case
 * sensitive keys. The first entry with a `trust_level` decides. A missing
 * file, a file that is not a regular file (`readRegular`), a file that does
 * not parse, or no entry gives false: the thread folder is trusted. The file
 * can hold tokens, so no other value of it, and no parse error, leaves this
 * function.
 */
function ownerUntrusts(cwd: string, env: NodeJS.ProcessEnv): boolean {
  let projects: unknown
  try {
    const text = readRegular(ownerConfigFile(env))
    if (text === null) return false
    const parsed: unknown = Bun.TOML.parse(text)
    projects =
      typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>)["projects"]
        : undefined
  } catch {
    return false
  }
  if (typeof projects !== "object" || projects === null) return false
  const table = projects as Record<string, unknown>
  const folders = [resolve(cwd)]
  const repository = findRepository(cwd)
  if (typeof repository === "object" && repository !== null) {
    if (repository.top !== null) folders.push(repository.top)
    // A linked worktree: Codex looks up its main checkout as well.
    if (
      repository.gitDir !== repository.common &&
      basename(repository.common) === ".git"
    ) {
      folders.push(dirname(repository.common))
    }
  }
  for (const folder of folders) {
    const keys: string[] = []
    try {
      keys.push(realpathSync(folder))
    } catch {
      // A folder that is gone keeps only its given path.
    }
    keys.push(folder)
    for (const key of keys) {
      if (!Object.hasOwn(table, key)) continue
      const entry = table[key]
      if (typeof entry !== "object" || entry === null) continue
      const level = (entry as Record<string, unknown>)["trust_level"]
      if (typeof level === "string") return level === "untrusted"
    }
  }
  return false
}

/**
 * The text of the file at `path`, or null when it is not a regular file (a
 * FIFO, a device or a folder): a plain read of a FIFO blocks the runner until
 * a writer opens it, and a read of `/dev/zero` never ends. Codex refuses the
 * thread start for such a file too (`thread/start` fails with -32600). The
 * open follows links, as Codex does, and
 * does not block on a FIFO. The check reads the file that is open, so the
 * path cannot change between the check and the read.
 */
function readRegular(path: string): string | null {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    return fstatSync(fd).isFile() ? readFileSync(fd, "utf8") : null
  } finally {
    try {
      closeSync(fd)
    } catch {
      // A failed close keeps the result: the file can only narrow trust.
    }
  }
}

function input(text: string) {
  return [{ type: "text", text, text_elements: [] }]
}

function errorResult(
  subtype: string,
  error: string,
  usage: TokenCounts = noTokens(),
  terminalReason: string | null = null,
): ResultEvent {
  return {
    type: "result",
    status: "error",
    subtype,
    stopReason: null,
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
      "The Codex driver sends no attachments yet (thread protocol 5.9).",
    )
  }
}

// Notifications that need no event.
const quiet = new Set(["thread/started", "thread/status/changed"])

/** The answer that refuses a request: a cancel, or the decline of it. */
function refusalOf(method: string, params: unknown): unknown {
  if (approvalMethods.has(method)) return { decision: "cancel" }
  if (method === "item/tool/requestUserInput") {
    return questionResult(questionPlan(params).ids, [], null)
  }
  return declines[method]
}

function turnIdOf(params: unknown) {
  const turnId = (params as { turnId?: unknown } | undefined)?.turnId
  return typeof turnId === "string" ? turnId : null
}

/** The answer of a command or a file change approval. */
// Codex gets no lasting answer: the driver keeps it (`Proc.grants`).
const decisionAnswer = (decision: Decision): unknown => ({
  decision: decision === "acceptForSession" ? "accept" : decision,
})

const approvalMethods = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
])

export function makeCodexDriver(
  config: CodexDriverOptions,
): Driver & { dispose(): Promise<void> } {
  // Codex can echo its config, and the config holds the token, so each
  // value and each log line of the driver drops it first.
  const redact = tokenRedactor(config.threadTools)
  const now = config.now ?? Date.now
  const timers = config.timers ?? realTimers
  // The lines of the runner go to `ownSink`, all of the agent to `sink`.
  const ownSink = liveOutputSink(
    redactedSink(config.sink, config.threadTools),
    timers,
  )
  const sink = agentCallSink(ownSink)
  const idleMs = config.idleMs ?? defaultIdleMs
  const stopGraceMs = config.stopGraceMs ?? defaultStopGraceMs
  const startupMs = config.startupMs ?? defaultStartupMs
  const write = config.log ?? ((line: string) => console.warn(line))
  const log = (line: string) => write(redact(line))

  let threadId: string | null = config.data?.threadId || null
  const map = makeCodexMap({
    now,
    nextStep: config.data?.nextStep ?? 1,
    log,
  })
  let proc: Proc | null = null
  let live: Turn | null = null
  // The turn that opens for the card of a sub-agent (`openTurn`).
  let opening: Promise<Turn | null> | null = null
  const turns = new Map<string, Turn>()
  // The Codex turns that ended. A notification of one of them is late.
  const endedTurns = new Set<string>()
  let last: Promise<void> = Promise.resolve()
  let idle: unknown = null
  let disposed = false
  // The count of the runner lines, for an id of each that is unique in the
  // thread.
  let notices = 0
  // The lines about sub-agents that came while no turn ran (`tellAgentAsk`).
  const missed: string[] = []

  function save() {
    if (threadId !== null) {
      sink.saved({ threadId, nextStep: map.nextStep() })
    }
  }

  function emit(turn: Turn, out: readonly MapOut[]) {
    for (const one of out) {
      if (one.kind === "event") sink.event(turn.id, one.event)
      else sink.live(turn.id, one.delta)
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
    idle = timers.set(() => {
      idle = null
      if (live === null && proc === kept) void kept.rpc.close()
    }, idleMs)
  }

  function finish(turn: Turn, result: ResultEvent) {
    if (turn.finished) return
    // A note starts no turn: it belongs to the work that ended.
    for (const [id, { reader }] of turn.notes) {
      if (isLost(turn, reader)) loseNote(turn, id)
    }
    turn.finished = true
    // After the last line, as each line takes a step number of the thread.
    save()
    // Codex gets an answer to each request of the turn before it ends.
    cancelAsks(turn)
    timers.clear(turn.stopTimer)
    turns.delete(turn.id)
    if (live === turn) live = null
    if (turn.codexTurn !== null) endedTurns.add(turn.codexTurn)
    const unread = [...turn.unread]
    sink.ended(turn.id, {
      result: turn.failure === null ? result : { ...result, failedFirst: true },
      ...(unread.length > 0 ? { unread } : {}),
      ...(turn.lines.length > 0 ? { lines: turn.lines } : {}),
      ...(turn.stoppedByAnswer ? { stoppedByAnswer: true } : {}),
    })
    turn.done.resolve()
    if (live === null && proc !== null && !proc.gone) scheduleIdle()
  }

  // Whether nobody can read a note after the turn. A sub-agent outlives its
  // turn, and a stop ends only those of its own turn.
  function isLost(turn: Turn, reader: Note["reader"]): boolean {
    const { proc: p, codexTurn } = turn
    if (reader === "main" || p === null || p.gone) return true
    return reader === "own" && codexTurn !== null && p.work.of(codexTurn).cut
  }

  // The turn that runs in the process, if any.
  function turnOn(p: Proc): Turn | null {
    return live !== null && live.proc === p && !live.finished ? live : null
  }

  function interrupt(turn: Turn) {
    const { proc: p, codexTurn } = turn
    if (p === null || codexTurn === null || p.gone) return
    interruptIn(p, p.threadId, codexTurn)
    cut(p, p.work.of(codexTurn))
  }

  function interruptIn(p: Proc, threadId: string | null, turnId: string) {
    p.rpc.request("turn/interrupt", { threadId, turnId }).catch(() => undefined)
  }

  // Codex interrupts only the turn that the request names, so each open turn
  // of a sub-agent gets its own.
  function cut(p: Proc, work: Work) {
    work.cut = true
    for (const [threadId, turn] of work.agents) {
      if (turn.interrupted) continue
      turn.interrupted = true
      interruptIn(p, threadId, turn.id)
    }
  }

  // Ends the process of Codex and each process under it. A command has a
  // group of its own, so it runs on when only the group of Codex ends. The
  // tree must be read before Codex dies: its children then move to init.
  async function kill(p: Proc) {
    p.stuck = endProcessGroup(p.pid, {
      since: p.since,
      until: Date.now(),
      ...(config.records === undefined ? {} : { records: config.records }),
    }).then(
      (left) => left.filter((pid) => pid !== p.pid),
      () => [],
    )
    await p.stuck
    await p.rpc.close()
  }

  // All that Codex runs ends with it. So the owner reads once that the work of
  // an earlier turn ended too, and `why` Codex ended.
  function tellEnd(p: Proc, turn: Turn | null, why: string) {
    const own = turn?.codexTurn ?? null
    // A turn that Codex did not start yet has no work of its own.
    const mine = own === null ? undefined : p.work.of(own)
    if (turn === null || p.toldEnd || !p.work.runs(mine)) return
    p.toldEnd = true
    notice(turn, "stop", `${why} ${ENDED_EARLIER_LINE}`)
  }

  // Ends Codex because it did not stop the turn.
  async function endCodex(p: Proc, turn: Turn | null) {
    tellEnd(p, turn, "Codex did not stop the turn, so the runner ended Codex.")
    await endLeft(p, turn?.codexTurn ?? null)
    await kill(p)
  }

  // Ends what the commands of a turn left behind outside the group of Codex.
  async function endLeft(p: Proc, codexTurn: string | null) {
    if (codexTurn === null) return
    const end = Date.now() + leftoverMs
    await endLeftovers(
      p.work.of(codexTurn).items,
      () => Date.now() > end,
    ).catch((error) => log(`runner: ${messageOf(error)}`))
  }

  // A turn that does not end in time ends with its process.
  function limitEnd(turn: Turn) {
    timers.clear(turn.stopTimer)
    turn.stopTimer = timers.set(() => {
      const p = turn.proc ?? proc
      if (!turn.finished && p !== null) void endCodex(p, turn)
    }, stopGraceMs)
  }

  // "Deny and stop" on a card. A turn that failed while the card waited is no
  // stop of the owner: it ends with its error.
  function stopByAnswer(turn: Turn) {
    if (turn.failure === null) turn.stoppedByAnswer = true
  }

  // Stops a turn: each open request of Codex gets its cancel, then the
  // interrupt goes out.
  function halt(turn: Turn) {
    if (turn.stopped) return
    turn.stopped = true
    cancelAsks(turn)
    interrupt(turn)
    limitEnd(turn)
    // Codex ended this turn before, so no end of it comes any more.
    if (turn.held !== null) ended(turn, turn.held)
  }

  // Ends the work of a turn that was cut: Codex leaves the commands and the
  // sub-agents on. The work of an earlier turn stays, as in Codex CLI and
  // Claude Code: the agent left it in the background, and the owner stops only
  // this turn. The sub-agents end first, so that none starts a new command.
  async function endWork(p: Proc, work: Work, over: () => boolean) {
    work.ending = true
    try {
      do {
        while (work.agents.size > 0 && !over()) await Bun.sleep(lookMs)
        if (over()) return
        if (work.commands.size > 0) await endCommandsOf(p, work, over)
        // Also when the last command ended during the wait: what it started
        // in a session of its own can still run.
        await endLeftovers(work.items, over)
      } while (!isIdle(work) && !over())
    } catch (error) {
      // A Codex with no such call. Its commands end with it, and the next
      // turn resumes the thread in a new process.
      if (p.gone) return
      log(`runner: ended Codex to stop its commands (${messageOf(error)})`)
      await endCodex(p, turnOn(p))
    } finally {
      work.ending = false
    }
  }

  async function endCommandsOf(p: Proc, work: Work, over: () => boolean) {
    const mine = new Map(work.commands)
    const terminate = async () => {
      let ended = 0
      for (const threadId of new Set(mine.values())) {
        let cursor: string | null = null
        do {
          const page: z.infer<typeof terminalList> = await p.rpc.read(
            "thread/backgroundTerminals/list",
            { threadId, ...(cursor === null ? {} : { cursor }) },
            terminalList,
          )
          cursor = page.nextCursor ?? null
          for (const { itemId, processId } of page.data) {
            if (!mine.has(itemKey(threadId, itemId))) continue
            const { terminated } = await p.rpc.read(
              "thread/backgroundTerminals/terminate",
              { threadId, processId },
              terminalEnd,
            )
            if (terminated) ended += 1
          }
        } while (cursor !== null)
      }
      return ended
    }
    await endCommands(p.pid, terminate, over)
    for (const key of mine.keys()) work.commands.delete(key)
  }

  // Something started for a turn that was cut: a sub-agent whose first notice
  // came after the interrupt, or a command that was on its way. The turn can
  // have ended by now, so this has a time limit of its own.
  async function endLate(p: Proc, work: Work) {
    cut(p, work)
    // The end of the turn, or an earlier call, ends it too.
    const turn = turnOn(p)?.codexTurn ?? null
    if (work.ending || (turn !== null && p.work.of(turn) === work)) return
    const end = Date.now() + stopGraceMs
    await endWork(p, work, () => p.gone || Date.now() > end)
    if (p.gone || isIdle(work)) return
    log("runner: ended Codex to stop a sub-agent of a stopped turn")
    await endCodex(p, turnOn(p))
  }

  // The id comes only from the answer of `turn/start` or a `turn/started`
  // after it: after `thread/resume`, Codex sends the token usage of the last
  // turn of the thread, with the id of that turn.
  function adopt(turn: Turn, codexTurn: string) {
    if (turn.codexTurn !== null) return
    turn.codexTurn = codexTurn
    const early = turn.early
    turn.early = []
    for (const { method, params } of early) onTurn(turn, method, params)
    // A stop came before Codex named the turn.
    if (turn.stopped) interrupt(turn)
  }

  // A notification of a turn, once the driver knows the Codex turn id.
  function onTurn(turn: Turn, method: string, params: unknown) {
    // The end of a command that the driver ends reads as a failure of it.
    if (turn.finished || turn.ending) return
    if (method === "turn/started" || method === "turn/completed") {
      const one = turnNotice.safeParse(params)
      if (!one.success || one.data.turn.id !== turn.codexTurn) return
      if (method === "turn/completed") ended(turn, one.data.turn)
      return
    }
    const turnId = (params as { turnId?: unknown } | undefined)?.turnId
    if (turnId !== turn.codexTurn) return
    emit(turn, map.notification(method, params) ?? [])
  }

  // Codex holds an accepted steer back until its next model call. It then puts
  // the message in the history of the thread and sends it as an item, with the
  // id that the steer gave. A turn that ends before that drops the message. So
  // the item, and not the answer of `turn/steer`, proves that the agent has it
  // (measured on Codex CLI 0.167.1, 0.172.0 and 0.180.0).
  // A note to a sub-agent comes back in the thread of that sub-agent.
  // The first message of the turn went out with an id too. A Codex that sends it
  // back with none names no message, so there an accepted one counts as read.
  function readSteer(turn: Turn, params: unknown) {
    const { data: one } = userMessageNotice.safeParse(params)
    if (one === undefined) return
    const id = one.item.clientId ?? null
    if (one.turnId === turn.codexTurn) turn.noIds ??= id === null
    if (id !== null) markRead(turn, id)
  }

  function markRead(turn: Turn, id: string) {
    if (turn.finished || turn.notes.delete(id)) return
    if (turn.unread.delete(id)) sink.event(turn.id, { type: "steer.read", id })
  }

  /** Steers a Codex turn. It rejects when Codex does not take the text. */
  function steerCodex(
    turn: Turn,
    rpc: Rpc,
    id: string,
    to: { threadId: string | null; turnId: string | null },
    text: string,
  ) {
    return rpc.request(
      "turn/steer",
      {
        threadId: to.threadId,
        clientUserMessageId: id,
        input: input(text),
        expectedTurnId: to.turnId,
      },
      () => turn.noIds === true && markRead(turn, id),
    )
  }

  // The page says "stopped" for each open command of a turn that was cut, so
  // the turn ends only when they and its sub-agents ended.
  function ended(turn: Turn, codex: CodexEnd) {
    const p = turn.proc
    const wasCut = turn.stopped || codex.status === "interrupted"
    const work =
      p === null || turn.codexTurn === null ? null : p.work.of(turn.codexTurn)
    // A sub-agent outlives the turn, and its card closes with the turn. So the
    // turn stays open until the owner answered.
    if (!wasCut && p !== null && !p.gone && p.agentAsks.size > 0) {
      turn.held = codex
      if (codex.status === "failed") turn.failure = failureOf(turn, codex)
      return
    }
    turn.held = null
    if (!wasCut || p === null || p.gone || work === null) {
      complete(turn, codex)
      return
    }
    // A stop did this already.
    if (!turn.stopped) {
      cancelAsks(turn)
      cut(p, work)
    }
    if (isIdle(work) && work.items.size === 0) {
      complete(turn, codex)
      return
    }
    turn.ending = true
    if (!turn.stopped) limitEnd(turn)
    void endWork(p, work, () => turn.finished || p.gone).then(() => {
      // The exit of a process that ended ends its turn.
      if (!turn.finished && !p.gone) complete(turn, codex)
    })
  }

  /** Ends a turn that stayed open for a sub-agent, once none waits. */
  function release(turn: Turn) {
    if (turn.held === null || turn.finished || turn.stopped) return
    ended(turn, turn.held)
  }

  function complete(turn: Turn, codex: CodexEnd) {
    if (codex.status === "completed") {
      emit(turn, map.close("dropped"))
      const result: ResultEvent = {
        type: "result",
        status: "success",
        subtype: "success",
        stopReason: "end_turn",
        terminalReason: "completed",
        totalCostUsd: null,
        costIsEstimate: true,
        usage: map.usage(),
        text: map.text(),
        structuredOutput: null,
        errors: [],
      }
      // The answer came before Codex read the stop: the turn reads as
      // stopped all the same.
      finish(
        turn,
        turn.stopped
          ? { ...stoppedEnd(map.usage()), text: map.text() }
          : result,
      )
      return
    }
    if (codex.status === "interrupted") {
      emit(turn, map.close("stopped"))
      finish(
        turn,
        turn.stopped
          ? stoppedEnd(map.usage())
          : errorResult(
              "error_during_execution",
              "Codex interrupted the turn.",
              map.usage(),
            ),
      )
      return
    }
    emit(turn, map.close("error"))
    finish(
      turn,
      errorResult(
        "error_during_execution",
        failureOf(turn, codex),
        map.usage(),
      ),
    )
  }

  /** Sends the one answer of a request. A later answer does nothing. */
  function respond(turn: Turn | null, ask: Ask, result: unknown) {
    if (ask.answered) return
    ask.answered = true
    ask.sent = result
    if (turn?.asks.get(ask.id) === ask) turn.asks.delete(ask.id)
    if (ask.proc.gone) return
    try {
      ask.proc.rpc.reply(ask.id, { result })
    } catch {
      // The process exited.
    }
  }

  function cancelAsks(turn: Turn) {
    // A delete of the entry that the loop is on is safe in a Map.
    for (const ask of turn.asks.values()) {
      respond(turn, ask, ask.cancel)
      ask.interrupt?.()
    }
  }

  // The turn that a request of Codex belongs to, or null for a request of
  // no turn that runs.
  function turnFor(p: Proc, turnId: string | null): Turn | null {
    const turn = turnOn(p)
    if (turn === null || !turn.requested || turnId === null) return null
    if (endedTurns.has(turnId)) return null
    if (turn.codexTurn !== null && turn.codexTurn !== turnId) return null
    return turn
  }

  // A line for the owner in the turn, and in the log of the runner.
  function notice(turn: Turn | null, toolUseId: string, line: string) {
    log(`runner: ${line}`)
    if (turn !== null && !turn.finished) show(turn, toolUseId, line)
  }

  function show(turn: Turn, toolUseId: string, line: string) {
    notices += 1
    const id = runnerLineId(turn.id, toolUseId, notices)
    for (const event of map.notice("Codex", id, line)) {
      if (turn.stopped) turn.lines.push(event)
      else ownSink.event(turn.id, event)
    }
  }

  // Each sub-agent of Codex is a thread of its own, with turns of its own.
  function agentOf(p: Proc, params: unknown): string | null {
    const from = (params as { threadId?: unknown } | undefined)?.threadId
    return typeof from === "string" && from !== p.threadId ? from : null
  }

  // Tells the owner that a sub-agent got no card: in the turn that runs,
  // or else in the next one, as a sub-agent can outlive its turn.
  function tellAgentAsk(
    p: Proc,
    id: string,
    agent: string,
    params: unknown,
    wanted?: string,
  ) {
    const turn = turnOn(p)
    // The stop of the owner ends the sub-agents of the turn too. One of an
    // earlier turn runs on.
    const own = turn?.codexTurn ?? null
    if (turn?.stopped === true && own !== null) {
      if (p.work.of(own).agents.has(agent)) return
    }
    const line = agentLine(
      params,
      (text) => hideSecrets(text, secretForms(secretsOf(process.env))),
      wanted,
    )
    if (turn === null) missed.push(line)
    else show(turn, id, line)
  }

  /** The card of a request that is no command and no file change, if any. */
  function wishOf(p: Proc, method: string, params: unknown): Wish | null {
    if (method === PERMISSIONS) return permissionWish(params)
    if (method !== ELICITATION) return null
    const call = p.calls.take(params)
    return call === null ? null : toolWish(call)
  }

  /** The answer of `read`, or false when it does not come in `ms`. */
  async function inTime(
    read: Promise<boolean>,
    ms: number,
    onLate?: () => void,
  ): Promise<boolean> {
    const late = Promise.withResolvers<false>()
    const timer = timers.set(() => {
      onLate?.()
      late.resolve(false)
    }, ms)
    const answer = await Promise.race([read, late.promise])
    timers.clear(timer)
    return answer
  }

  /**
   * The start of an MCP server that a lasting answer of its tool can hold for,
   * or null. Codex keeps the program of a server until it says that it starts
   * the server again: one that ends stays away, and a changed config does
   * nothing until then, so the answer holds after one (all measured on Codex
   * CLI 0.172.0). Behind a web address another program can answer with no word
   * from Codex. There the certificate must prove the server (`web-address.ts`),
   * and only for the first start, the one of the config that the runner read.
   *
   * For the state of a server at a web address, Codex calls that server, and
   * waits for it. So the runner asks for it once for each start, and not at
   * all when the config has the address (`Proc.web`, `Proc.unsure`).
   */
  async function runOf(p: Proc, server: string): Promise<number | null> {
    const run = p.starts.get(server) ?? 0
    const holds = () =>
      p.grants !== null && !p.wrote && (p.starts.get(server) ?? 0) === run
    if (!holds()) return null
    const address = p.web.get(server)
    if (address !== undefined) {
      if (run > 1) return null
      const known = await inTime(isElsewhere(address), nameMs)
      return known && holds() ? run : null
    }
    if (p.unsure.has(server)) return null
    // With the name and the thread, Codex uses the connection that it has.
    const read = p.rpc
      .read(
        "mcpServerStatus/list",
        {
          threadId: p.threadId,
          serverName: server,
          detail: "toolsAndAuthOnly",
        },
        mcpServerStatus,
      )
      .catch(() => null)
      .then((answer) => {
        const [one, ...others] = answer?.data ?? []
        const isWeb = (one?.httpOrigin ?? null) !== null
        // A late answer of a program lets the next card ask again.
        if ((p.starts.get(server) ?? 0) === run) {
          if (isWeb) p.unsure.add(server)
          else p.unsure.delete(server)
        }
        return (
          !isWeb &&
          one?.name === server &&
          others.length === 0 &&
          (one.environmentId ?? null) === null &&
          one.runtimeStatus === "connected"
        )
      })
    const isProgram = await inTime(read, serverMs, () => {
      if ((p.starts.get(server) ?? 0) === run) p.unsure.add(server)
    })
    // The owner can allow a write in that time.
    return isProgram && holds() ? run : null
  }

  /**
   * Asks the owner an approval: a command, a file change or a `wish`. A
   * request of no live turn gets a decline, and one of a stopped turn a cancel.
   */
  async function approve(
    p: Proc,
    method: string,
    id: string | number,
    params: unknown,
    wish: Wish | null,
  ) {
    const answer = wish?.answer ?? decisionAnswer
    const withdrawn = new AbortController()
    const ask: Ask = {
      proc: p,
      id,
      cancel: answer("cancel"),
      answered: false,
      withdrawn,
    }
    const lost = () => {
      log(`runner: declined Codex ${method}, which names no turn that runs`)
      respond(null, ask, answer("decline"))
    }
    const turnId = turnIdOf(params)
    const turn = turnFor(p, turnId)
    if (turn === null) return lost()
    if (turn.stopped) return respond(null, ask, ask.cancel)
    // Before the wait: Codex can take the request back in that time, and a stop
    // or an end of the turn answers it.
    turn.asks.set(id, ask)
    const command =
      method === "item/commandExecution/requestApproval"
        ? askedCommand(params)
        : null
    const holds =
      command !== null &&
      p.lasting &&
      (await holdsGrant(config.cwd, command, {
        ...process.env,
        ...p.access.variables,
      }))
    // The owner can allow a write in that time.
    const own = holds && p.lasting ? config.cwd : null
    const server = wish?.server ?? null
    const run = server === null ? null : await runOf(p, server)
    if (ask.answered) return
    const lookup = (itemId: string) => {
      const { step, item } = map.lookup(itemId)
      const early = p.items.get(itemKey(p.threadId ?? "", itemId))
      return { step, item: item ?? early ?? null }
    }
    const asked =
      wish === null
        ? approvalAsk(method, params, lookup, own, null, p.grants !== null)
        : wish.asked(map.lookup(wish.itemId).step, null, run)
    // Codex can name the turn in that time, and it can be another one.
    if (asked === null || turnFor(p, turnId) !== turn) {
      turn.asks.delete(id)
      return lost()
    }
    if ("declined" in asked) {
      notice(turn, String(id), asked.declined)
      return respond(turn, ask, answer("decline"))
    }
    const { keys } = asked
    if (keys.length > 0 && keys.every((key) => p.grants?.has(key))) {
      log(`runner: answered Codex approval ${id} by a lasting answer`)
      return respond(turn, ask, answer("accept"))
    }
    ask.writes = asked.writes
    ask.keys = keys
    let decision: Decision = "cancel"
    let note = ""
    try {
      const reply = await sink.approval(turn.id, asked.ask, withdrawn.signal)
      decision = decisionOf(reply, asked.ask.options ?? [])
      if (decision === "cancel") stopByAnswer(turn)
      note = reply.note?.trim() ?? ""
    } catch (error) {
      if (withdrawn.signal.aborted) return
      // The card closed with no answer, as at the end of the turn. A refused
      // ask never reached the owner: a decline lets the turn go on, where a
      // cancel would stop it, and the line tells the owner why.
      if (error instanceof AskRefused) {
        decision = "decline"
        notice(turn, String(id), error.message)
      }
    }
    const ok = decide(turn, ask, decision, answer(decision))
    if (note !== "") {
      const to = { threadId: p.threadId, turnId: turn.codexTurn }
      const goes = ok && decision !== "cancel"
      void sendNote(turn, asked.ask.toolUseId, note, goes ? to : null)
    }
    // "Deny and stop" ends the turn, as a stop does.
    if (decision === "cancel" && !turn.finished) halt(turn)
  }

  /**
   * Ends the lasting answers that an allowed write can turn against the owner,
   * for the rest of the process: what the agent leaves there stays.
   */
  function endGrants(p: Proc, writes: Writes) {
    if (writes === "access") p.grants = null
    else {
      const own = followed(config.cwd)
      const { files } = writes
      const inside = files.every((path) => covers(own, followed(path)))
      if (files.length > 0 && inside) return
      for (const key of p.grants ?? []) {
        if (key.startsWith(COMMAND_KEY) || key.startsWith(TOOL_KEY)) {
          p.grants?.delete(key)
        }
      }
      p.wrote = true
    }
    p.lasting = false
  }

  /**
   * Sends the decision of the owner. True when Codex got it and a note can
   * follow: a note with "Deny and stop" would reach a turn that stops.
   */
  function decide(
    turn: Turn,
    ask: Ask,
    decision: Decision,
    answer: unknown,
  ): boolean {
    respond(turn, ask, answer)
    // A stop sent its cancel before the owner answered: the log says what
    // Codex got, not what the owner tapped.
    const same = isDeepStrictEqual(ask.sent, answer)
    if (same && (decision === "accept" || decision === "acceptForSession")) {
      const { proc: p, writes, keys = [] } = ask
      if (writes) endGrants(p, writes)
      if (decision === "acceptForSession") {
        const has = (start: string) => keys.some((key) => key.startsWith(start))
        const ended =
          (has(COMMAND_KEY) && !p.lasting) || (has(TOOL_KEY) && p.wrote)
        // The owner can allow a write while this card is open.
        if (p.grants === null || ended) {
          notice(turn, String(ask.id), NOT_KEPT_LINE)
        } else for (const key of keys) p.grants.add(key)
      }
    }
    if (same) {
      log(`runner: answered Codex approval ${ask.id} with ${decision}`)
    } else {
      log(
        `runner: Codex approval ${ask.id} got the answer of a stop, not the owner's ${decision}`,
      )
    }
    return same && decision !== "cancel"
  }

  /** The sub-agent of a thread, with its name in Codex. */
  async function agentNamed(p: Proc, agent: string): Promise<AskingAgent> {
    const read = await p.rpc
      .read("thread/read", { threadId: agent, includeTurns: false }, agentRead)
      .catch(() => null)
    const source = agentSource.safeParse(read?.thread.source)
    const path = source.success
      ? source.data.subAgent.thread_spawn.agent_path
      : null
    const name = path?.replace(/^\/root\//, "") || read?.thread.agentNickname
    return { name: name || null }
  }

  /**
   * The turn that shows the card of a sub-agent: the one that runs, or else a
   * new one, as a sub-agent can outlive its turn. Null when a turn of the owner
   * starts at this moment.
   */
  async function turnForAgent(p: Proc): Promise<Turn | null> {
    const turn = turnOn(p)
    if (turn !== null || live !== null || p.gone || disposed) return turn
    opening ??= openTurn(p).finally(() => (opening = null))
    return opening
  }

  async function openTurn(p: Proc): Promise<Turn | null> {
    const turn = newTurn(randomUUID(), { ...p.applied })
    turn.proc = p
    turn.held = { status: "completed" }
    // A stop of the owner can come before the queue answers here.
    turns.set(turn.id, turn)
    cancelIdle()
    const taken = await sink
      .begin(turn.id, p.applied.model || p.model, "approval")
      .catch(() => false)
    if (!taken) {
      turns.delete(turn.id)
      if (live === null && !p.gone) scheduleIdle()
      return null
    }
    if (turn.finished) return turn
    live = turn
    p.owner = turn.id
    map.reset()
    // The exit of Codex found no turn to end.
    if (p.gone) {
      finish(
        turn,
        errorResult("error_during_execution", "Codex exited during the turn."),
      )
    }
    return turn
  }

  // Whether a stop of the turn ends the sub-agent too. One of an earlier turn
  // runs on, but a turn that opened for the card has no other work.
  function endsWith(turn: Turn, p: Proc, agent: string): boolean {
    return turn.codexTurn === null
      ? !turn.requested && turn.held !== null
      : p.work.of(turn.codexTurn).agents.has(agent)
  }

  /**
   * Asks the owner an approval of a sub-agent, with the card of the main agent
   * and the name of the sub-agent. An approval that can get no card is declined
   * with a line.
   */
  async function approveAgent(
    p: Proc,
    method: string,
    id: string | number,
    agent: string,
    params: unknown,
    wish: Wish | null,
  ) {
    const ask: AgentAsk = {
      proc: p,
      id,
      cancel: (wish?.answer ?? decisionAnswer)("cancel"),
      answered: false,
      threadId: agent,
      turnId: turnIdOf(params) ?? "",
      withdrawn: new AbortController(),
    }
    p.agentAsks.set(id, ask)
    try {
      await askForAgent(p, method, ask, params, wish)
    } finally {
      if (p.agentAsks.get(id) === ask) p.agentAsks.delete(id)
      const turn = turnOn(p)
      if (turn !== null) release(turn)
    }
  }

  async function askForAgent(
    p: Proc,
    method: string,
    ask: AgentAsk,
    params: unknown,
    wish: Wish | null,
  ) {
    const answer = wish?.answer ?? decisionAnswer
    const { threadId: agent } = ask
    const id = String(ask.id)
    // The item can end while the name is on its way.
    const lookup = (itemId: string) => ({
      step: null,
      item: p.items.get(itemKey(agent, itemId)) ?? null,
    })
    const askedBy = (named: AskingAgent) =>
      wish === null
        ? approvalAsk(method, params, lookup, null, named)
        : wish.asked(null, named, null)
    const fits = askedBy({ name: null })
    const named =
      fits === null || "declined" in fits
        ? fits
        : askedBy(await agentNamed(p, agent))
    const shows = named !== null && "ask" in named ? named.ask : null
    if (named !== null && "ask" in named) ask.writes = named.writes
    const turn = shows === null || ask.answered ? null : await turnForAgent(p)
    // Codex took the request back.
    if (ask.answered || p.gone) return
    if (shows === null || turn === null) {
      log(`runner: declined Codex ${method} of a sub-agent`)
      tellAgentAsk(p, id, agent, params, wish?.wanted)
      return respond(null, ask, answer("decline"))
    }
    const to = { threadId: agent, turnId: ask.turnId }
    const interrupt = () => {
      // Codex stops the agent itself for the cancel of any other approval.
      if (wish !== null && !p.gone) interruptIn(p, to.threadId, to.turnId)
    }
    const ends = endsWith(turn, p, agent)
    ask.cancel = answer(ends ? "cancel" : "decline")
    if (ends) ask.interrupt = interrupt
    if (turn.stopped || turn.finished || turn.ending) {
      tellAgentAsk(p, id, agent, params, wish?.wanted)
      respond(null, ask, ask.cancel)
      return ask.interrupt?.()
    }
    turn.asks.set(ask.id, ask)
    let decision: Decision
    let note = ""
    try {
      const reply = await sink.approval(turn.id, shows, ask.withdrawn.signal)
      decision = decisionOf(reply, shows.options ?? [])
      if (decision === "cancel") stopByAnswer(turn)
      note = reply.note?.trim() ?? ""
    } catch (error) {
      if (ask.withdrawn.signal.aborted) return
      // The card closed with no answer. Only a "Deny and stop" of the owner
      // stops the turn.
      if (error instanceof AskRefused) notice(turn, id, error.message)
      return respond(turn, ask, answer("decline"))
    }
    const ok = decide(turn, ask, decision, answer(decision))
    if (decision === "cancel") interrupt()
    // The turn can end with the answer, so the line of a lost note goes first.
    if (note !== "") {
      const goes = ok && decision !== "cancel"
      await sendNote(turn, shows.toolUseId, note, goes ? to : null)
    }
    if (decision === "cancel" && !turn.finished) halt(turn)
  }

  // Codex takes back an approval when the work that needs it ends first, for
  // example when the main agent interrupts a sub-agent. The card then closes.
  function withdraw(p: Proc, params: unknown) {
    const one = resolvedNotice.safeParse(params)
    if (!one.success) return
    const turn = turnOn(p)
    const { requestId: id } = one.data
    const ask = p.agentAsks.get(id) ?? turn?.asks.get(id)
    if (ask?.withdrawn === undefined || ask.answered) return
    ask.answered = true
    if (turn?.asks.get(ask.id) === ask) turn.asks.delete(ask.id)
    ask.withdrawn.abort()
  }

  // The approval of a file change names only its item, which holds the files.
  // The one of an input names the item of the command that takes it.
  function keepItem(p: Proc, method: string, params: unknown) {
    const one = itemNotice.safeParse(params)
    if (!one.success) return
    const { threadId: from, item } = one.data
    const kept =
      item.type === "commandExecution" ||
      (item.type === "fileChange" && from !== p.threadId)
    if (!kept) return
    if (method === "item/started") p.items.set(itemKey(from, item.id), item)
    else p.items.delete(itemKey(from, item.id))
  }

  /**
   * Sends the owner's note after the answer, as a steer of the Codex turn that
   * asked: the Codex answer has no field for it. A note that cannot go gets a
   * line, and so does one that the agent did not read before the turn ended.
   * Codex takes no steer for a sub-agent of its newer models (measured on Codex
   * CLI 0.172.0).
   */
  async function sendNote(
    turn: Turn,
    toolUseId: string,
    note: string,
    to: { threadId: string | null; turnId: string | null } | null,
  ) {
    const p = turn.proc
    const goes =
      to !== null &&
      to.turnId !== null &&
      !turn.stopped &&
      !turn.finished &&
      p !== null &&
      !p.gone
    if (!goes) return notice(turn, toolUseId, NO_NOTE_LINE)
    const id = crypto.randomUUID()
    turn.notes.set(id, { toolUseId, reader: readerOf(turn, p, to.threadId) })
    await steerCodex(turn, p.rpc, id, to, noteSteer(note)).catch(() =>
      loseNote(turn, id),
    )
  }

  function readerOf(turn: Turn, p: Proc, to: string | null): Note["reader"] {
    if (to === null || to === p.threadId) return "main"
    const { codexTurn } = turn
    const own = codexTurn !== null && p.work.of(codexTurn).agents.has(to)
    return own ? "own" : "earlier"
  }

  /**
   * One line for a note that the agent did not read. A sub-agent can refuse it
   * after the end of the turn: the next turn then shows the line.
   */
  function loseNote(turn: Turn, id: string) {
    const lost = turn.notes.get(id)
    if (lost === undefined) return
    turn.notes.delete(id)
    notice(turn, lost.toolUseId, NO_NOTE_LINE)
    if (turn.finished) missed.push(NO_NOTE_LINE)
  }

  /**
   * Asks the owner a question of Codex. A secret question never reaches
   * the card: it gets an empty list and a line (spec rule 6).
   */
  async function askUser(p: Proc, id: string | number, params: unknown) {
    const { plan, ids, turnId } = questionPlan(params)
    const turn = turnFor(p, turnId)
    const empty = questionResult(ids, [], null)
    const ask: Ask = { proc: p, id, cancel: empty, answered: false }
    if (turn === null) {
      log("runner: skipped a Codex question, which names no turn that runs")
      return respond(null, ask, empty)
    }
    if (turn.stopped) return respond(null, ask, empty)
    if (plan === null) {
      notice(turn, String(id), UNFIT_QUESTION_LINE)
      return respond(null, ask, empty)
    }
    if (plan.secret) notice(turn, plan.itemId, SECRET_LINE)
    if (plan.shown.length === 0) return respond(null, ask, empty)
    turn.asks.set(id, ask)
    let answer: Awaited<ReturnType<typeof sink.question>> | null = null
    try {
      answer = await sink.question(turn.id, {
        step: map.lookup(plan.itemId).step,
        toolUseId: plan.itemId,
        questions: plan.shown,
      })
    } catch (error) {
      // The card closed with no answer, as at the end of the turn. A refused
      // question gets the empty answer too, and a line for the owner.
      if (error instanceof AskRefused) notice(turn, plan.itemId, error.message)
    }
    respond(turn, ask, questionResult(plan.ids, plan.shown, answer))
  }

  /** Answers a request of Codex. False for a method it does not know. */
  function request(
    p: Proc,
    method: string,
    id: string | number,
    params: unknown,
  ): boolean {
    // A request with the id of one that still waits gets its refusal, and
    // the first keeps its place.
    const open = turnOn(p)?.asks.get(id) ?? p.agentAsks.get(id)
    if (open !== undefined && !open.answered) {
      const refusal = refusalOf(method, params)
      if (refusal === undefined) return false
      log(
        `runner: refused Codex ${method}, which reuses the id ${id} of a request that waits`,
      )
      respond(null, { proc: p, id, cancel: refusal, answered: false }, refusal)
      return true
    }
    const wish = wishOf(p, method, params)
    if (wish !== null || approvalMethods.has(method)) {
      // First, as a turn that Codex did not name yet would take the ask of a
      // sub-agent as its own.
      const agent = agentOf(p, params)
      if (agent === null) void approve(p, method, id, params, wish)
      else void approveAgent(p, method, id, agent, params, wish)
      return true
    }
    if (method === "item/tool/requestUserInput") {
      void askUser(p, id, params)
      return true
    }
    const decline = declines[method]
    if (decline === undefined) return false
    const agent = agentOf(p, params)
    if (agent !== null) {
      log(`runner: declined Codex ${method} of a sub-agent`)
      tellAgentAsk(p, String(id), agent, params)
    } else {
      const line = declineLine(method, params)
      notice(turnFor(p, turnIdOf(params)), String(id), line)
    }
    respond(null, { proc: p, id, cancel: decline, answered: false }, decline)
    return true
  }

  function handle(
    p: Proc,
    message: { method: string; id?: string | number; params?: unknown },
  ): boolean {
    const { method, id, params } = message
    if (id !== undefined) return request(p, method, id, params)
    if (quiet.has(method)) return true
    if (method === "serverRequest/resolved") {
      withdraw(p, params)
      return true
    }
    if (method === "mcpServer/startupStatus/updated") {
      const { data: one } = mcpServerStartup.safeParse(params)
      // A sub-agent starts servers of its own.
      const isOwn = (one?.threadId ?? p.threadId) === p.threadId
      if (one?.status === "starting" && isOwn) {
        const run = p.starts.get(one.name) ?? 0
        p.starts.set(one.name, run + 1)
        // The first start is the one of the config that the runner read.
        if (run > 0) p.unsure.delete(one.name)
      }
      return true
    }
    if (method === "item/started" || method === "item/completed") {
      keepItem(p, method, params)
      p.calls.note(method, params)
    }
    const work = p.work.note(method, params, p.threadId)
    if (work?.cut === true) void endLate(p, work)
    const turn = turnOn(p)
    if (method === "item/started" && turn !== null) readSteer(turn, params)
    const isTurn = method === "turn/started" || method === "turn/completed"
    if (isTurn || turnMethods.has(method)) {
      const one = isTurn ? turnNotice.safeParse(params) : null
      if (one?.success === false) return false
      if (turn === null) return true
      const codexTurn =
        one?.data?.turn.id ??
        (params as { turnId?: unknown } | undefined)?.turnId
      if (typeof codexTurn !== "string" || endedTurns.has(codexTurn)) {
        return true
      }
      if (turn.codexTurn === null) {
        // Before `turn/start`, a notice names an earlier turn.
        if (!turn.requested) return true
        if (method !== "turn/started") {
          turn.early.push({ method, params })
          return true
        }
        // A sub-agent of an earlier turn can start a turn of its own now.
        if (one?.data?.threadId !== p.threadId) return true
        adopt(turn, codexTurn)
      }
      onTurn(turn, method, params)
      return true
    }
    if (method === "account/rateLimits/updated") {
      return onRateLimits(p, params)
    }
    if (method === "error") {
      const error = (params as { error?: { message?: unknown } } | undefined)
        ?.error?.message
      if (turn !== null && typeof error === "string") turn.error = error
      return true
    }
    return false
  }

  // The windows go to the plan limits of the runner, and a turn writes one
  // sample of each into its log, as a Claude turn does (spec section 5.8).
  function onRateLimits(p: Proc, params: unknown): boolean {
    const one = rateLimitSnapshot.safeParse(params)
    if (!one.success) return false
    // A sparse update: a null window keeps the last value of that window.
    const windows = recordCodexLimits(one.data.rateLimits, "update", p.limits)
    const turn = turnOn(p)
    if (turn === null) return true
    for (const { window, utilization, resetsAt, status } of windows) {
      sink.event(turn.id, {
        type: "rate_limit.sample",
        window,
        utilization,
        resetsAt,
        status,
      })
    }
    return true
  }

  async function exited(p: Proc) {
    p.gone = true
    tellEnd(p, turnOn(p), "Codex exited.")
    if (proc === p) {
      proc = null
      cancelIdle()
    }
    // Codex is gone, so no process of it starts after now.
    const at = Date.now()
    const left = await endProcessGroup(p.pid, {
      since: p.since,
      until: at,
      ...(config.records === undefined ? {} : { records: config.records }),
    }).catch(() => [p.pid])
    await removeTemp(p.temp)
    sink.exited(p.owner, p.pid, { at, gone: left.length === 0 })
    // Codex can die before it ends the commands of the turn that runs.
    await endLeft(p, turnOn(p)?.codexTurn ?? null)
    const turn = turnOn(p)
    if (turn === null) return
    const stuck = await p.stuck
    if (stuck.length > 0) {
      const line = `Codex left a process that did not end: ${stuck.join(", ")}.`
      emit(turn, map.close("error"))
      notice(turn, "stop", line)
    }
    emit(turn, map.close(turn.stopped ? "stopped" : "error"))
    finish(
      turn,
      turn.stopped && turn.failure === null
        ? stoppedEnd(map.usage())
        : errorResult(
            "error_during_execution",
            turn.failure ?? "Codex exited during the turn.",
            map.usage(),
          ),
    )
  }

  // The process of the thread, started and checked when there is none.
  async function ensure(turn: Turn): Promise<Proc> {
    if (proc !== null && !proc.gone) return proc
    let p: Proc | null = null
    const temp = await makeTemp()
    const env = codexEnv(config.cwd, temp.path)
    // Before the start of Codex, which reads the same file.
    const plain = callsPlainly(env, codexHome(env))
    let rpc: Rpc
    // Before the start of the process, at whole seconds, as `ps` gives it.
    const since = Math.floor(Date.now() / 1_000) * 1_000
    try {
      rpc = startCodex(config.path, {
        // Codex reads the config of its own folder for the whole process, so
        // the thread folder could name the folder of its databases and logs.
        // Each call names the thread folder instead.
        cwd: "/",
        env,
        handle: (message) => (p === null ? false : handle(p, message)),
        log,
      })
    } catch (error) {
      // Each throw before the spawn, such as an interpreter that the runner
      // does not trust, would leave the folder.
      await removeTemp(temp)
      throw error
    }
    if (rpc.pid === undefined) {
      await rpc.exited
      await removeTemp(temp)
      throw new Error("Codex CLI did not start. Run `codex` in a terminal.")
    }
    const started: Proc = {
      rpc,
      pid: rpc.pid,
      since,
      threadId: null,
      served: servedKey(config.threadTools),
      work: makeWorkLog(),
      items: new Map(),
      calls: toolCalls(),
      agentAsks: new Map(),
      model: "",
      access: noAccess,
      lasting: false,
      wrote: false,
      starts: new Map(),
      unsure: new Set(),
      web: new Map(),
      grants: new Set(),
      applied: { ...turn.options },
      owner: turn.id,
      gone: false,
      toldEnd: false,
      stuck: Promise.resolve([]),
      handled: Promise.resolve(),
      temp,
    }
    p = started
    proc = started
    started.handled = rpc.exited.then(() => exited(started))
    sink.process(turn.id, started.pid)
    const startup = timers.set(() => void rpc.close(), startupMs)
    try {
      // `thread/backgroundTerminals/*` needs the capability.
      const { refused, limits } = await checkCodex(rpc, {
        experimentalApi: true,
      })
      started.limits = limits
      if (refused !== null) throw new Error(refused.reason)
      started.access = await readOwnerAccess(rpc, ownerConfigFile(env))
      const folder = await readFolderConfig(rpc, config.cwd)
      started.lasting = canLast(started.access, folder)
      const { model, mode } = turn.options
      const preset = presetOf(mode, config.holdsData?.() === true)
      // Both are read at each process start, as Codex reads its config.
      const untrusted =
        (config.inside?.() ?? true) || ownerUntrusts(config.cwd, env)
      const loaded = untrusted ? undefined : folder.nearest
      const tables = [
        started.access.servers,
        at(loaded, "mcp_servers"),
      ] as const
      started.unsure = webServers(...tables)
      // With this feature, the system settings can name a proxy.
      const features = at(started.access.all, "features")
      const proxied = at(features, "respect_system_proxy") ?? false
      if (plain && proxied === false) started.web = httpsServers(...tables)
      const common = {
        cwd: config.cwd,
        ...(model === "" ? {} : { model }),
        sandbox: preset.sandbox,
        approvalPolicy: preset.approvalPolicy,
        // A folder that picks the model reviewer would skip each card.
        approvalsReviewer: started.access.reviewer,
        // A resume takes the roots that Codex saved with the thread, unless
        // the call gives them. A saved root can come from the folder.
        runtimeWorkspaceRoots: [config.cwd, ...started.access.writableRoots],
        config: {
          ...sandboxConfig(started.access, temp.path),
          ...reviewConfig(started.access),
          // One table: a server name can hold a dot, which splits a dotted
          // key, and Codex takes the keys of `config` in no fixed order.
          mcp_servers: {
            ...joined(
              approvalConfig(
                started.access.servers,
                folder.servers,
                at(loaded, "mcp_servers"),
              ),
              {
                ...cwdConfig(
                  started.access.servers,
                  folder,
                  !untrusted,
                  config.cwd,
                ),
                // The file of the folder can change after the runner read it.
                ...Object.fromEntries(
                  [...started.web].map(([name, url]) => [name, { url }]),
                ),
              },
            ),
            ...mcpConfig(config.threadTools),
          },
          ...toolConfig(started.access.all, loaded, started.access.reviewer),
          ...trustConfig(config.cwd, untrusted),
        },
      }
      const opened = await (
        threadId === null
          ? rpc.read("thread/start", common, threadOpened)
          : rpc.read("thread/resume", { threadId, ...common }, threadOpened)
      ).catch((error: unknown) => {
        throw openFault(error)
      })
      started.threadId = opened.thread.id
      started.model = opened.model ?? model
      // `thread/start` takes no effort, so the first turn sends it.
      started.applied = { model, mode }
      threadId = opened.thread.id
      save()
      return started
    } catch (error) {
      await rpc.close()
      await started.handled
      throw error
    } finally {
      timers.clear(startup)
    }
  }

  // A process holds one Codex thread, so a fresh one needs a new process.
  // The save makes a turn after a restart start no older thread.
  async function leaveThread() {
    const p = proc
    if (p !== null) {
      await p.rpc.close()
      await p.handled
    }
    threadId = null
    sink.saved({ threadId: "", nextStep: map.nextStep() })
  }

  // Codex takes its tool servers only as it opens a thread, so a turn with
  // other tools goes on in the same thread in a new process (automations
  // spec 5.7). Work in the background would end with the process, so then the
  // old tools stay: the tool server refuses a call of a wrong turn.
  async function leaveOldTools() {
    const p = proc
    if (p === null || p.gone || p.work.runs()) return
    if (p.served === servedKey(config.threadTools)) return
    await p.rpc.close()
    await p.handled
  }

  async function run(turn: Turn, text: string, how: How) {
    const resumed = how === "resume"
    try {
      await (how === "fresh" ? leaveThread() : leaveOldTools())
      if (turn.stopped) return finish(turn, stoppedEnd())
      // The turn goes on in a Codex thread of an earlier turn.
      const known = threadId !== null
      const p = await ensure(turn)
      turn.proc = p
      p.owner = turn.id
      // A stop during the start of the process starts no Codex turn.
      if (turn.stopped) return finish(turn, stoppedEnd())
      map.reset()
      // The runner writes the `run.start` of a resume itself.
      if (!resumed) {
        sink.event(turn.id, {
          type: "run.start",
          model: turn.options.model || p.model,
          tools: [],
          sessionId: p.threadId ?? "",
          resumed: known,
        })
      }
      for (const line of missed.splice(0)) show(turn, "agent", line)
      const { model, effort, mode } = turn.options
      const applied = p.applied
      const preset = presetOf(mode, config.holdsData?.() === true)
      turn.requested = true
      // Such a turn writes everywhere with no card.
      if (preset.sandbox === "danger-full-access") endGrants(p, "access")
      const answer = await p.rpc.read(
        "turn/start",
        {
          threadId: p.threadId,
          // Codex keeps it with the message, so `fork` finds the turn again.
          clientUserMessageId: turn.id,
          input: input(text),
          ...(model !== "" && model !== applied.model ? { model } : {}),
          ...(effort !== undefined && effort !== applied.effort
            ? { effort }
            : {}),
          ...(mode !== applied.mode
            ? {
                approvalPolicy: preset.approvalPolicy,
                sandboxPolicy: policyOf(preset, p.access),
              }
            : {}),
        },
        turnStarted,
      )
      p.applied = { ...turn.options }
      if (!turn.finished) adopt(turn, answer.turn.id)
      await turn.done.promise
    } catch (error) {
      // The exit of Codex ends a stopped turn, after its processes ended.
      if (turn.stopped && error instanceof CodexEnded) await turn.proc?.handled
      if (turn.finished) return
      emit(turn, map.close(turn.stopped ? "stopped" : "error"))
      finish(
        turn,
        turn.stopped
          ? stoppedEnd()
          : errorResult("driver_error", messageOf(error)),
      )
    }
  }

  // It throws before it changes any state, so a rejected request did nothing.
  function begin(id: string, message: Draft, how: How) {
    noAttachments(message)
    if (disposed) throw new Error("The Codex driver is closed.")
    if (turns.has(id)) throw new Error(`The turn ${id} exists already.`)
    if (live !== null) throw new Error(`The turn ${live.id} still runs.`)
    const turn = newTurn(id, { ...config.options() })
    turns.set(id, turn)
    live = turn
    cancelIdle()
    last = last.then(() => run(turn, message.text, how))
  }

  return {
    modes: codexModes,
    get models() {
      return config.models?.() ?? []
    },
    steers: true,
    async start(turn, message, setup) {
      begin(turn, message, setup?.session === "fresh" ? "fresh" : "go on")
    },
    async resume(turn, data, note) {
      if (!isCodexData(data) || data.threadId === "") {
        throw new Error("The saved data names no Codex thread.")
      }
      if (live !== null) throw new Error(`The turn ${live.id} still runs.`)
      if (proc === null) {
        threadId = data.threadId
      }
      begin(turn, { id: turn, text: note }, "resume")
    },
    // The steer joins the Codex turn that runs (`turn/steer`). A turn that
    // Codex has not started yet takes none: a wait here would hold a stop of
    // the owner back too. The queue keeps the message then.
    async steer(id, message) {
      const turn = turns.get(id)
      if (turn === undefined || turn.stopped || turn.finished) {
        throw new Error(`The turn ${id} takes no more input.`)
      }
      noAttachments(message)
      const { proc: p, codexTurn } = turn
      // Codex ended a turn that is held or ending, so it refuses a steer.
      const over = turn.held !== null || turn.ending
      if (codexTurn === null || p === null || p.gone || over) {
        throw new Error(`The turn ${id} takes no more input.`)
      }
      // A message that Codex refuses goes back to the queue at once. The
      // runner runs one command of the thread at a time, so a long wait for a
      // Codex that hangs would hold a stop back. Messages that come close
      // together share one wait, so their number does not change the longest
      // time. One with no answer in time stays unread until the turn ends.
      turn.unread.add(message.id)
      const to = { threadId: p.threadId, turnId: codexTurn }
      const wait = turn.steerWait
      const begun = now()
      if (begun - wait.endedAt >= steerAnswerMs) wait.leftMs = steerAnswerMs
      const late = Promise.withResolvers<void>()
      const timer = timers.set(() => {
        wait.leftMs = 0
        late.resolve()
      }, wait.leftMs)
      let waits = true
      try {
        await Promise.race([
          steerCodex(turn, p.rpc, message.id, to, message.text).catch(
            (error: unknown) => {
              // The end of a turn named it as unread, so it is in the queue.
              if (!waits || turn.finished) return
              turn.unread.delete(message.id)
              throw error
            },
          ),
          late.promise,
        ])
      } finally {
        waits = false
        timers.clear(timer)
        wait.endedAt = now()
        const used = Math.max(0, wait.endedAt - begun)
        wait.leftMs = Math.max(0, wait.leftMs - used)
      }
    },
    // It resolves when the turn has ended. The process stays for the next
    // turn (spec section 5.6), unless Codex did not stop in time.
    async stop(id) {
      const turn = turns.get(id)
      if (turn === undefined) return
      halt(turn)
      await turn.done.promise
    },
    // The runner tracks no task of Codex in the background. The thread host
    // ends the kept process group when it halts (runner spec 5.5), so
    // nothing is left to end here.
    async endTasks() {},
    // The steps of the copy go on from the steps of this thread. A process of
    // its own makes the copy: the one of the thread would load the copy too,
    // with a second set of its tool servers.
    async fork(point, title) {
      const nextStep = map.nextStep()
      if (point === null) return { threadId: "", nextStep } satisfies CodexData
      const temp = await makeTemp()
      try {
        const forked = await forkBefore(point, {
          path: config.path,
          env: codexEnv(config.cwd, temp.path),
          title,
          timeoutMs: startupMs,
          log,
        })
        return { threadId: forked, nextStep } satisfies CodexData
      } finally {
        await removeTemp(temp)
      }
    },
    async dropFork(made) {
      const { threadId } = made as CodexData
      if (threadId === "") return
      try {
        const temp = await makeTemp()
        try {
          await dropCopy(threadId, {
            path: config.path,
            env: codexEnv(config.cwd, temp.path),
            timeoutMs: startupMs,
            log,
          })
        } finally {
          await removeTemp(temp)
        }
      } catch (error) {
        const why = error instanceof Error ? error.message : "no reason"
        log(`The copy of a Codex thread stays: ${why}`)
      }
    },
    async dispose() {
      disposed = true
      cancelIdle()
      const p = proc
      if (p !== null) {
        await p.rpc.close()
        await p.handled
      }
    },
  }
}
