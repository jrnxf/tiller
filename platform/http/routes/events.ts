import {
  lastEventId,
  openSession,
  sseResponse,
  type EndState,
  type EventLog,
  type LoggedEvent,
  type SseStream,
} from "@jrnxf/tiller/chat/server"

import { connections } from "../../access/connections"
import { subscribeAutomationChanges } from "../../automations/changes"
import {
  getRun,
  listLiveRuns,
  readEventLog,
  type RunRecord,
} from "../../db/runs"
import { threadOfRun } from "../../db/threads"
import { subscribeProfileChanges } from "../../profile/heads"
import { runProfileOf } from "../../profile/run"
import { subscribeMarkChanges } from "../../repo/marks"
import { copySourceOf } from "../../runs/chain"
import { subscribeThreadChanges } from "../../threads/changes"
import {
  subscribeTicketChanges,
  type TicketChangeKind,
} from "../../tickets/changes"
import { uuidPattern } from "../request"
import { HttpError, type Route, type RouteContext } from "../router"
import { runSession } from "../run-session"
import { toolLimitSec, toolOutputFormat } from "../tool-output"
import { openCredentialPauses } from "./credentials"

import type { StoredEvent } from "@jrnxf/tiller/chat/protocol"

import type { Db } from "../../db/pool"
import type { Registry } from "../../registry"
import type { CredentialHealth } from "../../runs/credential-health"
import type { Executor, ExecutorNotice } from "../../runs/executor"
import type { LiveBuffer } from "../../runs/live-buffer"
import type {
  ApiLiveFrame,
  ApiLiveRun,
  ApiStepStart,
  ApiToolInput,
} from "../api-types"

export type EventRouteDeps = {
  db: Db
  executor: Executor
  liveBuffer: LiveBuffer
  registry: Registry
  keepaliveMs: number
  // The paused pools. With none, the stream sends no credentials frame.
  credentialHealth?: Pick<CredentialHealth, "paused" | "subscribe">
}

// The events of one read of the log.
const replayPage = 500

function endState(state: RunRecord["state"]): EndState | null {
  return state === "succeeded" || state === "failed" || state === "cancelled"
    ? state
    : null
}

function lastSeq({ request }: RouteContext): number {
  const seq = lastEventId(request)
  if (seq === null) {
    throw new HttpError(
      400,
      "bad_request",
      "Last-Event-ID must be the whole number of an event.",
    )
  }
  return seq
}

type ThreadOf = (
  run: RunRecord,
) => Promise<{ chain: string; title: string; runs: number }>

// The most runs that the cache of the thread of a run holds.
const threadCacheSize = 500

/**
 * The thread of a run, for the live stream: its title and the place of the
 * run. All streams share the answer. A title call or a rename changes the
 * title, so a thread write drops the answers of its chain.
 */
function createThreadOf(db: Db): ThreadOf {
  const cache = new Map<
    string,
    Promise<{ chain: string; title: string; runs: number }>
  >()
  subscribeThreadChanges((chain) => {
    for (const [runId, found] of cache) {
      void found.then((thread) => {
        if (thread.chain === chain && cache.get(runId) === found) {
          cache.delete(runId)
        }
      })
    }
  })
  return (run) => {
    const kept = cache.get(run.id)
    if (kept !== undefined) return kept
    // A failed or empty read shows the run as its own thread, and the next
    // frame of the run reads again.
    const fallback = { chain: run.chain, title: run.title, runs: 1 }
    const found = threadOfRun(db, run.id).then(
      (thread) => {
        if (thread !== null) return thread
        cache.delete(run.id)
        return fallback
      },
      (error: unknown) => {
        cache.delete(run.id)
        logError("thread read")(error)
        return fallback
      },
    )
    cache.set(run.id, found)
    if (cache.size > threadCacheSize) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    return found
  }
}

async function toApiLiveRun(
  run: RunRecord,
  liveBuffer: LiveBuffer,
  threadOf: ThreadOf,
): Promise<ApiLiveRun> {
  const thread = await threadOf(run)
  return {
    id: run.id,
    agentId: run.agentId,
    number: run.number,
    title: run.title,
    state: run.state,
    step: liveBuffer.step(run.id),
    startedAt: run.startedAt?.toISOString() ?? null,
    createdAt: run.createdAt.toISOString(),
    chain: thread.chain,
    threadTitle: thread.title,
    threadRuns: thread.runs,
    continues: run.continues,
  }
}

function logError(what: string) {
  return (error: unknown) => {
    const text = error instanceof Error ? error.message : String(error)
    console.error(`The ${what} stream failed: ${text}`)
  }
}

/**
 * The event log of one run, for the chat stream: the run table, the live
 * buffer and the notices of the executor.
 */
function runEventLog(deps: EventRouteDeps, runId: string): EventLog {
  const { db, executor, liveBuffer } = deps
  return {
    // All runs, filtered here: the listener also hears the state changes,
    // which the per-run listener does not.
    follow: (listener) =>
      executor.subscribeAll((notice) => {
        if (notice.type === "event") {
          if (notice.runId !== runId) return
          listener({ type: "event", event: notice.event, at: notice.at })
        } else if (notice.type === "state" && notice.run.id === runId) {
          listener({ type: "session", session: runSession(notice.run) })
          const state = endState(notice.run.state)
          if (state !== null) listener({ type: "end", state })
        }
      }),
    open: () => ({
      block: liveBuffer.block(runId),
      toolOutputs: liveBuffer.toolOutputs(runId),
    }),
    async replay(afterSeq) {
      const run = await getRun(db, runId)
      if (run === null) return null
      return {
        end: endState(run.state),
        events: readPages(db, runId, afterSeq),
        session: runSession(run),
      }
    },
  }
}

// A page at a time, so a run with a long log does not load into memory at
// once.
async function* readPages(
  db: Db,
  runId: string,
  afterSeq: number,
): AsyncGenerator<LoggedEvent> {
  let after = afterSeq
  for (;;) {
    const page = await readEventLog(db, runId, {
      afterSeq: after,
      limit: replayPage,
    })
    yield* page
    const last = page.at(-1)
    if (last === undefined || page.length < replayPage) return
    after = last.event.seq
  }
}

// The limit of one command of a run with a sandbox. A failed read shows no
// time bar: the bar is a help, and the stream must not fail for it.
async function commandSecOf(
  db: Db,
  registry: Registry,
  run: RunRecord,
): Promise<number | undefined> {
  const workspace = registry.getAgent(run.agentId)?.workspace
  if (workspace === undefined) return undefined
  return runProfileOf(db, run, workspace.repository, copySourceOf(run)).then(
    (read) => read.profile.limits.commandSec,
    () => undefined,
  )
}

// What the current definition of the tool adds to a frame: the format of a
// tool step, and the time limit of a call. The limit of one command of the
// run comes from its run profile, or is undefined with no sandbox. A stream
// that opens before the first start of the run reads the current profile of
// the repository, so it reads the limit again at the first run.start: the
// open of the workspace comes before it, and writes the profile of the run
// to its row.
function toolFields(
  registry: Registry,
  run: RunRecord,
  commandSec: number | undefined,
  readCommandSec: () => Promise<number | undefined>,
): (event: StoredEvent) => StoredEvent | ApiStepStart | ApiToolInput {
  let reread = false
  return (event) => {
    const agent = registry.getAgent(run.agentId)
    if (event.type === "run.start" && !reread) {
      reread = true
      void readCommandSec().then((sec) => {
        if (sec !== undefined) commandSec = sec
      })
    }
    if (event.type === "step.start" && event.kind === "tool") {
      return { ...event, output: toolOutputFormat(agent, event.toolName) }
    }
    if (event.type === "tool.input") {
      const limitSec = toolLimitSec(
        agent,
        event.toolName,
        event.input,
        commandSec,
      )
      return limitSec === undefined ? event : { ...event, limitSec }
    }
    return event
  }
}

/**
 * The `credentials` frames of the live stream (credential health spec 4.7):
 * one after the snapshot, one on each pause, check and resume, and one when
 * a run changes its state while a pool is paused, as the count of the runs
 * that wait can change then. One read at a time: a change during a read
 * asks for one more read after it, so the last frame holds the newest
 * state.
 */
function credentialFrames(
  deps: EventRouteDeps,
  send: (frame: Promise<ApiLiveFrame>) => void,
): { start(): void; stop(): void } | null {
  const health = deps.credentialHealth
  if (health === undefined) return null
  const source = { db: deps.db, credentialHealth: health }
  let started = false
  let reading = false
  let again = false

  function read(): void {
    if (!started) return
    if (reading) {
      again = true
      return
    }
    reading = true
    const frame = openCredentialPauses(source).then((pools): ApiLiveFrame => ({
      type: "credentials",
      pools,
    }))
    // A failed read is logged by send, and the next change reads again.
    send(frame)
    void frame
      .catch(() => undefined)
      .finally(() => {
        reading = false
        if (!again) return
        again = false
        read()
      })
  }

  const paused = () =>
    health.paused("plan") !== null || health.paused("api") !== null
  const stopHealth = health.subscribe(read)
  const stopRuns = deps.executor.subscribeAll((notice) => {
    if (notice.type === "state" && paused()) read()
  })
  return {
    start() {
      started = true
      read()
    },
    stop() {
      stopHealth()
      stopRuns()
    },
  }
}

function streamLive(
  deps: EventRouteDeps,
  threadOf: ThreadOf,
  stream: SseStream,
): Promise<void> {
  const { db, executor, liveBuffer } = deps
  const buffered: ExecutorNotice[] = []
  let following = false
  // A run frame waits for the thread of its run. Each frame waits for the
  // frame before it, so the client gets them in the order of the notices.
  let last: Promise<void> = Promise.resolve()

  function send(frame: ApiLiveFrame | Promise<ApiLiveFrame>): void {
    last = last
      .then(async () => {
        const ready = await frame
        stream.send({ event: ready.type, data: ready })
      })
      .catch(logError("live"))
  }

  // A buffered change can be older than the snapshot. The buffer holds the
  // changes in order up to the newest, so the client ends on the newest.
  function handle(notice: ExecutorNotice): void {
    if (notice.type === "state") {
      const run = toApiLiveRun(notice.run, liveBuffer, threadOf)
      send(run.then((ready) => ({ type: "run", run: ready })))
    } else if (notice.type === "workspace") {
      send({
        type: "workspace",
        runId: notice.runId,
        agentId: notice.agentId,
      })
    } else if (
      notice.type === "event" &&
      notice.event.type === "step.start" &&
      // A step of a subagent is not the step of the run, as in the buffer.
      notice.event.parentToolUseId === undefined
    ) {
      send({ type: "step", runId: notice.runId, step: notice.event.step })
    }
  }

  stream.onClose(
    executor.subscribeAll((notice) => {
      if (following) handle(notice)
      else buffered.push(notice)
    }),
  )
  // The snapshot is the first frame, so a ticket change waits for it. One
  // frame per kind is enough: the client reads all the tickets again.
  const ticketsBuffered = new Set<TicketChangeKind>()
  stream.onClose(
    subscribeTicketChanges((change) => {
      if (following) send({ type: "tickets", change })
      else ticketsBuffered.add(change)
    }),
  )

  // A thread write after the snapshot. One frame per chain is enough.
  const threadsBuffered = new Set<string>()
  stream.onClose(
    subscribeThreadChanges((chain) => {
      if (following) send({ type: "thread", chain })
      else threadsBuffered.add(chain)
    }),
  )

  // A mark changed: the app reads the marks again. One frame stands for
  // any number of changes before the snapshot.
  let marksBuffered = false
  stream.onClose(
    subscribeMarkChanges(() => {
      if (following) send({ type: "marks" })
      else marksBuffered = true
    }),
  )

  // A run profile started or stopped waiting: the app reads the sidebar
  // again. One frame stands for any number of changes before the snapshot.
  let profilesBuffered = false
  stream.onClose(
    subscribeProfileChanges(() => {
      if (following) send({ type: "profiles" })
      else profilesBuffered = true
    }),
  )

  // An automation changed: the app reads the automations again. One frame
  // stands for any number of changes before the snapshot.
  let automationsBuffered = false
  stream.onClose(
    subscribeAutomationChanges(() => {
      if (following) send({ type: "automations" })
      else automationsBuffered = true
    }),
  )

  const credentials = credentialFrames(deps, send)
  if (credentials !== null) stream.onClose(credentials.stop)

  return (async () => {
    const runs = await listLiveRuns(db)
    send({
      type: "snapshot",
      runs: await Promise.all(
        runs.map((run) => toApiLiveRun(run, liveBuffer, threadOf)),
      ),
    })
    following = true
    credentials?.start()
    for (const notice of buffered.splice(0)) handle(notice)
    for (const change of ticketsBuffered) send({ type: "tickets", change })
    ticketsBuffered.clear()
    for (const chain of threadsBuffered) send({ type: "thread", chain })
    threadsBuffered.clear()
    if (marksBuffered) send({ type: "marks" })
    if (profilesBuffered) send({ type: "profiles" })
    if (automationsBuffered) send({ type: "automations" })
  })()
}

export function eventRoutes(deps: EventRouteDeps): Route[] {
  const threadOf = createThreadOf(deps.db)
  function open(
    context: RouteContext,
    what: string,
    write: (stream: SseStream) => Promise<void>,
  ): Response {
    const options = {
      server: context.server,
      keepaliveMs: deps.keepaliveMs,
      onError: logError(what),
    }
    // The stream of a credential joins the map of open connections, so a
    // removal of the credential ends it at once (sign-in spec 5.10). A token
    // of today has no credential to remove.
    const { credentialId } = context
    return sseResponse(context.request, options, (stream) => {
      if (credentialId !== null) {
        stream.onClose(connections.join(credentialId, () => stream.close()))
      }
      return write(stream)
    })
  }
  return [
    {
      method: "GET",
      path: "/api/runs/:id/events",
      // `tiller runs` from a machine that is not trusted (guards.ts).
      acceptsRunsToken: true,
      handler: async (context) => {
        const id = context.params.id ?? ""
        const found = uuidPattern.test(id) ? await getRun(deps.db, id) : null
        // Before the stream starts, so the client gets a JSON error. The
        // stream reads the run again, also before its start.
        if (found === null) {
          throw new HttpError(404, "not_found", `No run with id "${id}".`)
        }
        const after = lastSeq(context)
        const readCommandSec = () => commandSecOf(deps.db, deps.registry, found)
        const decorate = toolFields(
          deps.registry,
          found,
          await readCommandSec(),
          readCommandSec,
        )
        const write = await openSession(runEventLog(deps, id), {
          after,
          decorate,
        })
        // The run was removed after the check above.
        if (write === null) {
          throw new HttpError(404, "not_found", `No run with id "${id}".`)
        }
        return open(context, "run", write)
      },
    },
    {
      method: "GET",
      path: "/api/events",
      handler: (context) =>
        open(context, "live", (stream) => streamLive(deps, threadOf, stream)),
    },
  ]
}
