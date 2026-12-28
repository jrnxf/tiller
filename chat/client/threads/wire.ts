// The list paths of a source (protocol 5.8 and 5.11), read with `fetch`:
// `GET /v1/info`, `GET /v1/threads` and the SSE stream `GET
// /v1/threads/events`. The runner and the hub serve the same paths, so one
// client code reads both, each with its base URL (desktop shell rule 4). The
// stream is read from the body of a `fetch`, not with `EventSource`, so it
// can send the `Protocol-Version` header and read the status of a refusal.
import {
  ACCESS_REFUSAL,
  PROTOCOL_VERSION,
  commandAnswerSchema,
  HOST_RUNNER,
  PROTOCOL_VERSION_HEADER,
  runnerReasonOf,
  searchHitSchema,
  seenBodySchema,
  sourceInfoSchema,
  threadSummarySchema,
  type ArchivedFilter,
  type RunnerReason,
  type SearchAnswer,
  type SourceInfo,
  type ThreadSummary,
} from "../../protocol"
import { sseMessages } from "./sse"

/** The `fetch` of the app. The shell passes the one that reaches the bridge. */
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** A refusal of a source: its status and the `{ code, message }` body. */
export class SourceError extends Error {
  readonly status: number
  readonly code: string
  /** Why the runner does not answer: the `reason` of a 503 of the bridge. */
  readonly reason: RunnerReason | null
  constructor(
    status: number,
    code: string,
    message: string,
    reason: RunnerReason | null = null,
  ) {
    super(message)
    this.name = "SourceError"
    this.status = status
    this.code = code
    this.reason = reason
  }

  /** The source refused the version of the app: a new try will not help. */
  get isVersion(): boolean {
    return this.code.startsWith("version_")
  }

  /** The hub needs a new sign-in: the device was removed or expired. */
  get isSigninRequired(): boolean {
    return this.status === 401 && this.code === ACCESS_REFUSAL.signinRequired
  }
}

/** The URL of a path of a source, with no double slash. */
export function sourceUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}${path}`
}

function headers(more: Record<string, string> = {}): Record<string, string> {
  return { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION), ...more }
}

async function refusal(response: Response): Promise<SourceError> {
  let code = `http_${response.status}`
  let message = `The source answered ${response.status}.`
  let reason: RunnerReason | null = null
  try {
    const body: unknown = await response.json()
    if (typeof body === "object" && body !== null) {
      // The hub nests its code and words in `error`. A runner does not.
      const words =
        "error" in body && typeof body.error === "object" && body.error !== null
          ? body.error
          : body
      if ("code" in words && typeof words.code === "string") code = words.code
      if ("message" in words && typeof words.message === "string") {
        message = words.message
      }
      if ("reason" in body) reason = runnerReasonOf(body.reason)
    }
  } catch {
    // A body that is not JSON keeps the words of the status.
  }
  return new SourceError(response.status, code, message, reason)
}

async function getJson(
  fetch: Fetch,
  url: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await fetch(url, {
    headers: headers({ accept: "application/json" }),
    cache: "no-store",
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok) throw await refusal(response)
  return response.json()
}

/** `GET /v1/info`: the kind, the id and the versions of a source. */
export async function readInfo(
  fetch: Fetch,
  base: string,
  signal?: AbortSignal,
): Promise<SourceInfo> {
  const body = await getJson(fetch, sourceUrl(base, "/v1/info"), signal)
  const parsed = sourceInfoSchema.safeParse(body)
  if (!parsed.success) {
    throw new SourceError(200, "info_invalid", "The source gave no info.")
  }
  return parsed.data
}

/**
 * Which side must update so the app reads the source: the app, or the
 * source. Null when the app speaks a version of the source.
 */
export function versionUpdate(info: SourceInfo): "app" | "source" | null {
  if (PROTOCOL_VERSION < info.versions.min) return "app"
  if (PROTOCOL_VERSION > info.versions.max) return "source"
  return null
}

/**
 * Whether the app speaks a version of the source, or the words of the
 * banner: "update the app" or "update the runner".
 */
export function versionProblem(info: SourceInfo): string | null {
  const update = versionUpdate(info)
  if (update === null) return null
  const { min, max } = info.versions
  const side = update === "app" ? "app" : info.kind
  return `${info.name} speaks protocol ${min} to ${max}, and this app speaks ${PROTOCOL_VERSION}: update the ${side}.`
}

/**
 * One summary of the wire, or null for one that does not pass the schema. A
 * run of an agent in code (`runner: "host"`) is no thread of this app: a hub
 * of before 0.1.0-pre.39 can still list one, and no page opens it.
 */
function summaryOf(item: unknown): ThreadSummary | null {
  const parsed = threadSummarySchema.safeParse(item)
  return parsed.success && parsed.data.runner !== HOST_RUNNER
    ? parsed.data
    : null
}

/** Each summary of a page that the app can show. */
function summariesOf(list: unknown): ThreadSummary[] {
  if (!Array.isArray(list)) return []
  const out: ThreadSummary[] = []
  for (const item of list) {
    const summary = summaryOf(item)
    if (summary !== null) out.push(summary)
  }
  return out
}

/**
 * A list path with its archived filter (protocol 5.21). `exclude` is the
 * default, so the default list sends no query and keeps the path of before.
 */
function listUrl(base: string, path: string, archived: ArchivedFilter) {
  const url = sourceUrl(base, path)
  return archived === "exclude" ? url : `${url}?archived=${archived}`
}

/**
 * `GET /v1/threads`: the first page of summaries, of the threads that match
 * the archived filter (protocol 5.21). A runner gives them all on one page
 * (`next: null`). A hub gives 200 summaries on a page (hub copy spec 5.1).
 * The app reads one page only: the stream with no cursor gives each thread,
 * so it fills the rest. A source of before the filter gives
 * each thread, so the reader drops the ones out of its filter.
 */
export async function readThreads(
  fetch: Fetch,
  base: string,
  archived: ArchivedFilter,
  signal?: AbortSignal,
): Promise<ThreadSummary[]> {
  const body = await getJson(
    fetch,
    listUrl(base, "/v1/threads", archived),
    signal,
  )
  return typeof body === "object" && body !== null && "threads" in body
    ? summariesOf(body.threads)
    : []
}

/** One frame of `GET /v1/threads/events` (protocol 5.8). */
export type ListFrame =
  | { type: "thread"; summary: ThreadSummary; cursor: string | null }
  | { type: "thread.gone"; thread: string; cursor: string | null }
  /** `automations`: their version, or null from an older source. */
  | { type: "live"; automations: string | null }
  | { type: "reset" }
  /** The info of the source changed (a runner's GitHub sign-in). */
  | { type: "info" }
  /** An automation or a setting of them changed (no server spec 5.8). */
  | { type: "automations"; automations: string | null }

const versionOf = (data: object): string | null =>
  "automations" in data && typeof data.automations === "string"
    ? data.automations
    : null

function listFrameOf(
  event: string,
  id: string | null,
  data: unknown,
): ListFrame | null {
  if (typeof data !== "object" || data === null) return null
  switch (event) {
    case "thread": {
      if (!("summary" in data)) return null
      const summary = summaryOf(data.summary)
      return summary === null ? null : { type: "thread", summary, cursor: id }
    }
    case "thread.gone":
      return "thread" in data && typeof data.thread === "string"
        ? { type: "thread.gone", thread: data.thread, cursor: id }
        : null
    case "live":
      return { type: "live", automations: versionOf(data) }
    case "reset":
      return { type: "reset" }
    case "info":
      return { type: "info" }
    case "automations":
      return { type: "automations", automations: versionOf(data) }
    default:
      // A frame of a newer protocol: the app keeps reading (rule 7).
      return null
  }
}

/**
 * The frames of one request of `GET /v1/threads/events`, from a cursor
 * (sent as `Last-Event-ID`) or from the start, with the archived filter
 * (protocol 5.21). After a cursor, the source sends each change, archived
 * or not. The frames end with the body. A refusal throws a `SourceError`.
 * `heard` runs for each part of the body, so for a keepalive too.
 */
export async function* listFrames(
  fetch: Fetch,
  base: string,
  cursor: string | null,
  archived: ArchivedFilter,
  signal: AbortSignal,
  heard?: () => void,
): AsyncGenerator<ListFrame> {
  const url = listUrl(base, "/v1/threads/events", archived)
  const response = await fetch(url, {
    headers: headers({
      accept: "text/event-stream",
      ...(cursor === null ? {} : { "last-event-id": cursor }),
    }),
    cache: "no-store",
    signal,
  })
  if (!response.ok) throw await refusal(response)
  if (response.body === null) return
  for await (const message of sseMessages(response.body, heard)) {
    let data: unknown
    try {
      data = JSON.parse(message.data)
    } catch {
      continue
    }
    const frame = listFrameOf(message.event, message.id, data)
    if (frame !== null) yield frame
  }
}

/**
 * `PUT /v1/threads/:thread/seen` with the seen mark. Only a source whose
 * config says it serves the seen path gets it (protocol 5.16). Gives the
 * mark that the source holds after, or null when its answer has none.
 */
export async function writeSeen(
  fetch: Fetch,
  base: string,
  thread: string,
  seq: number,
): Promise<number | null> {
  const response = await fetch(
    sourceUrl(base, `/v1/threads/${encodeURIComponent(thread)}/seen`),
    {
      method: "PUT",
      headers: headers({ "content-type": "application/json" }),
      body: JSON.stringify({ seq }),
    },
  )
  if (!response.ok) throw await refusal(response)
  // The source answers the mark that it holds after the write (spec 5.16).
  const body: unknown = await response.json().catch(() => null)
  const parsed = seenBodySchema.safeParse(body)
  return parsed.success ? parsed.data.seq : null
}

/**
 * `GET /v1/search`: the threads whose log text holds `q`, with the best
 * entry of each (protocol 5.22). Null from a source that has no such path:
 * a runner of before the path answers 404 `path_unknown`, and a hub, which
 * has no log, answers 404 `not_found`. The palette then searches only the
 * summaries. A hit that does not pass the schema is left out.
 */
export async function searchLog(
  fetch: Fetch,
  base: string,
  q: string,
  signal?: AbortSignal,
): Promise<SearchAnswer | null> {
  let body: unknown
  try {
    body = await getJson(
      fetch,
      sourceUrl(base, `/v1/search?${new URLSearchParams({ q })}`),
      signal,
    )
  } catch (error) {
    if (error instanceof SourceError && error.status === 404) return null
    throw error
  }
  if (typeof body !== "object" || body === null) {
    return { hits: [], more: false }
  }
  const items = "hits" in body && Array.isArray(body.hits) ? body.hits : []
  const hits = items.flatMap((item: unknown) => {
    const hit = searchHitSchema.safeParse(item)
    return hit.success ? [hit.data] : []
  })
  return { hits, more: "more" in body && body.more === true }
}

/** A thread command of the row menu, with no `id` and no `thread` yet. */
export type RowCommand =
  | { type: "thread.update"; title?: string; archived?: boolean }
  | { type: "thread.delete" }

/**
 * Sends one command to a thread: `POST /v1/threads/:thread/commands`, with a
 * new command id. A hub answers `waiting` for a Mac that sleeps: it holds the
 * command and sends it on later, so the app counts it as accepted and never
 * sends it again. A refused receipt throws, with the words of the runner.
 */
export async function sendRowCommand(
  fetch: Fetch,
  base: string,
  thread: string,
  command: RowCommand,
): Promise<void> {
  const response = await fetch(
    sourceUrl(base, `/v1/threads/${encodeURIComponent(thread)}/commands`),
    {
      method: "POST",
      headers: headers({ "content-type": "application/json" }),
      body: JSON.stringify({ id: crypto.randomUUID(), thread, ...command }),
    },
  )
  if (!response.ok) throw await refusal(response)
  const answer = commandAnswerSchema.safeParse(await response.json())
  if (!answer.success) {
    throw new SourceError(200, "receipt_invalid", "The source gave no receipt.")
  }
  if (answer.data.state === "refused") {
    throw new SourceError(
      200,
      answer.data.reason.code,
      answer.data.reason.message,
    )
  }
}
