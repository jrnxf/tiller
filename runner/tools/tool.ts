// The type of a thread tool (tools for threads spec, section 5.1): a zod
// input, a description, a handler that takes the context of the calling
// thread, and a mark for a tool that changes something. No transport and no
// driver code: the tool server of `runner/mcp/` serves these.

import type {
  AutomationFrom,
  AutomationLinkEvent,
  AutomationNoteEvent,
  AutomationQuietEvent,
  ChatShowEvent,
  Command,
  Entry,
  GithubSignIn,
  PrLinkEvent,
  Receipt,
  ThreadState,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import type { z } from "zod"

import type { StoredAttachment } from "../attachments/store"
import type { Children } from "../core/children"
import type { GithubClient, PullRequestRead } from "../github/client"
import type { AutomationApi } from "../hub/automations"
import type {
  ApprovalAsk,
  ApprovalReply,
  DriverChoice,
  DriverModes,
  SecretAsk,
  SecretReply,
  ToolServerAccess,
} from "../queue/types"
import type { Repositories } from "../repositories/list"
import type { StoredPullRequest } from "../store/store"

/**
 * The MCP paths of the tool server. Each one is one MCP server. `run` holds
 * the tools of a turn that an automation started (automations spec 5.7).
 */
export const TOOL_SERVERS = [
  "thread",
  "pr",
  "chat",
  "automations",
  "run",
] as const
export type ToolServerName = (typeof TOOL_SERVERS)[number]

/**
 * The servers that the agent of a thread gets now, each with its URL. The
 * `automations` server is one of them only while the runner is paired with a
 * hub (automations spec 5.12), and `run` only in a turn of an automation. An
 * agent lists its tools at the start of its session, so the Claude Code and
 * Codex drivers compare this list at each turn with the one that the session
 * started with. An ACP agent keeps the list of its live process. The URL of
 * `run` names its tools, so two turns with other tools differ too.
 */
export function servedTools({
  urls,
}: ToolServerAccess): { name: ToolServerName; url: string }[] {
  return TOOL_SERVERS.flatMap((name) => {
    const url = urls[name]
    return url === undefined ? [] : [{ name, url }]
  })
}

/** One text for the servers of now. It changes when a session lacks a tool. */
export function servedKey(access: ToolServerAccess | undefined): string {
  return access === undefined
    ? ""
    : servedTools(access)
        .map(({ url }) => url)
        .join(" ")
}

/** What the tool server knows of the calling thread, from its token. */
export type Caller = {
  thread: string
  /** The turn that runs. A call comes only during a live turn. */
  turn: string
  /** Ends with this turn, even if the next one starts at once. */
  signal: AbortSignal
  /** The narrower of the query mode and the current setting. */
  mode: string
  /**
   * The modes of the driver of the thread, with their rank. Null when the
   * runner made no driver for the thread.
   */
  modes: DriverModes | null
  /** The parent of the thread, or null for a thread of the owner. */
  parent: string | null
  /**
   * The words of the owner that this turn works on, or null for a turn that
   * an automation, the watch or another thread started.
   */
  asked: OwnerWords | null
  /** The automation whose message started this turn, or null. */
  automation: AutomationFrom | null
}

/** The newest message of the owner in a turn (automations spec 5.12). */
export type OwnerWords = {
  /** The IANA time zone of the device that sent it, or null with none. */
  timeZone: string | null
}

/** The mode of a thread, as the child thread tools compare it. */
export type ThreadMode = {
  modes: DriverModes | null
  /** The setting of the thread, for its next turn. */
  setting: string
  /** The mode that the turn that runs started in, or null. */
  running: string | null
}

/** The pull requests of the threads, for the `pr` tools (spec 5.9). */
export type PullRequestAccess = {
  /** The GitHub client of the runner: `gh` with the owner's sign-in. */
  github: GithubClient
  /** The sign-in of the last check, or undefined before the first one. */
  signIn(): GithubSignIn | undefined
  /** The pull request rows of a thread, oldest link first. */
  rows(thread: string): StoredPullRequest[]
  /**
   * Links a pull request to a thread: the `pr.link` entry and the row in
   * one step. False when the thread has it already or is gone.
   */
  link(
    thread: string,
    event: PrLinkEvent,
    read: PullRequestRead,
  ): Promise<boolean>
  /** Asks the watch to read the pull requests of a thread at once. */
  poke(thread: string): void
}

/** What `chat.show` needs of the runner (runner spec 5.10). */
export type ShowAccess = {
  /**
   * Where the thread may show a file from. `cwd` is where its agent works,
   * which a relative path starts at. `roots` are the folders whose files it
   * may show: the folder of its place, and the folder of its copies when
   * that is a real folder at its own path (spec 5.9). `data` is the data
   * folder of the runner: a folder that holds it is no root.
   */
  folders(
    thread: string,
  ): Promise<{ cwd: string; roots: string[]; data: string }>
  /** Stores bytes with the limits of an upload (`AttachmentStore.put`). */
  put(
    body: ReadableStream<Uint8Array> | Uint8Array,
    name: string,
  ): Promise<StoredAttachment>
  /** Removes the bytes of a put whose show did not commit (`discard`). */
  discard(stored: StoredAttachment): Promise<boolean>
  /**
   * Writes the `chat.show` entry in the turn and holds its file for the
   * thread, in one step. False when the turn ended or the thread is gone.
   */
  record(thread: string, turn: string, event: ChatShowEvent): Promise<boolean>
}

/** What the `automations` tools need of the runner (automations spec 5.12). */
export type AutomationAccess = {
  /** The automations of the hub, with the credential of this runner. */
  api: AutomationApi
  /**
   * Writes the `automation.link` entry of a call in its turn, also when that
   * turn ended while the hub answered. False when the thread is gone.
   */
  record(
    thread: string,
    turn: string,
    event: AutomationLinkEvent,
  ): Promise<boolean>
}

/** What `chat.request_secret` needs of the runner (secret prompt spec 5.3). */
export type SecretAccess = {
  /**
   * Opens a secret card in the thread, during its turn. It resolves with the
   * paths of the files, or a decline. It rejects with `AskRefused` when the
   * card may not open, and with another error when the turn ended or the
   * signal aborted: the card then closes as `cancelled`.
   */
  ask(
    thread: string,
    turn: string,
    request: SecretAsk,
    signal: AbortSignal,
  ): Promise<SecretReply>
}

/** The part of the runner core that the tools read and drive. */
export type ToolRunner = {
  /** The id of the runner. */
  readonly id: string
  /** The caller facts of a thread with a turn that runs, or null. */
  caller(thread: string): Caller | null
  /** The summary of each thread, the newest first. */
  threads(): ThreadSummary[]
  /** The state of a thread, or null. */
  state(thread: string): ThreadState | null
  /** The whole log of a thread, archived ones too, or null. */
  log(thread: string): Entry[] | null
  /** A queued message of the thread starts a turn later (ThreadHost). */
  startsLater(thread: string): boolean
  /**
   * Does one command in process. Only this path may carry `from`: the app
   * socket refuses it (tools for threads spec 5.8).
   */
  command(command: Command): Promise<Receipt>
  /** The modes and the models of the driver of a thread, or null. */
  driver(
    thread: string,
  ): { modes: DriverModes; models: readonly DriverChoice[] } | null
  /** The mode of a thread, or null for a thread that the runner lacks. */
  modeOf(thread: string): ThreadMode | null
  /**
   * Asks the owner with an approval card in the thread, during its turn.
   * It rejects when the turn ends first.
   */
  ask(
    thread: string,
    turn: string,
    request: ApprovalAsk,
  ): Promise<ApprovalReply>
  /** Calls the listener after each change of the list. Gives back the stop. */
  watch(listener: () => void): () => void
  /** The waits, the notices and the chains of the child threads. */
  children: Children
  /** The pull requests, or null for a runner with no GitHub client. */
  pulls: PullRequestAccess | null
  /** The files that a thread shows to the owner. */
  shows: ShowAccess
  /** The automations, or null for a runner that can have no hub. */
  automations: AutomationAccess | null
  /** The secret cards (secret prompt spec 5.3). */
  secrets: SecretAccess
  /**
   * Writes the `automation.note` entry of a run (automations spec 5.8).
   * False when the run ended or the thread is gone.
   */
  note(
    thread: string,
    turn: string,
    event: AutomationNoteEvent,
  ): Promise<boolean>
  /**
   * Writes the `automation.quiet` entry of a call in its turn. False when
   * the turn ended or the thread is gone.
   */
  quiet(
    thread: string,
    turn: string,
    event: AutomationQuietEvent,
  ): Promise<boolean>
  /** The folders of the Mac that the runner knows. */
  repositories: Pick<Repositories, "list" | "trusted">
}

export type ToolContext = {
  caller: Caller
  runner: ToolRunner
  /** Aborts when the agent drops the request or the calling turn ends. */
  signal: AbortSignal
  /**
   * The id of the tool call that the agent gave, or null. A cause id of an
   * act of the tool comes from it, so a retry of the call gets the first
   * receipt (rule 8).
   */
  toolUseId: string | null
}

/** What a tool gives the agent: JSON, or an error sentence. */
export type ToolResult =
  | { ok: true; value: unknown }
  | { ok: false; message: string }

export type ThreadTool<Input extends z.ZodObject = z.ZodObject> = {
  /** The name inside its server: `list` of `thread.list`. */
  name: string
  description: string
  input: Input
  /**
   * The narrowest mode refuses both kinds of change. "approval" also
   * requires the owner to approve each call in every other mode.
   */
  changes: boolean | "approval"
  /**
   * True for a tool that a child thread does not get: it is not in the
   * `tools/list` of a child (spec 5.6, the depth limit).
   */
  parentsOnly?: boolean
  /**
   * For a tool of the `run` server: whether a turn of this automation gets
   * it. Left out, each turn of an automation does.
   */
  serves?: (automation: AutomationFrom) => boolean
  handler(input: z.infer<Input>, context: ToolContext): Promise<ToolResult>
}

/** Keeps the type of the input of one tool. */
export function defineTool<Input extends z.ZodObject>(
  tool: ThreadTool<Input>,
): ThreadTool {
  return tool as unknown as ThreadTool
}

export const ok = (value: unknown): ToolResult => ({ ok: true, value })
export const fail = (message: string): ToolResult => ({ ok: false, message })
