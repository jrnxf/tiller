// The host threads in the thread list of the hub (hub copy spec 5.14). The
// host runs its own run chains until the host runner moves to the rule of
// one writer (decision 0014, item 4). Until then `GET /v1/threads` and its
// stream list each host thread as a summary with `runner: "host"`, so each
// app reads one list. The browser build read the host API and mapped each
// thread in the client before (desktop shell spec 5.4). The map lives here
// now.
//
// The set is the one of the sidebar of the host: each thread that needs the
// owner, works or is snoozed, and the newest settled ones.

import {
  HOST_RUNNER,
  type PullRequestView,
  type SessionState,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

import { readPullStates, type PullState } from "../db/pull-states"
import { listRunsById, type RunRecord } from "../db/runs"
import { listThreads, sidebarThreads, type ThreadRow } from "../db/threads"
import { pullKey } from "../runs/pull-states"

import type { Db } from "../db/pool"
import type { RunState } from "../runs/lifecycle"

/**
 * A host thread as the list of the hub gives it. `snoozedUntil` is the end
 * of the snooze in ms, or null: the host keeps the snooze of a host thread,
 * not the local marks of a device (spec 5.17).
 */
export type HostSummary = ThreadSummary & { snoozedUntil: number | null }

/**
 * A run profile of the host that waits for the owner's approval (desktop
 * shell spec 5.10). It has the shape of `ApiProfileNeed`.
 */
export type HostProfileWait = {
  repository: string
  state: "valid" | "invalid" | "removed"
  changed: boolean
  /** When the wait started. ISO 8601. */
  since: string
}

/** One read of the host: its threads and its waiting run profiles. */
export type HostRead = {
  threads: HostSummary[]
  profiles: HostProfileWait[]
}

/**
 * The host threads and profile waits for the list streams of the hub. A
 * change of a host thread (a run that changes state, a snooze, a seen mark, a
 * settle, a title, a run profile wait) counts one change, and so does each
 * tick of `HOST_REFRESH_MS`. Each stream reads the list again after a change,
 * and all the streams of one change share one read.
 */
export type HostFeed = {
  /** The count of changes so far. A stream reads again when it moved. */
  readonly version: number
  /** The host summaries and profile waits now: one read for each change. */
  read(): Promise<HostRead>
  /**
   * Listens to each change until the returned function runs. The feed
   * follows its sources only while a listener listens.
   */
  onChange(listener: () => void): () => void
}

/** The provider of the host runs: the host runs the Claude agent SDK. */
const HOST_PROVIDER = "claude"

/** The settled host threads of the list: the 5 of the sidebar and 50 more. */
export const HOST_SETTLED_LIMIT = 55

/**
 * The state name of a host thread, from its newest run: a queued run counts
 * as `running`, and a run that passed or that the owner cancelled leaves
 * the thread `idle`.
 */
export function hostState(run: RunState): SessionState {
  switch (run) {
    case "queued":
    case "running":
      return "running"
    case "waiting":
      return "waiting"
    case "failed":
      return "failed"
    case "succeeded":
    case "cancelled":
      return "idle"
  }
}

const msOf = (date: Date | null): number | null => date?.getTime() ?? null

/**
 * The pull request of a host thread, as a view of the summary. The host
 * reads only the state of a pull request from GitHub (`pull_request_states`),
 * so it has no title and no checks. A state that no read stored yet is
 * `unknown`.
 */
function pullView(
  pull: NonNullable<ThreadRow["pullRequest"]>,
  state: PullState | undefined,
): PullRequestView {
  return {
    number: pull.number,
    title: "",
    state: state ?? "unknown",
    checks: [],
    fixer: null,
    tries: 0,
    triesLimit: null,
    url: `https://github.com/${pull.repository}/pull/${pull.number}`,
    repository: pull.repository,
  }
}

/**
 * The summary of a host thread. A host thread has no log, so its `seq` is
 * its count of runs, and its seen mark is one less while the host says that
 * a failure is new to the owner. `ownerOf` then gives the same "needs you"
 * as the host. The host reasons "host" and "offer" come from tables of the
 * host, not from the wire, so they give no seen mark (spec 5.10).
 */
export function hostSummary(
  row: ThreadRow,
  run: RunRecord,
  pull: PullState | undefined,
): HostSummary {
  const seq = Math.max(1, row.runs)
  const lastAt = msOf(run.endedAt) ?? msOf(run.startedAt) ?? msOf(run.createdAt)
  const state = hostState(run.state)
  const since =
    state === "waiting" && row.need?.kind === "answer"
      ? msOf(row.need.since)
      : state === "running"
        ? (msOf(run.startedAt) ?? msOf(run.createdAt))
        : lastAt
  const place =
    row.where.kind === "repository"
      ? {
          repository: row.where.repository,
          ...(row.where.branch === null ? {} : { branch: row.where.branch }),
        }
      : {}
  return {
    id: row.chain,
    runner: HOST_RUNNER,
    ...(row.title === "" ? {} : { title: row.title }),
    state,
    needsYou: row.needsYou,
    place,
    provider: HOST_PROVIDER,
    model: run.model ?? "",
    firstAt: null,
    lastAt,
    seq,
    archived: false,
    ...(row.pullRequest === null
      ? {}
      : { pullRequests: [pullView(row.pullRequest, pull)] }),
    seenSeq: row.need?.kind === "failed" ? seq - 1 : seq,
    ...(since === null ? {} : { stateSince: since }),
    snoozedUntil: msOf(row.snoozedUntil),
  }
}

/**
 * The host threads of the list: each one that needs the owner, works or is
 * snoozed, then the newest settled ones, each thread once. The state of a
 * pull request is the stored one: the list reads GitHub never, so a list
 * stream that reads again at each change spends no rate limit.
 */
export async function readHostSummaries(db: Db): Promise<HostSummary[]> {
  const [sidebar, settled] = await Promise.all([
    sidebarThreads(db),
    listThreads(db, {
      sections: ["settled"],
      groupBy: "none",
      limit: HOST_SETTLED_LIMIT,
    }),
  ])
  const seen = new Set<string>()
  const rows = [...sidebar.open, ...settled.threads].filter((row) => {
    if (seen.has(row.chain)) return false
    seen.add(row.chain)
    return true
  })
  if (rows.length === 0) return []
  const pulls = rows.flatMap((row) =>
    row.pullRequest === null ? [] : [row.pullRequest],
  )
  const [records, states] = await Promise.all([
    listRunsById(
      db,
      rows.map((row) => row.newest),
    ),
    readPullStates(db, pulls),
  ])
  const runs = new Map(records.map((record) => [record.id, record]))
  const stateOf = new Map(
    states.map((stored) => [pullKey(stored), stored.state]),
  )
  return rows.flatMap((row) => {
    const run = runs.get(row.newest)
    // A run that a delete removed after the list read.
    if (run === undefined) return []
    const pull =
      row.pullRequest === null
        ? undefined
        : stateOf.get(pullKey(row.pullRequest))
    return [hostSummary(row, run, pull)]
  })
}

/**
 * How often the feed counts a change with no signal, while a stream
 * listens. Some changes send no signal: a stored pull request state from
 * the poller, a snooze that ends, a run that a delete removed. So no read is
 * kept longer than this, and a stream sends such a change within this time.
 * A tick with no change sends no frame: a stream sends only what differs.
 */
export const HOST_REFRESH_MS = 15_000

export function createHostFeed(deps: {
  read: () => Promise<HostRead>
  /** Follows the changes of the host threads until the returned function runs. */
  follow: (changed: () => void) => () => void
  /** The tick of a change with no signal. HOST_REFRESH_MS by default. */
  refreshMs?: number
}): HostFeed {
  const refreshMs = deps.refreshMs ?? HOST_REFRESH_MS
  let version = 0
  let held: { version: number; read: Promise<HostRead> } | null = null
  const listeners = new Set<() => void>()
  let stop: (() => void) | null = null

  function changed() {
    version += 1
    for (const listener of listeners) listener()
  }

  return {
    get version() {
      return version
    },
    read() {
      // With no listener, no change counts, so a kept read could be old.
      if (stop === null) return deps.read()
      if (held?.version === version) return held.read
      const read = deps.read()
      const kept = { version, read }
      held = kept
      // A failed read is not kept: the next reader reads again.
      read.catch(() => {
        if (held === kept) held = null
      })
      return read
    },
    onChange(listener) {
      listeners.add(listener)
      if (stop === null) {
        const unfollow = deps.follow(changed)
        const tick = setInterval(changed, refreshMs)
        stop = () => {
          clearInterval(tick)
          unfollow()
        }
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0 || stop === null) return
        stop()
        stop = null
        held = null
      }
    },
  }
}
