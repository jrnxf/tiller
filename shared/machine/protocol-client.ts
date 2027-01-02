// The client of a thread source that speaks the thread protocol (protocol
// 5.4, 5.5, 5.8 and 5.11): a runner, or the fake source of a dev
// build. It sends the `Protocol-Version` header on each request, and the
// cursor of a stream in the `Last-Event-ID` header, as the runner reads it.
import {
  addRepository,
  approveGitCommands,
  approveSetup,
  parseSseFrame,
  readGitCommandApprovals,
  readGitCommands,
  readLimits,
  readProviders,
  readRepositories,
  removeRepository,
} from "@jrnxf/tiller/chat/client"
import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  ICON_MAX_BYTES,
  iconTypeOf,
  receiptSchema,
  folderBranchAnswerSchema,
  type FolderBranch,
  folderCommandsAnswerSchema,
  fileAnswerSchema,
  fileDiffSchema,
  SessionGoneError,
  automationDraftAnswerSchema,
  sourceInfoSchema,
  threadSummarySchema,
  uploadAnswerSchema,
  type AttachmentRef,
  type AutomationDraftAnswer,
  type AutomationDraftRequest,
  type Command,
  type Receipt,
  historyPageSchema,
  VIEW_TAIL,
  COMMANDS_HEADER,
  COMMANDS_ON_CHANGE,
  type Cursor,
  type ChangesView,
  type FileAnswer,
  type FileDiff,
  type GitCommand,
  type GitCommandApproval,
  type GitCommandList,
  type HistoryPage,
  machineNumbersSchema,
  type MachineNumbers,
  type PlanLimits,
  type ProviderInfo,
  type Repository,
  type SessionFrame,
  type ArchivedFilter,
  type SessionSource,
  type SlashCommand,
  type SourceInfo,
  type ThreadSummary,
  terminalCreatedSchema,
  terminalFrameSchema,
  terminalListSchema,
  newThreadAnswerSchema,
  type NewThreadFacts,
  threadHomeAnswerSchema,
  type ThreadHome,
  type ThreadServer,
  threadServersAnswerSchema,
  type TerminalFrame,
  type TerminalRow,
  type TerminalSize,
} from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

/** Answers one request: `fetch` of the network, or a source in the page. */
export type ProtocolFetch = (request: Request) => Promise<Response>

/**
 * What a command gets back: the receipt of the runner, or `waiting` for a
 * message that waits on this device (`./outbox.ts`).
 */
export type CommandAnswer = Receipt | { command: string; state: "waiting" }

export type ProtocolClient = {
  info(): Promise<SourceInfo>
  providers(): Promise<ProviderInfo[]>
  /**
   * The plan limits of each provider of the source (`GET /v1/limits`). Empty
   * when the source has no such path.
   */
  limits(): Promise<PlanLimits[]>
  /**
   * How busy the machine of the source is now (`GET /v1/machine`, thread
   * protocol 5.31). Null: the runner is too old to say.
   */
  machine(signal?: AbortSignal): Promise<MachineNumbers | null>
  /**
   * The repository list of the runner, with its trust marks
   * (`GET /v1/repositories`). Null for a source with no list: an older
   * runner.
   */
  repositories(): Promise<Repository[] | null>
  /**
   * Adds a folder to the list of the runner, and sets its mark with
   * `trust` (`POST /v1/repositories`). Only the socket of the Mac takes it.
   * A non-2xx answer throws a `RepositoryRefusal`.
   */
  addRepository(folder: string, trust: boolean): Promise<Repository>
  /**
   * Takes a row off the list of the runner, with its mark (`DELETE
   * /v1/repositories/:id`). Only the socket of a machine takes it.
   */
  removeRepository(id: string): Promise<void>
  /**
   * Approves the setup script of a row by its hash (`PATCH
   * /v1/repositories/:id`, runner issue 30). Only the socket of the Mac
   * takes it. A non-2xx answer throws a `RepositoryRefusal`.
   */
  approveSetup(id: string, hash: string): Promise<Repository>
  /**
   * The shell settings of the repository of a folder (`GET
   * /v1/repository-commands`, runner spec 5.11). Null for a source with no
   * such path: an older runner. Only the socket of the Mac
   * answers, so the screen offers "Review" only when this is not null.
   */
  gitCommands(folder: string): Promise<GitCommandList | null>
  /**
   * Approves the texts that the screen showed (`POST
   * /v1/repository-commands`). A non-2xx answer throws a
   * `RepositoryRefusal`: 409 `command_changed`, 400 `command_blocked`.
   */
  approveGitCommands(
    folder: string,
    commands: readonly Pick<GitCommand, "key" | "file" | "value" | "files">[],
  ): Promise<GitCommandList>
  /**
   * Each approval of the runner (`GET /v1/repository-commands`), for the
   * time of a text approved before. Null for a source with no such path.
   */
  gitCommandApprovals(): Promise<GitCommandApproval[] | null>
  /**
   * The summaries of the threads of the source: those out of the archive,
   * or only the archived ones with `only` (protocol 5.21).
   */
  threads(archived?: ArchivedFilter): Promise<ThreadSummary[]>
  /**
   * What a new thread on the machine can take (`GET /v1/new-thread`, thread
   * protocol 5.28). Null: the runner is too old to say.
   */
  newThreadFacts(signal?: AbortSignal): Promise<NewThreadFacts | null>
  /**
   * Sends a command, and gives back its receipt. `waiting`: a message for a
   * machine that is away waits on this device (`./outbox.ts`).
   */
  command(command: Command): Promise<CommandAnswer>
  /**
   * The source of one thread for the chat stream. It opens with the tail of
   * the view (`tail=1`, thread protocol 5.13). A source that does not know
   * `tail` sends the whole log.
   */
  thread(id: string): SessionSource
  /**
   * A history page of a thread (`GET /v1/threads/:thread/history`, thread
   * protocol 5.14): the turns before the cursor, 5 when `turns` is left out.
   */
  history(
    thread: string,
    before: Cursor,
    signal?: AbortSignal,
    turns?: number,
  ): Promise<HistoryPage>
  /**
   * Reads a sentence into a draft of an automation (`POST
   * /v1/automations/draft`, automations spec 5.13). It saves nothing. An
   * abort ends the read on the runner too.
   */
  automationDraft(
    request: AutomationDraftRequest,
    signal?: AbortSignal,
  ): Promise<AutomationDraftAnswer>
  /**
   * The best files of the thread's folder for `q`, for the @ list
   * (`GET /v1/threads/:thread/files`, thread protocol 5.25). A source with
   * no such path gives no files.
   */
  files(thread: string, q: string, signal?: AbortSignal): Promise<FileAnswer>
  /**
   * The diff of one changed file (`GET /v1/threads/:thread/diff`, thread
   * protocol 5.32). `path` is a path of the list of the view. `"gone"`: the
   * file left the view. Null: a source with no such path, or no such thread.
   */
  fileDiff(
    thread: string,
    view: ChangesView,
    path: string,
    signal?: AbortSignal,
  ): Promise<FileDiff | "gone" | null>
  /**
   * The same list for a folder that has no thread yet, for the new thread
   * page (`GET /v1/folder-files`, thread protocol 5.27).
   */
  folderFiles(
    folder: string,
    q: string,
    signal?: AbortSignal,
  ): Promise<FileAnswer>
  /**
   * The last slash commands of a provider in a folder (`GET
   * /v1/folder-commands`, thread protocol 5.27). Null: a thread with no
   * folder. A source with no such path gives none.
   */
  folderCommands(
    provider: string,
    folder: string | null,
    signal?: AbortSignal,
  ): Promise<SlashCommand[]>
  /**
   * The branch of a folder with no thread yet (`GET /v1/folder-branch`,
   * thread protocol 5.27). Null: a folder with no git or no trust, or a
   * source with no such path.
   */
  folderBranch(
    folder: string,
    signal?: AbortSignal,
  ): Promise<FolderBranch | null>
  /**
   * The own folder of a thread with no folder, with its count of files
   * (`GET /v1/threads/:thread/home`, no-folder threads spec 4.3). Null for a
   * thread that has none, and for a source that is too old to say.
   */
  threadHome(thread: string, signal?: AbortSignal): Promise<ThreadHome | null>
  /**
   * The web servers that run in the folder of a thread
   * (`GET /v1/threads/:thread/servers`, protocol 5.33). Empty for a source
   * that is too old to say.
   */
  threadServers(thread: string, signal?: AbortSignal): Promise<ThreadServer[]>
  /**
   * Sends the bytes of a file (`POST /v1/attachments`), and gives back the
   * reference that a draft holds.
   */
  upload(file: Blob, name: string, signal?: AbortSignal): Promise<AttachmentRef>
  /**
   * The bytes of a file as text (`GET /v1/attachments/:id`): the whole
   * string of a cut (protocol issue 15).
   */
  attachmentText(id: string, signal?: AbortSignal): Promise<string>
  /**
   * A file of a message, for the screen (`GET /v1/attachments/:id`). With
   * `bytes` false the read stops at the answer: a file of 50 MiB is not
   * read to show its chip.
   */
  attachmentFile(
    id: string,
    bytes: boolean,
    signal?: AbortSignal,
  ): Promise<AttachmentFile>
  /**
   * The icon of a repository, an SVG (`GET /v1/repository-icon`). Null when
   * the machine has none, or one that is too large. The machine is not
   * trusted: only an `<img>` may show it.
   */
  repositoryIcon(repository: string, signal: AbortSignal): Promise<Blob | null>
  /**
   * The terminals of a thread (runner spec 5.17). Only the socket of a
   * runner serves them: a door answers 404.
   */
  terminals: TerminalClient
}

/** The calls of `/v1/terminals/:thread` (`chat/protocol/terminal.ts`). */
export type TerminalClient = {
  list(thread: string): Promise<TerminalRow[]>
  /** Starts a shell, and gives back its id. */
  create(thread: string, size: TerminalSize): Promise<string>
  /**
   * The frames of a terminal: the kept output first, then live output, and
   * the exit last. It ends when the signal aborts.
   */
  attach(
    thread: string,
    id: string,
    signal: AbortSignal,
  ): AsyncGenerator<TerminalFrame>
  write(thread: string, id: string, data: string): Promise<void>
  resize(thread: string, id: string, size: TerminalSize): Promise<void>
  /** Ends the shell and drops the terminal. */
  end(thread: string, id: string): Promise<void>
}

/** What `attachmentFile` found. `blob` is null when no bytes were asked. */
type AttachmentFile = { blob: Blob | null }

/** An error answer of the source: `{code, message}`. */
export class ProtocolError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = "ProtocolError"
  }
}

const problemSchema = z.looseObject({ code: z.string(), message: z.string() })

const listSchema = z.looseObject({
  threads: z.array(threadSummarySchema),
  next: z.string().nullable(),
})

async function failure(response: Response): Promise<ProtocolError> {
  const body = problemSchema.safeParse(await response.json().catch(() => null))
  return body.success
    ? new ProtocolError(response.status, body.data.code, body.data.message)
    : new ProtocolError(
        response.status,
        "unknown",
        `The source answered ${response.status}.`,
      )
}

/** The bytes of a body, or null for more than `limit`. */
async function readUpTo(
  response: Response,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (response.body === null) return new Uint8Array()
  const parts: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  for await (const part of response.body) {
    size += part.byteLength
    // The break of the loop ends the body.
    if (size > limit) return null
    parts.push(part)
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer())
}

/**
 * The SSE messages of a body, as name, id and data. `heard` runs for each
 * part of the body, so for a keepalive too.
 */
async function* messages(
  body: ReadableStream<Uint8Array>,
  heard?: () => void,
): AsyncGenerator<{ name: string; id: string | null; data: string }> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return
      heard?.()
      buffer += decoder.decode(chunk.value, { stream: true })
      for (let cut = buffer.indexOf("\n\n"); cut !== -1;) {
        const message = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)
        cut = buffer.indexOf("\n\n")
        let name = "message"
        let id: string | null = null
        const data: string[] = []
        for (const line of message.split("\n")) {
          if (line.startsWith("event: ")) name = line.slice(7)
          else if (line.startsWith("id: ")) id = line.slice(4)
          else if (line.startsWith("data: ")) data.push(line.slice(6))
        }
        if (data.length > 0) yield { name, id, data: data.join("\n") }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export function makeProtocolClient(
  send: ProtocolFetch,
  how: {
    base?: string
    /** The source sends a keepalive on each quiet stream. */
    keepalive?: boolean
  } = {},
): ProtocolClient {
  const { base = "http://source.invalid", keepalive = false } = how
  const request = (
    path: string,
    init: RequestInit & { cursor?: Cursor | null } = {},
  ) => {
    const headers = new Headers(init.headers)
    headers.set(PROTOCOL_VERSION_HEADER, String(PROTOCOL_VERSION))
    if (init.cursor !== undefined && init.cursor !== null) {
      headers.set("Last-Event-ID", init.cursor)
    }
    return send(new Request(new URL(path, base), { ...init, headers }))
  }

  async function json(path: string, init?: RequestInit): Promise<unknown> {
    const response = await request(path, init)
    if (!response.ok) throw await failure(response)
    return response.json()
  }

  /** A file list. An older runner has no such path: no files. */
  async function fileList(
    path: string,
    signal: AbortSignal | undefined,
  ): Promise<FileAnswer> {
    const response = await request(path, signal === undefined ? {} : { signal })
    if (response.status === 404) return { files: [], truncated: false }
    if (!response.ok) throw await failure(response)
    return fileAnswerSchema.parse(await response.json())
  }

  return {
    async info() {
      return sourceInfoSchema.parse(await json("/v1/info"))
    },
    providers: () => readProviders(request),
    limits: () => readLimits(request),
    async machine(signal) {
      const response = await request(
        "/v1/machine",
        signal === undefined ? {} : { signal },
      )
      if (response.status === 404) {
        await response.body?.cancel()
        return null
      }
      if (!response.ok) throw await failure(response)
      return machineNumbersSchema.parse(await response.json())
    },
    repositories: () => readRepositories(request),
    addRepository: (folder, trust) => addRepository(request, folder, trust),
    removeRepository: (id) => removeRepository(request, id),
    approveSetup: (id, hash) => approveSetup(request, id, hash),
    gitCommands: (folder) => readGitCommands(request, folder),
    approveGitCommands: (folder, commands) =>
      approveGitCommands(request, folder, commands),
    gitCommandApprovals: () => readGitCommandApprovals(request),
    async threads(archived = "exclude") {
      const path =
        archived === "only" ? "/v1/threads?archived=only" : "/v1/threads"
      return listSchema.parse(await json(path)).threads
    },
    async newThreadFacts(signal) {
      const response = await request(
        "/v1/new-thread",
        signal === undefined ? {} : { signal },
      )
      if (response.status === 404) {
        await response.body?.cancel()
        return null
      }
      if (!response.ok) throw await failure(response)
      return newThreadAnswerSchema.parse(await response.json()).facts
    },
    async command(command) {
      const answer = await json(
        `/v1/threads/${encodeURIComponent(command.thread)}/commands`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(command),
        },
      )
      return receiptSchema.parse(answer)
    },
    async automationDraft(sentence, signal) {
      const answer = await json("/v1/automations/draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(sentence),
        ...(signal === undefined ? {} : { signal }),
      })
      return automationDraftAnswerSchema.parse(answer)
    },
    async upload(file, name, signal) {
      const body = await json(
        `/v1/attachments?name=${encodeURIComponent(name)}`,
        {
          method: "POST",
          headers: {
            "content-type":
              file.type === "" ? "application/octet-stream" : file.type,
          },
          body: file,
          ...(signal === undefined ? {} : { signal }),
        },
      )
      return uploadAnswerSchema.parse(body).attachment
    },
    async history(thread, before, signal, turns) {
      const query = new URLSearchParams({ before })
      if (turns !== undefined) query.set("turns", String(turns))
      const page = await json(
        `/v1/threads/${encodeURIComponent(thread)}/history?${query}`,
        signal === undefined ? {} : { signal },
      )
      return historyPageSchema.parse(page)
    },
    files: (thread, q, signal) =>
      fileList(
        `/v1/threads/${encodeURIComponent(thread)}/files?q=${encodeURIComponent(q)}`,
        signal,
      ),
    async fileDiff(thread, view, path, signal) {
      const query = new URLSearchParams({ view, path })
      const response = await request(
        `/v1/threads/${encodeURIComponent(thread)}/diff?${query.toString()}`,
        signal === undefined ? {} : { signal },
      )
      if (!response.ok) {
        const error = await failure(response)
        if (error.status !== 404) throw error
        return error.code === "file_unknown" ? "gone" : null
      }
      return fileDiffSchema.parse(await response.json())
    },
    folderFiles: (folder, q, signal) =>
      fileList(
        `/v1/folder-files?${new URLSearchParams({ folder, q }).toString()}`,
        signal,
      ),
    async folderCommands(provider, folder, signal) {
      const query = new URLSearchParams({
        provider,
        ...(folder === null ? {} : { folder }),
      })
      const response = await request(
        `/v1/folder-commands?${query.toString()}`,
        signal === undefined ? {} : { signal },
      )
      if (response.status === 404) return []
      if (!response.ok) throw await failure(response)
      return folderCommandsAnswerSchema.parse(await response.json()).commands
    },
    async folderBranch(folder, signal) {
      const response = await request(
        `/v1/folder-branch?${new URLSearchParams({ folder }).toString()}`,
        signal === undefined ? {} : { signal },
      )
      if (response.status === 404) return null
      if (!response.ok) throw await failure(response)
      return folderBranchAnswerSchema.parse(await response.json()).branch
    },
    async threadHome(thread, signal) {
      const response = await request(
        `/v1/threads/${encodeURIComponent(thread)}/home`,
        signal === undefined ? {} : { signal },
      )
      if (response.status === 404) return null
      if (!response.ok) throw await failure(response)
      return threadHomeAnswerSchema.parse(await response.json()).home
    },
    async threadServers(thread, signal) {
      const response = await request(
        `/v1/threads/${encodeURIComponent(thread)}/servers`,
        signal === undefined ? {} : { signal },
      )
      if (response.status === 404) return []
      if (!response.ok) throw await failure(response)
      return threadServersAnswerSchema.parse(await response.json()).servers
    },
    async attachmentText(id, signal) {
      const response = await request(
        `/v1/attachments/${encodeURIComponent(id)}`,
        signal === undefined ? {} : { signal },
      )
      if (!response.ok) throw await failure(response)
      return response.text()
    },
    async attachmentFile(id, bytes, signal) {
      const response = await request(
        `/v1/attachments/${encodeURIComponent(id)}`,
        signal === undefined ? {} : { signal },
      )
      if (!response.ok) throw await failure(response)
      if (bytes) return { blob: await response.blob() }
      await response.body?.cancel().catch(() => undefined)
      return { blob: null }
    },
    async repositoryIcon(repository, signal) {
      const response = await request(
        `/v1/repository-icon?repository=${encodeURIComponent(repository)}`,
        { signal },
      )
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined)
        return null
      }
      if (!response.ok) throw await failure(response)
      const bytes = await readUpTo(response, ICON_MAX_BYTES)
      // The type is not the one of the answer: the page draws it as an image.
      return bytes === null
        ? null
        : new Blob([bytes], { type: iconTypeOf(bytes) ?? "image/svg+xml" })
    },
    thread(id) {
      return {
        async *subscribe(from, signal, heard): AsyncGenerator<SessionFrame> {
          // The tail goes with each request: a cursor wins over it, and a
          // reset then sends the tail of the new log.
          const response = await request(
            `/v1/threads/${encodeURIComponent(id)}/events?tail=${VIEW_TAIL}`,
            {
              cursor: from,
              signal,
              headers: {
                accept: "text/event-stream",
                [COMMANDS_HEADER]: COMMANDS_ON_CHANGE,
              },
            },
          )
          if (!response.ok) {
            const error = await failure(response)
            // The thread is gone, so a new try will not change that. Any
            // other 404 (a wrong path, a proxy) may pass, so read `code` first.
            if (error.code === "thread_unknown")
              throw new SessionGoneError(error.message)
            throw error
          }
          if (response.body === null) return
          const parts = messages(response.body, keepalive ? heard : undefined)
          for await (const message of parts) {
            const frame = parseSseFrame(message.name, message.id, message.data)
            if (frame !== null) yield frame
          }
        },
      }
    },
    terminals: terminalClient(request, json),
  }
}

/**
 * One segment of a terminal path. A "." or ".." segment passes
 * `encodeURIComponent` as it is, and the URL then resolves to another path.
 */
function segment(value: string): string {
  if (value === "." || value === "..") {
    throw new Error(`"${value}" is not a terminal path segment.`)
  }
  return encodeURIComponent(value)
}

/** The path of the terminals of a thread, or of one terminal. */
function terminalPath(thread: string, id?: string): string {
  const tail = id === undefined ? "" : `/${segment(id)}`
  return `/v1/terminals/${segment(thread)}${tail}`
}

/** The body of a size: a new terminal, or a resize. */
function sizeBody(size: TerminalSize): RequestInit {
  return {
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cols: size.cols, rows: size.rows }),
  }
}

/** The terminal calls on the request of a client. */
function terminalClient(
  request: (path: string, init?: RequestInit) => Promise<Response>,
  json: (path: string, init?: RequestInit) => Promise<unknown>,
): TerminalClient {
  const send = async (url: string, init: RequestInit) => {
    const response = await request(url, init)
    if (!response.ok) throw await failure(response)
    await response.body?.cancel().catch(() => undefined)
  }
  return {
    async list(thread) {
      return terminalListSchema.parse(await json(terminalPath(thread)))
        .terminals
    },
    async create(thread, size) {
      const answer = await json(terminalPath(thread), {
        method: "POST",
        ...sizeBody(size),
      })
      return terminalCreatedSchema.parse(answer).id
    },
    async *attach(thread, id, signal) {
      const response = await request(terminalPath(thread, id), {
        signal,
        headers: { accept: "text/event-stream" },
      })
      if (!response.ok) throw await failure(response)
      if (response.body === null) return
      for await (const message of messages(response.body)) {
        let data: unknown
        try {
          data = JSON.parse(message.data)
        } catch {
          continue
        }
        // A frame of a later runner that this app does not know is skipped.
        const frame = terminalFrameSchema.safeParse(data)
        if (frame.success) yield frame.data
      }
    },
    write: (thread, id, data) =>
      send(terminalPath(thread, id), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data }),
      }),
    resize: (thread, id, size) =>
      send(terminalPath(thread, id), { method: "PUT", ...sizeBody(size) }),
    end: (thread, id) => send(terminalPath(thread, id), { method: "DELETE" }),
  }
}
