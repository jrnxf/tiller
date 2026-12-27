// The agents side of the SSE streams (spec 5.4): the session of a chat, and
// the stream of the live runs. The session stream itself is chat code
// (@jrnxf/tiller/chat/client), and the tiller source gives it the runs of the
// chat (./session-source).
import {
  follow,
  initialRunView,
  initialSessionView,
  reduceSessionView,
  segmentOf,
  useSession,
  type Connection,
  type RunView,
  type SessionView,
} from "@jrnxf/tiller/chat/client"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import * as React from "react"

import { reduceCredentials, type CredentialAction } from "./credential-view"
import { keys } from "./keys"
import { initialLiveRuns, parseLiveFrame, reduceLiveRuns } from "./live-frames"
import { followLive } from "./live-stream"
import { refresh } from "./refresh"
import { workspaceChanged } from "./run-changed"
import { chainSource, oneRun, type ChainRuns } from "./session-source"
import { tabFetch } from "./tab-streams"

import type {
  ApiCredentialPause,
  ApiLiveFrame,
  ApiLiveRun,
  RunDetailResponse,
} from "@platform/http/api-types"

/* ------------------------------------------------------------------
   The session of a chat
------------------------------------------------------------------ */

function isRunDetail(data: unknown): data is RunDetailResponse {
  return (
    typeof data === "object" &&
    data !== null &&
    "chain" in data &&
    Array.isArray(data.chain) &&
    "run" in data
  )
}

/**
 * The runs of a chat from the query cache: the longest list that a loaded
 * run row of the chat has. A new run of the chat refreshes the rows that
 * show it, so the list grows with them.
 */
export function cachedChain(client: QueryClient, chain: string): ChainRuns {
  return {
    runs() {
      let best: readonly string[] = []
      for (const [, data] of client.getQueriesData({
        queryKey: keys.allRuns,
      })) {
        if (!isRunDetail(data) || data.run.chain !== chain) continue
        if (data.chain.length > best.length) {
          best = data.chain.map((entry) => entry.id)
        }
      }
      return best
    },
    changed: (signal) =>
      new Promise((resolve) => {
        const done = () => {
          stop()
          signal.removeEventListener("abort", done)
          resolve()
        }
        const stop = client.getQueryCache().subscribe((event) => {
          if (event.type !== "updated") return
          if (event.query.queryKey[0] !== keys.allRuns[0]) return
          done()
        })
        if (signal.aborted) done()
        else signal.addEventListener("abort", done, { once: true })
      }),
  }
}

type ChatSessionState = { view: SessionView; connection: Connection }

/**
 * The stream of one chat, shared by every page of the chat. A page of a run
 * and the page of its thread are two routes, so a move between them mounts a
 * new page. With a stream of its own, that page showed the skeleton for a
 * frame or more while it read the chat again, as after a retry.
 */
type SharedSession = {
  chain: string
  client: QueryClient
  state: ChatSessionState
  listeners: Set<() => void>
  /** The pages and the warm-ups that hold the stream open. */
  holds: number
  /**
   * The holds of finished warm-ups that wait for their page. The page takes
   * one when it mounts, so the stream never lies unheld in between.
   */
  handOffs: number
  controller: AbortController
  close: ReturnType<typeof setTimeout> | null
}

const sessions = new Map<string, SharedSession>()

// How long a stream that no page holds stays open, so the next page of the
// chat can take it over. A move between two routes lets go of it for less
// than one frame.
const keepOpenMs = 5_000

function update(session: SharedSession, state: ChatSessionState): void {
  session.state = state
  for (const listener of session.listeners) listener()
}

/** Reads the chat from its start, into a new view. */
function open(session: SharedSession): void {
  const controller = new AbortController()
  session.controller = controller
  session.state = { view: initialSessionView(), connection: "connecting" }
  void follow(
    chainSource(cachedChain(session.client, session.chain)),
    controller.signal,
    {
      frame: (frame) =>
        update(session, {
          ...session.state,
          view: reduceSessionView(session.state.view, {
            type: "frame",
            frame,
            at: Date.now(),
          }),
        }),
      connection: (connection) =>
        update(session, { ...session.state, connection }),
    },
  )
}

function sharedSession(client: QueryClient, chain: string): SharedSession {
  const known = sessions.get(chain)
  if (known !== undefined && known.client === client) return known
  if (known !== undefined) known.controller.abort()
  const session: SharedSession = {
    chain,
    client,
    state: { view: initialSessionView(), connection: "connecting" },
    listeners: new Set(),
    holds: 0,
    handOffs: 0,
    controller: new AbortController(),
    close: null,
  }
  sessions.set(chain, session)
  open(session)
  // A render that React throws away holds nothing, so the stream closes as
  // one that no page holds.
  closeLater(session)
  return session
}

function hold(session: SharedSession): void {
  // A page takes over the hold of a warm-up that waits for it.
  if (session.handOffs > 0) session.handOffs -= 1
  else session.holds += 1
  if (session.close !== null) clearTimeout(session.close)
  session.close = null
  // The stream closed while no page held it, or the host did not know the
  // chat yet: read it again.
  if (
    session.controller.signal.aborted ||
    session.state.connection === "not_found"
  ) {
    // A newer session of the chat that a page holds stays as it is, and this
    // page reads on its own stream until it lets go. One that nobody holds
    // gives way.
    const current = sessions.get(session.chain)
    if (current !== session && (current?.holds ?? 0) === 0) {
      if (current !== undefined && current.handOffs === 0) {
        current.controller.abort()
      }
      sessions.set(session.chain, session)
    }
    open(session)
    update(session, session.state)
  }
}

function closeLater(session: SharedSession): void {
  session.close = setTimeout(() => {
    if (session.holds > 0) return
    session.controller.abort()
    if (sessions.get(session.chain) === session) sessions.delete(session.chain)
  }, keepOpenMs)
}

function release(session: SharedSession): void {
  session.holds -= 1
  if (session.holds === 0) closeLater(session)
}

/**
 * Leaves the hold of a warm-up for the page that comes next. If no page
 * takes it in `keepOpenMs`, as when the owner went elsewhere, it goes.
 */
function handOff(session: SharedSession): void {
  session.handOffs += 1
  setTimeout(() => {
    if (session.handOffs === 0) return
    session.handOffs -= 1
    release(session)
  }, keepOpenMs)
}

// How long a warm-up waits before it reads again a chat that the host did
// not know yet, as just after a retry.
const notFoundRetryMs = 250

/**
 * Opens the stream of a chat before its page, and resolves once the stream
 * holds the whole replay of `runId`, or after `waitMs`. A page that opens the
 * chat then shows the run in its first frame.
 */
export function warmChatSession(
  client: QueryClient,
  chain: string,
  runId: string,
  waitMs = 3_000,
): Promise<void> {
  const session = sharedSession(client, chain)
  hold(session)
  return new Promise<void>((resolve) => {
    let again: ReturnType<typeof setTimeout> | null = null
    const done = () => {
      clearTimeout(timer)
      if (again !== null) clearTimeout(again)
      session.listeners.delete(check)
      // The page takes this hold when it mounts, after this resolves.
      handOff(session)
      resolve()
    }
    const check = () => {
      const { view, connection } = session.state
      if (segmentOf(view, runId)?.replayed === true) {
        done()
        return
      }
      // The host may not know the new chat for a moment. A page that took
      // over then would open the stream again from an empty view.
      if (connection === "not_found" && again === null) {
        again = setTimeout(() => {
          again = null
          session.controller.abort()
          open(session)
          update(session, session.state)
        }, notFoundRetryMs)
      }
    }
    const timer = setTimeout(done, waitMs)
    session.listeners.add(check)
    check()
  })
}

/**
 * The session of one chat: its runs as one stream, from the newest run on.
 * Each run is a segment of the view. The subscription goes on with each new
 * run of the chat. The page reads the runs before the newest on its own
 * (`endedRunQuery`).
 */
export function useChatSession(chain: string): ChatSessionState {
  const client = useQueryClient()
  const session = sharedSession(client, chain)
  const subscribe = React.useCallback(
    (listener: () => void) => {
      session.listeners.add(listener)
      hold(session)
      return () => {
        session.listeners.delete(listener)
        release(session)
      }
    },
    [session],
  )
  return React.useSyncExternalStore(subscribe, () => session.state)
}

/**
 * The state of one run, built from its stream, with no run after it. The
 * caller passes `key={runId}` to the component that uses it.
 */
export function useRunStream(runId: string): {
  view: RunView
  connection: Connection
} {
  const source = React.useMemo(() => chainSource(oneRun(runId)), [runId])
  const { view, connection } = useSession(source)
  return {
    view: segmentOf(view, runId)?.view ?? emptyRunView,
    connection,
  }
}

const emptyRunView = initialRunView()

/* ------------------------------------------------------------------
   The live runs stream
------------------------------------------------------------------ */

/**
 * True for each snapshot after the first of one stream: the stream was down,
 * and a run may have ended in the gap that no `run` frame reports.
 */
export function snapshotWatch(): (frame: ApiLiveFrame) => boolean {
  let seen = false
  return (frame) => {
    if (frame.type !== "snapshot") return false
    const again = seen
    seen = true
    return again
  }
}

/**
 * How long a screen waits for the first live snapshot. On Slow 4G the
 * snapshot lands about 0.5s after the stream opens.
 */
const LIVE_READY_CEILING_MS = 3000

/**
 * The live runs: queued, running and waiting. `onRunChange` runs for each
 * `run` frame, so the caller can refresh its stored lists. A `workspace`
 * frame refreshes the caches that show the workspace. `onResync` runs for
 * each snapshot after the first: runs that ended while the stream was down
 * sent no `run` frame. `credentials` holds the open pauses of the pools,
 * and `dispatchCredentials` takes the answer of a check.
 */
export function useLiveRuns(
  onRunChange?: (run: ApiLiveRun) => void,
  onResync?: () => void,
  /** False where the app reads no host: no stream opens. */
  enabled = true,
): {
  runs: ApiLiveRun[]
  credentials: ApiCredentialPause[]
  dispatchCredentials: React.Dispatch<CredentialAction>
  connection: Connection
  /**
   * The first snapshot came, the first try failed, the wait passed its
   * ceiling, or no stream opens. Until then an empty `runs` means "not known
   * yet", not "no live run".
   */
  ready: boolean
} {
  const [runs, dispatch] = React.useReducer(reduceLiveRuns, initialLiveRuns)
  const [credentials, dispatchCredentials] = React.useReducer(
    reduceCredentials,
    noPauses,
  )
  const [connection, setConnection] = React.useState<Connection>("connecting")
  const [known, setKnown] = React.useState(false)
  const ready = !enabled || known
  const client = useQueryClient()
  const callback = React.useRef(onRunChange)
  const resyncCallback = React.useRef(onResync)
  React.useEffect(() => {
    callback.current = onRunChange
    resyncCallback.current = onResync
  })

  React.useEffect(() => {
    if (!enabled) return
    const isResync = snapshotWatch()
    // A stream that opens but sends no snapshot must not hold a screen on its
    // skeleton: past the ceiling it shows what it has.
    const ceiling = setTimeout(() => setKnown(true), LIVE_READY_CEILING_MS)
    const stop = followLive({
      fetch: tabFetch,
      url: "/api/events",
      onFrame: (name, event) => {
        const frame = parseLiveFrame(name, event.data)
        if (frame === null) return "continue"
        dispatch(frame)
        if (frame.type === "snapshot") setKnown(true)
        if (frame.type === "credentials") dispatchCredentials(frame)
        if (frame.type === "run") callback.current?.(frame.run)
        // The end kept the workspace after the `run` frame of the end, so
        // the run row has its keep time only now. Only the caches that show
        // the workspace load again.
        if (frame.type === "workspace") {
          workspaceChanged(client, {
            runId: frame.runId,
            agentId: frame.agentId,
          })
        }
        // A snooze, a settle or a new title in any tab.
        if (frame.type === "thread") {
          threadChanged(client, frame.chain)
        }
        // An upload, a removal or a new file of a repository: the marks of
        // the sidebar and of Settings load again.
        if (frame.type === "marks") void refresh(client, keys.repositoryMarks)
        // A run profile started or stopped waiting: the repositories with a
        // profile (the sidebar and the marks reads) load again.
        if (frame.type === "profiles") {
          void refresh(client, keys.sidebar)
          void refresh(client, keys.repositoryMarks)
        }
        // A save, a pause or a run of an automation, in any app.
        if (frame.type === "automations") {
          void refresh(client, keys.automations)
        }
        if (isResync(frame)) {
          resyncCallback.current?.()
          // A change while the stream was down sent no frame here.
          void refresh(client, keys.automations)
        }
        return "continue"
      },
      onConnection: (next) => {
        setConnection(next)
        // "connecting" comes only after a failed try: the page shows what it
        // has, not a skeleton for as long as the stream is down.
        if (next === "connecting") setKnown(true)
      },
    })
    return () => {
      clearTimeout(ceiling)
      stop()
    }
  }, [client, enabled])

  return { runs, credentials, dispatchCredentials, connection, ready }
}

/**
 * A thread write: a snooze, a settle, a seen failure or a title. The thread
 * lists and the open pages of runs of that thread read again. The recent
 * runs of the command menu name a thread by its title, so they read again
 * the next time the menu opens. No other run changed.
 */
export function threadChanged(client: QueryClient, chain: string): void {
  void refresh(client, keys.allFeeds)
  for (const query of client.getQueryCache().findAll({
    queryKey: keys.allRuns,
  })) {
    const data = query.state.data
    if (isRunDetail(data) && data.run.chain === chain) {
      void refresh(client, query.queryKey)
    }
  }
  void client.invalidateQueries({
    queryKey: keys.allAgentRuns,
    refetchType: "none",
  })
}

const noPauses: ApiCredentialPause[] = []
