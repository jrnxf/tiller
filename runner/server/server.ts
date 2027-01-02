import { phoneCountsOf } from "@jrnxf/tiller/chat/client/threads/phone-counts"
// The server of the runner on a Unix socket (runner issue 08, runner spec
// 5.7). The app on the same Mac reads and steers threads through it. The
// file mode of the socket is the check of the owner: the socket has mode
// 0600 in a folder of mode 0700, so only the processes of the owner reach
// it. It serves the paths of protocol 5.11 that a runner serves today.
import {
  AUTOMATIONS_VERSION_HEADER,
  automationDraftRequestSchema,
  changesViewSchema,
  COMMANDS_HEADER,
  COMMANDS_ON_CHANGE,
  commandsOnChange,
  commandErrorMessage,
  commandSchema,
  entryFrame,
  formatCursor,
  parseCursor,
  PROTOCOL_VERSION,
  readArchived,
  readPageTurns,
  readRequestVersion,
  RUNNER_ID_HEADER,
  readSearchQuery,
  readTail,
  refuseServiceCommand,
  refuseUnknownCommand,
  gitCommandApproveSchema,
  repositoryAddSchema,
  repositoryPatchSchema,
  runnerSettingsPatchSchema,
  seenBodySchema,
  type SourceInfo,
  type IconType,
} from "@jrnxf/tiller/chat/protocol"
import { disposition } from "@jrnxf/tiller/chat/server"
import {
  chmodSync,
  lstatSync,
  realpathSync,
  statSync,
  unlinkSync,
} from "node:fs"
import { join } from "node:path"

import { liveStateOf } from "../../shared/notify/live-push"
import { AttachmentRefused, type RefusedCode } from "../attachments/store"
import { HostStopped, SettingsInvalid, type Runner } from "../core/core"
import { threadHomeAnswer, threadHomeOf } from "../drivers/claude/thread-home"
import { openFileLists } from "../files/file-list"
import { GitError } from "../github/git"
import { SOCKET_FILE } from "../launchd/paths"
import { readLimits } from "../limits/read"
import {
  providers,
  providersForSettings,
  type ClaudeChecks,
} from "../providers"
import { pushPath } from "../push/paths"
import { startPush, type PushOptions } from "../push/push"
import { ICON_FRESH_MS, openRepositoryIcons } from "../repositories/icons"
import {
  CommandBlocked,
  CommandChanged,
  FolderMissing,
  FolderPrivate,
  FolderTooWide,
  SetupChanged,
} from "../repositories/list"
import { openServers } from "../system/servers"
import { openTerminals, type Terminals } from "../terminal/terminals"
import { readFileDiff } from "../thread/file-diff"
import { readFolderBranch } from "../worktrees/folder-branch"
import { accessPaths } from "./access-paths"
import { appleKeyPath } from "./apple-key-path"
import { automationPaths } from "./automation-paths"
import { doorSettingsPath, openDoor } from "./door"
import { homePath } from "./home"
import { newThreadAnswer } from "./new-thread"
import { relayPath } from "./relay-path"
import { runnerCommand } from "./runner-commands"
import { terminalPaths } from "./terminal-paths"

import type { ListFrame } from "../core/list"
import type { SandboxCheck } from "../drivers/claude/sandbox-check"
import type { StreamFrame } from "../thread/follow"
import type { FindTailscale } from "./tailscale"

export { SOCKET_FILE }

/**
 * The longest socket path that the app can reach, in bytes. macOS gives a
 * socket path at most 104 bytes (`sun_path[104]`) with its last byte for
 * the end, and Node refuses a longer one.
 */
export const MAX_SOCKET_PATH_BYTES = 103

export type ServerOptions = {
  /** Whether a Claude thread with no folder can start. None: it can. */
  sandbox?: Pick<SandboxCheck, "reason"> | null
  /** The checks of Claude Code for Settings. None: a fake runner. */
  claude?: ClaudeChecks | null
  /** The data folder of the runner. The core opened its store there first. */
  folder: string
  core: Runner
  /** The name of the runner: the computer name of the Mac. */
  name: string
  /**
   * The terminals of the threads (runner spec 5.17). By default a set on
   * the core of this server. A test gives its own.
   */
  terminals?: Terminals
  /** The send, the clock and the waits of the push, for a test. */
  push?: Partial<
    Pick<
      PushOptions,
      | "send"
      | "appleHosts"
      | "relay"
      | "now"
      | "lookMs"
      | "claimMs"
      | "retryMs"
      | "liveTimes"
    >
  >
  /** The folder of the web build, for a test of the door. */
  web?: string
  /**
   * Finds the Tailscale command. A test that can turn the phone access on
   * gives its own, so it never changes the Tailscale of the machine.
   */
  tailscale?: FindTailscale
}

export type RunnerServer = {
  /** The path of the socket. */
  readonly path: string
  /**
   * Stops the server at once: it ends each open stream and resets each
   * request that a handler still serves. It leaves the core running.
   */
  stop(): Promise<void>
}

/** The socket cannot start. The message names the path and why. */
export class SocketError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SocketError"
  }
}

/**
 * Makes the data folder private: it must belong to the user who runs the
 * runner, and a wider mode becomes 0700. The runner calls it before the
 * store opens there, and the server again before it binds the socket.
 *
 * Gives the real path of the folder. The runner reads each link on the way
 * once, at its start, and uses only that path after it. A link in the middle
 * of a chain gets no deny rule, so a thread could point it elsewhere, and a
 * runner that went on through the links would open a folder of the agent
 * (runner spec 5.9).
 */
export function guardFolder(folder: string): string {
  let real: string
  try {
    real = realpathSync(folder)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOTDIR") {
      throw new SocketError(
        `The data folder ${folder}, or a folder on the way to it, is a file, not a folder. Move the file, or make that path a folder.`,
      )
    }
    if (code === "ELOOP") {
      throw new SocketError(
        `The data folder ${folder}, or a folder on the way to it, is a link in a loop, or the start of too many links in a row. Remove the loop, or point the link straight at the folder.`,
      )
    }
    if (code !== "ENOENT") throw error
    throw new SocketError(
      `The data folder ${folder}, or a folder on the way to it, is a link to a path that does not exist. Remove the link, or make the folder that it names.`,
    )
  }
  // An error names the real path too, so the owner finds a folder behind a
  // link.
  const named = real === folder ? folder : `${folder} (real path ${real})`
  const stat = statSync(real)
  if (!stat.isDirectory()) {
    throw new SocketError(`The data folder ${named} is not a folder.`)
  }
  const uid = process.getuid?.()
  if (uid !== undefined && stat.uid !== uid) {
    throw new SocketError(
      `The data folder ${named} belongs to another user. Give it to this user before you start the runner.`,
    )
  }
  if ((stat.mode & 0o777) !== 0o700) chmodSync(real, 0o700)
  return real
}

/**
 * Removes a socket that a runner left behind. The store lock proves that no
 * runner serves it. Any other kind of file stops the start, and stays.
 */
function clearPath(path: string) {
  let stat
  try {
    stat = lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    throw error
  }
  if (!stat.isSocket()) {
    throw new SocketError(
      `${path} is not a socket. Move it away before you start the runner.`,
    )
  }
  unlinkSync(path)
}

/** One SSE message. */
function sse(name: string, data: unknown, id?: string): string {
  const line = id === undefined ? "" : `id: ${id}\n`
  return `event: ${name}\n${line}data: ${JSON.stringify(data)}\n\n`
}

/**
 * The SSE messages of one stream of a thread. For a reader that asks for it
 * (`COMMANDS_HEADER`), a `session` frame holds the slash command list only
 * when it changes (`commandsOnChange`). A reset starts again, as the reader
 * drops its state. The first frame always holds the list: a reader that
 * resumes from a cursor gets no reset, and keeps no list of an older runner.
 * Each other reader gets the list in each frame.
 */
function threadMessages(
  onChange: boolean,
): (frame: StreamFrame) => string | null {
  if (!onChange) return threadMessage
  const commands = commandsOnChange()
  return (frame) => {
    if (frame.type === "reset") commands.forget()
    return threadMessage(
      frame.type === "state"
        ? { ...frame, state: commands.next(frame.state) }
        : frame,
    )
  }
}

/** The SSE message of a frame of the stream of a thread, or null at its end. */
function threadMessage(frame: StreamFrame): string | null {
  switch (frame.type) {
    case "entry": {
      const { entry } = frame
      // `id:` is its cursor.
      return sse(
        entry.event.type,
        entryFrame(entry),
        formatCursor(frame.cursor),
      )
    }
    case "state":
      return sse("session", { ...frame.state, type: "session" })
    case "delta":
      return sse(frame.delta.type, frame.delta)
    case "snapshot":
      return sse("snapshot", { type: "snapshot", open: frame.open })
    case "live":
      return sse("live", { type: "live" })
    case "reset":
      return sse("reset", { type: "reset" })
    // No `id:`: a gap is no entry, so a reader keeps no cursor of it.
    case "gap":
      return sse("gap", {
        type: "gap",
        before: formatCursor(frame.before),
        turns: frame.turns,
      })
    case "gone":
      return null
  }
}

function listMessage(frame: ListFrame): string {
  switch (frame.type) {
    case "thread":
      return sse(
        "thread",
        { type: "thread", summary: frame.summary },
        frame.cursor,
      )
    case "gone":
      return sse(
        "thread.gone",
        { type: "thread.gone", thread: frame.thread },
        frame.cursor,
      )
    case "live":
      return sse("live", { type: "live", automations: frame.automations })
    case "reset":
      return sse("reset", { type: "reset" })
    case "info":
      return sse("info", { type: "info" })
    case "automations":
      return sse("automations", {
        type: "automations",
        automations: frame.automations,
      })
  }
}

/**
 * An SSE answer from frames. `first` goes before the frames. A reader that
 * leaves closes the source, through the signal of the request and the
 * cancel of the body.
 */
function stream<F>(
  request: Request,
  source: { frames: AsyncIterable<F>; close(): void },
  message: (frame: F) => string | null,
  first = "",
): Response {
  const encoder = new TextEncoder()
  const frames = source.frames[Symbol.asyncIterator]()
  // The abort, the cancel and the end of the frames each close it, once.
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    source.close()
  }
  request.signal.addEventListener("abort", close, { once: true })
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (first !== "") controller.enqueue(encoder.encode(first))
    },
    async pull(controller) {
      const next = await frames.next()
      const text = next.done === true ? null : message(next.value)
      if (text === null) {
        close()
        controller.close()
        return
      }
      controller.enqueue(encoder.encode(text))
    },
    cancel: close,
  })
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      // A proxy in front of the door must not hold the frames back.
      "x-accel-buffering": "no",
    },
  })
}

function problem(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status })
}

/** The cursor of a stream: `after=`, else the `Last-Event-ID` header. */
function cursorOf(request: Request, url: URL): string | null {
  return url.searchParams.get("after") ?? request.headers.get("last-event-id")
}

/**
 * How long the first `GET /v1/info` waits for the first GitHub sign-in
 * check. `gh auth status` took 0.4s to 0.5s on a Mac (2026-12-21). A later
 * change of the sign-in reaches the app as an `info` frame of the list.
 */
const INFO_WAIT_MS = 3_000

const THREAD_PATH =
  /^\/v1\/threads\/([^/]+)\/(events|commands|history|files|diff|home|servers)$/
const REPOSITORY_PATH = /^\/v1\/repositories\/([^/]+)$/
const COMMAND_PATH = /^\/v1\/repository-commands\/([^/]+)$/

/** The answer to a folder that the list refuses, or null for another error. */
function folderProblem(error: unknown): Response | null {
  if (error instanceof FolderMissing) {
    return problem(400, "folder_missing", error.message)
  }
  if (error instanceof FolderPrivate) {
    return problem(400, "folder_private", error.message)
  }
  if (error instanceof FolderTooWide) {
    return problem(400, "folder_too_wide", error.message)
  }
  return null
}

function repositoryMissing(): Response {
  return problem(404, "repository_unknown", "The list holds no such folder.")
}

function changeMissing(): Response {
  return problem(404, "file_unknown", "This file has no change in this view.")
}

/** The JSON of a body, or undefined when it is not JSON. */
async function jsonOf(request: Request): Promise<unknown> {
  try {
    return (await request.json()) as unknown
  } catch {
    return undefined
  }
}

/** The seen path of a thread (protocol 5.16). */
const SEEN_PATH = /^\/v1\/threads\/([^/]+)\/seen$/

// Runner issue 09: the two attachment paths (runner spec 5.9). On the socket
// they need no token: the file mode of the socket is the check of the owner.
const ATTACHMENT_PATH = /^\/v1\/attachments\/([^/]+)$/

// The bytes come from the owner, or from an agent. These headers keep an
// HTML or an SVG file from running a script where the app shows it. The
// bytes of an id never change (rule 8).
const ATTACHMENT_READ_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cache-Control": "private, max-age=31536000, immutable",
} as const

// The icon is an SVG of a repository that no one checked. It never runs as a
// page: a browser that opens the path saves a file, and the policy stops each
// script and request of it. Inline styles stay, as an SVG can set its colors
// in one.
const ICON_NAMES: Record<IconType, string> = {
  "image/svg+xml": "icon.svg",
  "image/png": "icon.png",
  "image/x-icon": "icon.ico",
}
const ICON_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "Cache-Control": `private, max-age=${ICON_FRESH_MS / 1000}`,
} as const

const REFUSED_STATUS: Record<RefusedCode, number> = {
  name_invalid: 400,
  body_invalid: 400,
  file_too_large: 413,
  image_too_large: 413,
}

/** `POST /v1/attachments?name=`: the raw bytes, streamed to the store. */
async function uploadAttachment(
  core: Runner,
  request: Request,
  url: URL,
): Promise<Response> {
  const header = request.headers.get("content-length")
  if (header === null) {
    return problem(411, "length_required", "The upload needs a Content-Length.")
  }
  const length = /^\d+$/.test(header) ? Number(header) : Number.NaN
  if (!Number.isSafeInteger(length)) {
    return problem(400, "body_invalid", "The Content-Length is not a number.")
  }
  // `put` checks the name, an empty body and the 50 MiB of a file from the
  // length, before it reads a byte of the body.
  const name = url.searchParams.get("name") ?? ""
  try {
    const attachment = await core.attachments.put(
      request.body ?? new Uint8Array(0),
      name,
      { length },
    )
    return Response.json({ attachment }, { status: 201 })
  } catch (error) {
    if (error instanceof AttachmentRefused) {
      return problem(REFUSED_STATUS[error.code], error.code, error.message)
    }
    // A full disk or a folder the runner cannot write, as a command answers.
    return problem(
      500,
      "runner_failed",
      error instanceof Error ? error.message : String(error),
    )
  }
}

/** `GET /v1/attachments/:id`: the bytes, as an image or as a download. */
async function readAttachment(core: Runner, id: string): Promise<Response> {
  const opened = await core.attachments.open(id)
  if (opened === null) {
    return problem(404, "attachment_unknown", "This runner holds no such file.")
  }
  const { row, file } = opened
  const image = row.kind === "image" && row.mediaType !== null
  return new Response(file, {
    headers: {
      ...ATTACHMENT_READ_HEADERS,
      "Content-Type": image
        ? (row.mediaType ?? "")
        : "application/octet-stream",
      "Content-Disposition": disposition(
        image ? "inline" : "attachment",
        row.name,
      ),
    },
  })
}

/** The answer of an attachment path, or null for another path. */
function attachmentPath(
  core: Runner,
  request: Request,
  url: URL,
): Promise<Response> | null {
  if (url.pathname === "/v1/attachments" && request.method === "POST") {
    return uploadAttachment(core, request, url)
  }
  const match = ATTACHMENT_PATH.exec(url.pathname)
  if (match !== null && request.method === "GET") {
    return readAttachment(core, match[1] ?? "")
  }
  return null
}

export function startServer(options: ServerOptions): RunnerServer {
  const { folder, core } = options
  const path = join(folder, SOCKET_FILE)
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH_BYTES) {
    throw new SocketError(
      `The socket path ${path} is ${Buffer.byteLength(path)} bytes. The app reaches a path of at most ${MAX_SOCKET_PATH_BYTES} bytes, so pick a shorter data folder.`,
    )
  }
  guardFolder(folder)
  clearPath(path)
  // It starts no shell and follows no list until the first create.
  const terminals = options.terminals ?? openTerminals({ core })

  const info: SourceInfo = {
    kind: "runner",
    id: core.id,
    name: options.name,
    versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
    checksRunnerId: true,
  }

  async function command(request: Request, thread: string) {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return problem(400, "body_invalid", "The body is not JSON.")
    }
    const head =
      typeof body === "object" && body !== null && "thread" in body
        ? body.thread
        : undefined
    if (head !== thread) {
      return problem(
        400,
        "thread_mismatch",
        "The thread of the body is not the thread of the path.",
      )
    }
    // Only the tool server and the runner itself mark a message as from an
    // agent or a watch, in process (tools for threads spec 5.8). An app
    // that sends `from` would put words in the mouth of another thread.
    if (
      typeof body === "object" &&
      body !== null &&
      Object.hasOwn(body, "from")
    ) {
      return problem(
        403,
        "from_refused",
        "A command from an app cannot name its sender.",
      )
    }
    const unknown = refuseUnknownCommand(body)
    if (unknown !== null) return Response.json(unknown)
    const parsed = commandSchema.safeParse(body)
    if (!parsed.success) {
      return problem(
        400,
        "command_invalid",
        commandErrorMessage(body, parsed.error),
      )
    }
    const ofService = refuseServiceCommand(parsed.data)
    if (ofService !== null) {
      return problem(403, ofService.code, ofService.message)
    }
    // The runner writes `place.worktree` itself, for a worktree that it
    // made. The agent takes its hooks, its permissions and its MCP servers
    // from the `main` of it, and the trust check reads `place.folder` only.
    // A child thread of the tool server carries it, in process.
    if (
      parsed.data.type === "thread.create" &&
      parsed.data.place.worktree !== undefined
    ) {
      return problem(
        403,
        "place_refused",
        "A command from an app cannot name the main checkout of its place. Ask for a worktree with `worktree`.",
      )
    }
    try {
      return Response.json(await core.command(parsed.data))
    } catch (error) {
      if (error instanceof HostStopped) {
        return problem(503, "host_stopped", error.message)
      }
      return problem(
        500,
        "runner_failed",
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  /** A history page of a thread (thread protocol 5.14). */
  function history(url: URL, thread: string): Response {
    const turns = readPageTurns(url.searchParams.get("turns"))
    if (!turns.ok) return problem(400, "query_invalid", turns.message)
    const text = url.searchParams.get("before")
    if (text === null) {
      return problem(400, "query_invalid", "A page needs a before cursor.")
    }
    const before = parseCursor(text)
    const page =
      before === null
        ? "cursor_invalid"
        : core.history(thread, before, turns.value)
    if (page === null) {
      return problem(404, "thread_unknown", "This runner holds no such thread.")
    }
    if (page === "cursor_invalid") {
      return problem(
        400,
        "cursor_invalid",
        "The cursor is not one of the log of this thread.",
      )
    }
    return Response.json(page)
  }

  const fileLists = openFileLists({ data: folder, core })
  const servers = openServers()
  const icons = openRepositoryIcons({
    threads: () => core.threads(),
    repositories: () => core.repositories.list(),
  })

  /** `GET /v1/repository-icon?repository=owner/name`: the bytes of the icon. */
  async function repositoryIcon(url: URL): Promise<Response> {
    const repository = url.searchParams.get("repository")
    if (repository === null || repository === "") {
      return problem(400, "query_invalid", "repository must not be empty.")
    }
    const icon = await icons.find(repository)
    if (icon === null) {
      return problem(404, "icon_missing", "This runner has no such icon.")
    }
    return new Response(Buffer.from(icon.bytes), {
      headers: {
        ...ICON_HEADERS,
        "Content-Type": icon.type,
        "Content-Disposition": disposition("attachment", ICON_NAMES[icon.type]),
      },
    })
  }

  /** The file list of a thread for the @ list (thread protocol 5.25). */
  async function files(url: URL, thread: string): Promise<Response> {
    const found = await fileLists.find(thread, url.searchParams.get("q"))
    if (found.kind === "unknown") {
      return problem(404, "thread_unknown", "This runner holds no such thread.")
    }
    if (found.kind === "invalid") {
      return problem(400, "query_invalid", found.message)
    }
    return Response.json(found.answer)
  }

  /**
   * What the composer of the new thread page needs of a folder before a
   * thread runs in it (thread protocol 5.27): the files of the @ list, the
   * slash commands and the branch. The door serves the branch only. A folder
   * that the owner does not trust gives none, as no thread can run there.
   */
  async function folderPaths(
    request: Request,
    url: URL,
  ): Promise<Response | null> {
    const files = url.pathname === "/v1/folder-files"
    const branch = url.pathname === "/v1/folder-branch"
    if (!files && !branch && url.pathname !== "/v1/folder-commands") return null
    if (request.method !== "GET") return null
    const asked = url.searchParams.get("folder")
    if (asked === "" || ((files || branch) && asked === null)) {
      return problem(400, "query_invalid", "folder must not be empty.")
    }
    const trust = asked === null ? null : core.repositories.trusted(asked)
    const folder = trust?.kind === "trusted" ? trust.folder : null
    if (branch) {
      if (folder === null) return Response.json({ branch: null })
      try {
        return Response.json({
          branch: await readFolderBranch(folder, core.threads()),
        })
      } catch (error) {
        if (!(error instanceof GitError)) throw error
        return problem(503, "branch_failed", error.message)
      }
    }
    if (files) {
      const found = await fileLists.findIn(folder, url.searchParams.get("q"))
      if (found.kind !== "list") {
        return problem(
          400,
          "query_invalid",
          found.kind === "invalid" ? found.message : "q is not valid.",
        )
      }
      return Response.json(found.answer)
    }
    const provider = url.searchParams.get("provider")
    if (provider === null || provider === "") {
      return problem(400, "query_invalid", "provider must not be empty.")
    }
    const commands =
      asked !== null && folder === null
        ? []
        : core.slashCommands(provider, folder ?? undefined)
    return Response.json({ commands })
  }

  /** The diff of one changed file of a thread (thread protocol 5.32). */
  async function fileDiff(
    request: Request,
    url: URL,
    thread: string,
  ): Promise<Response> {
    const summary = core.thread(thread)
    if (summary === null) {
      return problem(404, "thread_unknown", "This runner holds no such thread.")
    }
    const view = changesViewSchema.safeParse(url.searchParams.get("view"))
    if (!view.success) {
      return problem(400, "query_invalid", "view is uncommitted or branch.")
    }
    const path = url.searchParams.get("path")
    if (path === null || path === "") {
      return problem(400, "query_invalid", "path must not be empty.")
    }
    const place = summary.place.folder
    if (place === undefined || place === "") return changeMissing()
    const live = core.state(thread)?.changes
    const found = await readFileDiff(
      place,
      view.data,
      path,
      typeof live === "object" ? live : null,
      { signal: request.signal },
    )
    if (found.kind === "gone") return changeMissing()
    if (found.kind === "failed") {
      return problem(503, "diff_failed", found.reason)
    }
    return Response.json(found.diff)
  }

  /** The own folder of a thread (no-folder threads spec 4.3). */
  async function home(thread: string): Promise<Response> {
    const summary = core.thread(thread)
    if (summary === null) {
      return problem(404, "thread_unknown", "This runner holds no such thread.")
    }
    return Response.json(await threadHomeAnswer(folder, summary))
  }

  /** The web servers that run in the folder of a thread (protocol 5.33). */
  async function threadServers(thread: string): Promise<Response> {
    const summary = core.thread(thread)
    if (summary === null) {
      return problem(404, "thread_unknown", "This runner holds no such thread.")
    }
    const folders = core.threads().flatMap(({ place }) => place.folder ?? [])
    return Response.json({
      servers: await servers.in(
        summary.place.folder ?? threadHomeOf(folder, thread),
        folders,
      ),
    })
  }

  function events(request: Request, url: URL, thread: string) {
    const text = cursorOf(request, url)
    const cursor = text === null ? null : parseCursor(text)
    if (text !== null && cursor === null) {
      return problem(
        400,
        "cursor_invalid",
        "The cursor is not one of this runner.",
      )
    }
    const tail = readTail(url.searchParams.get("tail"))
    if (!tail.ok) return problem(400, "query_invalid", tail.message)
    const source = core.follow(thread, cursor, tail.value)
    if (source === null) {
      return problem(404, "thread_unknown", "This runner holds no such thread.")
    }
    const clock = sse("clock", { type: "clock", now: Date.now() })
    return stream(
      request,
      source,
      threadMessages(
        request.headers.get(COMMANDS_HEADER) === COMMANDS_ON_CHANGE,
      ),
      clock,
    )
  }

  // The repository list and the trust marks (runner spec 5.11), on the
  // socket only. The door adds a folder by a way of its own, while the owner
  // lets it (`door-folder.ts`). No command sets a mark (rule 9).
  async function repositoryPaths(
    request: Request,
    url: URL,
  ): Promise<Response | null> {
    const method = request.method
    if (url.pathname === "/v1/repositories") {
      if (method === "GET") {
        return Response.json({ repositories: core.repositories.list() })
      }
      if (method !== "POST") return null
      const body = await jsonOf(request)
      const parsed = repositoryAddSchema.safeParse(body)
      if (!parsed.success) {
        return problem(
          400,
          "body_invalid",
          "The body needs `folder` and `trust`.",
        )
      }
      try {
        return Response.json(
          await core.repositories.add(parsed.data.folder, parsed.data.trust),
        )
      } catch (error) {
        const refusal = folderProblem(error)
        if (refusal === null) throw error
        return refusal
      }
    }
    const match = REPOSITORY_PATH.exec(url.pathname)
    if (match === null) return null
    let id: string
    try {
      id = decodeURIComponent(match[1] ?? "")
    } catch {
      return problem(404, "path_unknown", "No such path.")
    }
    if (method === "PATCH") {
      const parsed = repositoryPatchSchema.safeParse(await jsonOf(request))
      if (!parsed.success) {
        return problem(
          400,
          "body_invalid",
          "The body needs `trust`, `setup` or both.",
        )
      }
      const { trust, setup } = parsed.data
      try {
        // The mark first: a refused mark sets no hash. A hash that changed
        // after a mark answers 409 with the mark set, and the owner reads
        // the new steps.
        let row =
          trust === undefined ? null : core.repositories.trust(id, trust)
        if (trust !== undefined && row === null) return repositoryMissing()
        if (setup !== undefined) {
          row = core.repositories.approveSetup(id, setup)
        }
        return row === null ? repositoryMissing() : Response.json(row)
      } catch (error) {
        if (error instanceof SetupChanged) {
          return problem(409, "setup_changed", error.message)
        }
        const refusal = folderProblem(error)
        if (refusal === null) throw error
        return refusal
      }
    }
    if (method === "DELETE") {
      return core.repositories.remove(id)
        ? new Response(null, { status: 204 })
        : repositoryMissing()
    }
    return null
  }

  // The approvals of the git shell settings (runner spec 5.11), on the
  // socket only, as the marks are: no command approves one (rule 9). The
  // answer holds the command texts, so only the app reads them.
  async function commandPaths(
    request: Request,
    url: URL,
  ): Promise<Response | null> {
    const method = request.method
    if (url.pathname === "/v1/repository-commands") {
      if (method === "GET") {
        const folder = url.searchParams.get("folder")
        if (folder === null) {
          const approvals = core.repositories
            .approvals()
            .map(({ id, file, key, value, approvedAt }) => ({
              id,
              file,
              key,
              value,
              approvedAt,
            }))
          return Response.json({ approvals })
        }
        if (folder === "") {
          return problem(400, "query_invalid", "folder must not be empty.")
        }
        return Response.json(core.repositories.commands(folder))
      }
      if (method !== "POST") return null
      const parsed = gitCommandApproveSchema.safeParse(await jsonOf(request))
      if (!parsed.success) {
        return problem(
          400,
          "body_invalid",
          "The body needs `folder` and `commands`, each with `key`, `file` and `value`.",
        )
      }
      try {
        return Response.json(
          core.repositories.approveCommands(
            parsed.data.folder,
            parsed.data.commands,
          ),
        )
      } catch (error) {
        if (error instanceof CommandChanged) {
          return problem(409, "command_changed", error.message)
        }
        if (error instanceof CommandBlocked) {
          return problem(400, "command_blocked", error.message)
        }
        throw error
      }
    }
    const match = COMMAND_PATH.exec(url.pathname)
    if (match === null || method !== "DELETE") return null
    let id: string
    try {
      id = decodeURIComponent(match[1] ?? "")
    } catch {
      return problem(404, "path_unknown", "No such path.")
    }
    return core.repositories.removeApproval(id)
      ? new Response(null, { status: 204 })
      : problem(404, "approval_missing", "No approval has this id.")
  }

  /** `PUT /v1/threads/:thread/seen`: raises the seen mark (protocol 5.16). */
  async function seen(request: Request, thread: string) {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return problem(400, "body_invalid", "The body is not JSON.")
    }
    const parsed = seenBodySchema.safeParse(body)
    if (!parsed.success) {
      return problem(
        400,
        "body_invalid",
        "The body must be { seq }, a whole number from 0.",
      )
    }
    const { quiet } = parsed.data
    if (quiet !== undefined) push.quiet(thread, parsed.data.seq, quiet)
    const seq =
      quiet === undefined
        ? core.markSeen(thread, parsed.data.seq)
        : (core.thread(thread)?.seenSeq ?? null)
    if (seq === null) {
      return problem(404, "thread_unknown", "This runner holds no such thread.")
    }
    return Response.json({ seq })
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const method = request.method
    const wanted = request.headers.get(RUNNER_ID_HEADER)
    if (wanted !== null && wanted !== core.id) {
      return problem(
        410,
        "machine_replaced",
        "Another runner answers at this address now.",
      )
    }
    // The app reads the versions here, so this path takes any version.
    if (url.pathname === "/v1/info" && method === "GET") {
      // The GitHub sign-in of the watch (tools for threads spec 5.9). The
      // first answer waits a short time for the first check, so the app
      // that starts with the runner reads it.
      if (core.github() === undefined) {
        await Promise.race([core.githubChecked(), Bun.sleep(INFO_WAIT_MS)])
      }
      const github = core.github()
      return Response.json(github === undefined ? info : { ...info, github })
    }
    if (!url.pathname.startsWith("/v1/")) {
      return problem(404, "path_unknown", "No such path.")
    }
    const version = readRequestVersion(request.headers)
    if (!version.ok) {
      return problem(400, `version_${version.update}`, version.message)
    }
    if (url.pathname === "/v1/providers" && method === "GET") {
      if (url.searchParams.get("status") === "1") {
        return Response.json({
          providers: providersForSettings(
            core.acpAgents,
            options.sandbox?.reason() ?? null,
            options.claude ?? null,
          ),
        })
      }
      return Response.json({
        providers: await providers(
          core.acpAgents,
          options.sandbox?.reason() ?? null,
        ),
      })
    }
    // The facts for a phone: no command of an ACP agent and no step of a
    // setup script.
    if (url.pathname === "/v1/new-thread" && method === "GET") {
      return Response.json(
        newThreadAnswer(
          await providers(core.acpAgents, options.sandbox?.reason() ?? null),
          core.repositories.list(),
          core.settings().pairedDevicesAddFolders,
        ),
      )
    }
    if (url.pathname === "/v1/commands" && method === "POST") {
      return runnerCommand(core.acpAgents, request)
    }
    // A sentence into a draft of an automation (automations spec 5.13).
    if (url.pathname === "/v1/automations/draft" && method === "POST") {
      const body = automationDraftRequestSchema.safeParse(
        await request.json().catch(() => null),
      )
      if (!body.success) {
        return problem(400, "draft_invalid", "The body is not a sentence.")
      }
      // The app that goes away ends the read.
      return Response.json(await core.drafts.read(body.data, request.signal))
    }
    // The version comes before the read, so the answer is never older than it.
    const automationsVersion = core.automationsVersion()
    const automation = await automationPaths(core.clock.api, request, url)
    if (automation !== null) {
      automation.headers.set(AUTOMATIONS_VERSION_HEADER, automationsVersion)
      return automation
    }
    if (url.pathname === "/v1/limits" && method === "GET") {
      return Response.json({ limits: await readLimits() })
    }
    // The load, the memory and the disk (thread protocol spec 5.31).
    if (url.pathname === "/v1/machine" && method === "GET") {
      return Response.json(await core.machine())
    }
    // The counts for the widget of the phone app (phone app spec 5.6). The
    // threads are read first: before that, each count is 0.
    if (url.pathname === "/v1/counts" && method === "GET") {
      await core.ready
      const at = Date.now()
      return Response.json(
        liveStateOf(phoneCountsOf(core.threads(), at), Math.floor(at / 1000)),
      )
    }
    // The settings of the runner (tools for threads spec 5.11).
    if (url.pathname === "/v1/settings" && method === "GET") {
      return Response.json(core.settings())
    }
    if (url.pathname === "/v1/settings" && method === "PATCH") {
      const patch = runnerSettingsPatchSchema.safeParse(
        await request.json().catch(() => null),
      )
      if (!patch.success) {
        return problem(
          400,
          "settings_invalid",
          "The body is not a settings patch.",
        )
      }
      // The store reads only the fields it knows, so a field of a newer app
      // changes nothing here (rule 7).
      try {
        return Response.json(core.changeSettings(patch.data))
      } catch (error) {
        if (!(error instanceof SettingsInvalid)) throw error
        return problem(400, "settings_invalid", error.message)
      }
    }
    if (
      (url.pathname === "/v1/threads" ||
        url.pathname === "/v1/threads/events") &&
      method === "GET"
    ) {
      // The archived filter of the list (thread protocol 5.21).
      const archived = readArchived(url.searchParams.get("archived"))
      if (archived === null) {
        return problem(
          400,
          "query_invalid",
          "archived must be exclude or only.",
        )
      }
      if (url.pathname === "/v1/threads") {
        return Response.json({ threads: core.threads(archived), next: null })
      }
      const source = core.followThreads(cursorOf(request, url), archived)
      return stream(request, source, listMessage)
    }
    if (url.pathname === "/v1/search" && method === "GET") {
      // The search of log text (thread protocol 5.22).
      const q = readSearchQuery(url.searchParams)
      if (q === null) {
        return problem(
          400,
          "query_invalid",
          "q must have 1 to 200 characters and no control character.",
        )
      }
      return Response.json(core.searchAll(q))
    }
    if (url.pathname === "/v1/repository-icon" && method === "GET") {
      return repositoryIcon(url)
    }
    const repositories = await repositoryPaths(request, url)
    if (repositories !== null) return repositories
    const commands = await commandPaths(request, url)
    if (commands !== null) return commands
    const folderAnswer = await folderPaths(request, url)
    if (folderAnswer !== null) return folderAnswer
    const attachment = attachmentPath(core, request, url)
    if (attachment !== null) return attachment
    // The paired devices (no server spec 5.2), on the socket only.
    const access = await accessPaths(
      core.access,
      door.state().origin,
      push.lastReports,
      request,
      url,
    )
    if (access !== null) return access
    // The reminders for the open Mac app, on the socket only.
    const alerts = await push.windows(request, url)
    if (alerts !== null) return alerts
    // The settings of the door (no server spec 5.1), on the socket only.
    const doorAnswer = await doorSettingsPath(door, request, url)
    if (doorAnswer !== null) return doorAnswer
    // The home and the push key (no server spec 5.7), on the socket only.
    const homeAnswer = await homePath(door, push, request, url)
    if (homeAnswer !== null) return homeAnswer
    // The push key of Apple (phone app spec 5.5), on the socket only.
    const appleAnswer = await appleKeyPath(push, request, url)
    if (appleAnswer !== null) return appleAnswer
    // The switch of the relay (docs/relay.md), on the socket only.
    const relayAnswer = await relayPath(push, request, url)
    if (relayAnswer !== null) return relayAnswer
    // The terminals of a thread (runner spec 5.17), on the socket only.
    const terminal = await terminalPaths(terminals, request, url)
    if (terminal !== null) return terminal
    const match = THREAD_PATH.exec(url.pathname)
    if (match !== null) {
      let thread: string
      try {
        thread = decodeURIComponent(match[1] ?? "")
      } catch {
        // A bad escape such as `%E0`.
        return problem(404, "path_unknown", "No such path.")
      }
      if (match[2] === "events" && method === "GET") {
        return events(request, url, thread)
      }
      if (match[2] === "commands" && method === "POST") {
        return command(request, thread)
      }
      if (match[2] === "history" && method === "GET") {
        return history(url, thread)
      }
      if (match[2] === "files" && method === "GET") {
        return files(url, thread)
      }
      if (match[2] === "diff" && method === "GET") {
        return fileDiff(request, url, thread)
      }
      if (match[2] === "home" && method === "GET") {
        return home(thread)
      }
      if (match[2] === "servers" && method === "GET") {
        return threadServers(thread)
      }
    }
    // Thread protocol issue 09: the seen mark.
    const seenMatch = SEEN_PATH.exec(url.pathname)
    if (seenMatch !== null && method === "PUT") {
      let thread: string
      try {
        thread = decodeURIComponent(seenMatch[1] ?? "")
      } catch {
        return problem(404, "path_unknown", "No such path.")
      }
      return seen(request, thread)
    }
    return problem(404, "path_unknown", "No such path.")
  }

  // `idleTimeout: 0`: the idle timer would close a quiet stream after about
  // 10s, and a per-request timeout does nothing on a Unix socket (issue 08,
  // facts). Only the processes of the owner reach the socket. The types of
  // Bun 1.4 give `idleTimeout` only to a server on a port, but a Unix
  // server takes it too (the quiet stream test proves it).
  const idle = { idleTimeout: 0 } as object
  const server = Bun.serve({ unix: path, fetch: handle, ...idle })
  // Bun binds the socket with mode 0755. The folder of mode 0700 guards the
  // window until this call, which runs before the first request.
  try {
    chmodSync(path, 0o600)
  } catch (error) {
    void server.stop(true)
    throw error
  }
  // The second listener, for the paired devices. It is off until the owner
  // turns it on, and it passes only the paths of its own list to `handle`.
  const door = openDoor({
    folder,
    access: core.access,
    handle,
    push: (asked) => pushPath(push, asked),
    // Off, the Live Activities end. On, one starts for the work that runs.
    onSwitch: () => push.live.check(),
    folders: {
      on: () => core.settings().pairedDevicesAddFolders,
      add: core.repositories.addForDevice,
    },
    web: options.web,
    ...(options.tailscale === undefined
      ? {}
      : { tailscale: options.tailscale }),
  })
  // Before the core has its threads and the clock its first news, so none of
  // them is missed.
  const push = startPush({
    folder,
    name: options.name,
    core,
    isOn: () => door.state().on,
    origin: () => door.state().origin,
    ...options.push,
  })

  return {
    path,
    // Each shell ends first, so no shell outlives the runner (spec 5.17).
    stop: async () => {
      await door.stop()
      await push.stop()
      await terminals.stopAll()
      await server.stop(true)
    },
  }
}
