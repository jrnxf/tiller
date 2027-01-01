// The thread list of the app: one store that every list reads (the thin
// sidebar, the full list, the filter, the palette, the Dock and the menu bar
// item, and the phone later). It follows each source, joins their lists,
// and holds the local marks. A screen reads `snapshot()` and listens with
// `subscribe()`, so React can use it through `useSyncExternalStore`. No DOM
// and no `EventSource` (desktop shell rule 5).
import { nextTask } from "../next-task"
import { sleep } from "../sleep"
import { isGoneStatus } from "../status"
import { repositoryLabel } from "../thread-turns"
import { bandOf, type Band } from "./band"
import {
  folderNames,
  groupByPlace,
  namedPlace,
  type ThreadGroup,
} from "./groups"
import { archivedThreads, isVisible, joinLists, type ListThread } from "./join"
import { listStream, pageRows } from "./list-stream"
import {
  freshMarks,
  readMarks,
  withoutSnooze,
  withSeen,
  writeMarks,
  type LocalMarks,
  type StoragePort,
} from "./marks"
import {
  countsOf,
  needsYouSet,
  seenSeqOf,
  type ThreadCounts,
} from "./needs-you"
import { runnerSourceOf } from "./runner-state"
import {
  initialSourceState,
  type SourceConfig,
  type SourceState,
} from "./sources"
import {
  createTailStreams,
  planTails,
  TAIL_CAP,
  type TailTarget,
} from "./tails"
import {
  listFrames,
  readInfo,
  readThreads,
  searchLog,
  sendRowCommand,
  SourceError,
  versionProblem,
  versionUpdate,
  writeSeen,
  type Fetch,
  type RowCommand,
} from "./wire"

import type { SearchHit, SeenBody, SourceInfo } from "../../protocol"
import type { OpenCard } from "../open-card"
import type { ThreadRow } from "./gaps"

export type ThreadListSnapshot = {
  sources: readonly SourceState[]
  /** The id of the runner of this Mac, or null with no runner. */
  ownRunner: string | null
  /**
   * Each thread of the sources once, ended ones too. The list leaves out
   * archived threads (protocol 5.21): an archived one is here only from a
   * command that archives it until the frame of the source drops it.
   */
  all: readonly ListThread[]
  /** The threads of the list: not archived, not `ended`, newest first. */
  threads: readonly ListThread[]
  groups: readonly ThreadGroup[]
  /**
   * The names of the project folders that share their last part (`folderNames`).
   * The places of the threads here hold them already.
   */
  folderNames: ReadonlyMap<string, string>
  /** The ids of the threads that need you. */
  needsYou: ReadonlySet<string>
  counts: ThreadCounts
  marks: LocalMarks
  /** The open card of each thread with a tail stream (spec 5.10). */
  openCards: ReadonlyMap<string, OpenCard>
  /**
   * The archived threads of the protocol sources, newest first, while the
   * Archived view follows them (`followArchived`, protocol 5.21). Empty
   * when no view follows them.
   */
  archived: readonly ListThread[]
  /**
   * A protocol source gave archived threads since the Archived view opened,
   * or each one gave its list. A source that does not answer counts too, when
   * another one gave its list.
   */
  archivedLoaded: boolean
  /**
   * The rows leave their skeleton: a source gave rows, or each source
   * settled (it gave its whole list once, it retries, or it refused the
   * app). A source that is silent never holds back the rows of another one.
   * `sources` has the state of each one.
   */
  loaded: boolean
  /** The time of the snapshot, in ms. */
  now: number
}

export type ThreadListOptions = {
  sources: readonly SourceConfig[]
  storage: StoragePort
  fetch?: Fetch
  now?: () => number
  /**
   * The list of a source as this device kept it, or null. The rows show at
   * once, and the list of the source takes their place.
   */
  seed?: (config: SourceConfig) => Promise<ListSeed | null>
  /**
   * A source said that a thread is deleted. A thread that only left the list
   * can be archived, and a machine that is off says nothing.
   */
  onDeleted?: (thread: string) => void
}

/**
 * A new try will not change this refusal. A proxy before a runner can answer a
 * plain 401 while the runner is off, so that one is no refusal of the runner.
 */
const isFinal = (error: SourceError): boolean =>
  error.isVersion ||
  (isGoneStatus(error.status) &&
    (error.status !== 401 || error.isSigninRequired))

/** The info and the rows of a source that the device kept. */
export type ListSeed = { info: SourceInfo; rows: readonly ThreadRow[] }

export type ThreadList = {
  /** Follows each source until the signal aborts. */
  start(signal: AbortSignal): Promise<void>
  /**
   * Changes the sources while the list runs, as when the owner adds or
   * removes a machine. A source that leaves stops its follow, and its rows leave.
   * A new source starts its follow when the list runs. A source whose config
   * is the same keeps its stream.
   */
  setSources(sources: readonly SourceConfig[]): void
  snapshot(): ThreadListSnapshot
  /**
   * When the list stream of a source last gave a byte, in ms, or null. While
   * the source is `open`, the list was in step then. No listener runs for it.
   */
  heardAt(source: string): number | null
  subscribe(listener: () => void): () => void
  /**
   * Follows the archived threads of each protocol source
   * (`archived=only`, protocol 5.21) into `archived` of the snapshot,
   * until the stop that it returns runs. The Archived view calls it while
   * it is open. The host API has no archive.
   */
  followArchived(): () => void
  /**
   * The end of a thread is in view of a window in front, and it is not known
   * that its owner is there: the lists show the thread as seen, and no mark
   * goes to its source. Gives the `seq` in view, or null with no such thread.
   */
  look(thread: string): number | null
  /**
   * Tells the source that the owner made no input since `seq` came, so the
   * push of the thread waits for the mark (`quiet` of protocol 5.16).
   */
  holdPush(
    thread: string,
    seq: number,
    quiet: NonNullable<SeenBody["quiet"]>,
  ): Promise<void>
  /**
   * The owner saw the end of a thread: its local seen mark moves to its
   * last `seq`, or to the `seq` that they saw, at once. A source with the seen path gets `PUT
   * /v1/threads/:thread/seen` too, at most once each 2s for each thread
   * (protocol 5.16), and not when its own mark is that high already.
   */
  markSeen(thread: string, seq?: number): Promise<void>
  /** Snoozes a thread with its children until a time in ms. */
  snooze(thread: string, until: number): Promise<void>
  /** Ends the snooze of a thread now ("Wake now"). */
  wake(thread: string): Promise<void>
  /**
   * The open cards of the threads that the page follows with a stream of
   * its own, by id. They win over the card of a tail stream.
   */
  setOpenCards(cards: ReadonlyMap<string, OpenCard>): void
  /**
   * The thread that the page follows, or null. Its stream counts in the
   * cap of the tail streams of its source, and it gets no tail stream
   * (spec 5.10).
   */
  setOpenThread(thread: string | null): void
  /**
   * The ids of the rows in view. A row in view gets its tail stream first,
   * and the oldest stream out of view closes (spec 5.10).
   */
  setInView(ids: readonly string[]): void
  /** The ids of the threads with an open tail stream. */
  tails(): ReadonlySet<string>
  /** Names a thread: `thread.update` with `title`. */
  rename(thread: string, title: string): Promise<void>
  /**
   * Archives a thread, or brings it back with false: `thread.update` with
   * `archived`.
   */
  archive(thread: string, archived: boolean): Promise<void>
  /** Deletes a thread: `thread.delete`. */
  remove(thread: string): Promise<void>
  /**
   * Searches the messages and the archived threads of each protocol source
   * (`GET /v1/search`, protocol 5.22). Null when no source serves the path:
   * the palette then searches only the summaries. A source that fails is
   * `silent`. `onPart` gets what the sources gave so far, at each answer
   * before the last one, so a slow machine does not hold the others.
   */
  searchLog(
    q: string,
    signal: AbortSignal,
    onPart?: (part: LogSearch) => void,
  ): Promise<LogSearch | null>
  /**
   * Settles a thread with its children (thread sections spec 4.2):
   * `thread.settle`. The row moves at once, and goes back on a refusal.
   */
  settle(thread: string): Promise<void>
  /** Takes a settled thread back to the top of the active list. */
  unsettle(thread: string): Promise<void>
}

/** A hit of the log search, with the key of the source that gave it. */
export type LogHit = SearchHit & { source: string }

/**
 * The log search of the protocol sources (protocol 5.22): the hits of each
 * source in the order of the answers, each thread once. `more` is true when
 * a source has more than it gave. `archived` holds the archived threads that
 * the words find, or that a hit names: the list has none of them. `silent`
 * holds the keys of the sources that failed, or that took too long: what they
 * have is not known.
 */
export type LogSearch = {
  hits: LogHit[]
  more: boolean
  archived: ListThread[]
  silent: string[]
}

/** The band of a row of a snapshot, at a time. */
export function bandIn(
  snapshot: ThreadListSnapshot,
  thread: ListThread,
  now: number = snapshot.now,
): Band {
  const { summary } = thread
  return bandOf({
    summary,
    seenSeq: seenSeqOf(summary, snapshot.marks),
    openCard: snapshot.openCards.get(summary.id) ?? null,
    now,
  })
}

/** The least time between two seen writes of a thread to its source (protocol 5.16). */
export const SEEN_WRITE_MS = 2000

/**
 * The least time between two writes of the local seen marks to the storage
 * port. An open thread that streams moves its mark at each entry, and each
 * write reads, parses and writes the mark of every thread that the device
 * has seen.
 */
export const MARKS_SAVE_MS = 1000

const FIRST_RETRY_MS = 1000
/**
 * The runner of this Mac is a local socket: a try costs nothing, and the
 * list must come back soon after the runner does (spec 5.5).
 */
const MAX_RETRY_MS = 2000

/**
 * The most time of a read of the info. A machine that lost its power takes a
 * request and never answers, and its rows must not stay a skeleton for that.
 */
const INFO_MS = 10_000
/** The same for the list, which can be long. */
const LIST_MS = 30_000
/** A source that does not answer a search in this time is silent. */
const SEARCH_MS = 5000

const within = (ms: number, signal: AbortSignal) =>
  AbortSignal.any([signal, AbortSignal.timeout(ms)])

/**
 * A source gave its list once, or failed once: it holds no skeleton. A
 * runner that starts before its first answer holds the skeleton (spec 5.5).
 */
function isSettled(state: SourceState): boolean {
  if (state.loaded || state.connection === "refused") return true
  if (state.connection !== "retrying") return false
  return state.answered || state.reason !== "starting"
}

/** The side that must update, from the code of a version refusal. */
function updateOfCode(code: string): "app" | "source" {
  // A bad version header is the fault of the app, not of the runner.
  return code === "version_app" || code === "version_header" ? "app" : "source"
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The first time after `now` at which a snooze or a limit ends, or null. At
 * the reset of a limit, its case of the owner label ends (spec 5.8).
 */
function nextWakeAt(all: readonly ListThread[], now: number): number | null {
  const ends = [
    ...all.map((thread) => thread.summary.snooze?.until ?? null),
    ...all.map((thread) => {
      const at = thread.summary.limit?.resetsAt
      return at == null ? null : at * 1000
    }),
  ].filter((at): at is number => at !== null && at > now)
  return ends.length === 0 ? null : Math.min(...ends)
}

/** The rows of a source. An added machine speaks only for its own. */
function rowsOf(
  { key, runner }: SourceConfig,
  held: ReadonlyMap<string, ReadonlyMap<string, ThreadRow>>,
): ThreadRow[] {
  const rows = [...(held.get(key)?.values() ?? [])]
  return runner === undefined
    ? rows
    : rows.filter((row) => row.runner === runner)
}

export function createThreadList(options: ThreadListOptions): ThreadList {
  const fetch: Fetch =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const now = options.now ?? (() => Date.now())
  const { storage } = options

  const states = new Map<string, SourceState>()
  const lists = new Map<string, Map<string, ThreadRow>>()
  const heard = new Map<string, number>()
  /** The sources of now, in their order. */
  let configs: readonly SourceConfig[] = options.sources
  /** Adds the state and the rows of a source that is new to the list. */
  function addSource(config: SourceConfig) {
    states.set(config.key, initialSourceState(config))
    lists.set(config.key, new Map())
  }
  for (const config of configs) addSource(config)
  let marks = readMarks(storage)
  /** What was in view with no input since (`LocalMarks.looked`). */
  let looked: Readonly<Record<string, number>> = {}
  /** The marks that a snapshot shows: a new object only when one changed. */
  let shown: { marks: LocalMarks; looked: typeof looked; both: LocalMarks } = {
    marks,
    looked,
    both: marks,
  }

  function shownMarks(): LocalMarks {
    if (shown.marks !== marks || shown.looked !== looked) {
      const none = Object.keys(looked).length === 0
      shown = { marks, looked, both: none ? marks : { ...marks, looked } }
    }
    return shown.both
  }
  /** The cards that the page reports for the threads it follows. */
  let pageCards: ReadonlyMap<string, OpenCard> = new Map()
  /**
   * The last card of a thread that moves from its tail stream to its page
   * stream, or back: the row keeps it until the new stream gives its own,
   * so it does not flash the label of its summary.
   */
  const heldCards = new Map<string, OpenCard>()
  let openThread: string | null = null
  let inView: ReadonlySet<string> = new Set()
  /** The tail streams follow only while the list runs. */
  let running = false
  let tailPlan: ReadonlySet<string> = new Set()
  const tailStreams = createTailStreams({ fetch, onChange: () => changed() })
  const listeners = new Set<() => void>()
  let cached: ThreadListSnapshot | null = null
  let wakeTimer: ReturnType<typeof setTimeout> | null = null
  /** The archived threads of each protocol source, while a view follows. */
  const archivedLists = new Map<string, Map<string, ThreadRow>>()
  /** The protocol sources whose archived list settled. */
  const archivedSettled = new Set<string>()
  /** How many Archived views follow, and the stop of their follow. */
  let archivedViews = 0
  let archivedFollow: AbortController | null = null
  /** The stop of the archived follow of each protocol source. */
  const archivedFollows = new Map<string, AbortController>()
  /** The signal of the running list, and the stop of each follow. */
  let listSignal: AbortSignal | null = null
  const follows = new Map<string, AbortController>()

  /**
   * The rows of the last snapshot, by thread id. A row whose source, place
   * and summary did not change keeps its object, so a screen that compares
   * rows draws again only the row that changed.
   */
  let heldRows: ReadonlyMap<string, ListThread> = new Map()
  function keepRows(rows: readonly ListThread[]): ListThread[] {
    const next = new Map<string, ListThread>()
    const kept = rows.map((row) => {
      const held = heldRows.get(row.summary.id)
      const same =
        held !== undefined &&
        held.summary === row.summary &&
        held.source === row.source &&
        held.place === row.place
      const keep = same ? held : row
      next.set(row.summary.id, keep)
      return keep
    })
    heldRows = next
    return kept
  }

  /** The rows with a name on their place, by the row that they come from. */
  const namedRows = new WeakMap<ListThread, ListThread>()
  function nameRows(
    rows: readonly ListThread[],
    names: ReadonlyMap<string, string>,
  ): readonly ListThread[] {
    if (names.size === 0) return rows
    return rows.map((row) => {
      const place = namedPlace(row.summary.place, names)
      if (place.name === undefined) return row
      const held = namedRows.get(row)
      if (repositoryLabel(held?.summary.place) === place.name) {
        return held ?? row
      }
      const named = { ...row, summary: { ...row.summary, place } }
      namedRows.set(row, named)
      return named
    })
  }

  /** The id of the runner of this Mac, or null. */
  function ownRunnerId(): string | null {
    const sources = [...states.values()]
    return runnerSourceOf({ sources })?.info?.id ?? null
  }

  function build(): ThreadListSnapshot {
    const at = now()
    const sources = [...states.values()]
    const ownRunner = ownRunnerId()
    const joined = joinLists(
      sources.map((state) => ({
        source: state.config.key,
        summaries: rowsOf(state.config, lists),
      })),
      ownRunner,
    )
    const rows = keepRows(joined)
    const names = folderNames(
      rows.filter(isVisible).map((row) => row.summary.place),
    )
    const all = nameRows(rows, names)
    const threads = all.filter(isVisible)
    const archivedRows = archivedThreads(
      joinLists(
        configs.map((config) => ({
          source: config.key,
          summaries: rowsOf(config, archivedLists),
        })),
        ownRunner,
      ),
    )
    // The Archived view shows the two lists as one. An archived thread gives no
    // other project a longer name.
    const archived = nameRows(
      archivedRows,
      archivedRows.length === 0
        ? names
        : folderNames(
            [...threads, ...archivedRows].map((row) => row.summary.place),
          ),
    )
    const openCards = new Map([
      ...heldCards,
      ...tailStreams.cards(),
      ...pageCards,
    ])
    const marksNow = shownMarks()
    const needsYou = needsYouSet(threads, {
      marks: marksNow,
      openCards,
      now: at,
    })
    return {
      sources,
      ownRunner,
      all,
      threads,
      groups: groupByPlace(threads),
      folderNames: names,
      needsYou,
      counts: countsOf(threads, { needsYou, now: at }),
      marks: marksNow,
      openCards,
      archived,
      archivedLoaded:
        archived.length > 0 ||
        (archivedSettled.size > 0 &&
          sources.every(
            (state) =>
              state.config.runner !== undefined ||
              archivedSettled.has(state.config.key) ||
              state.connection === "retrying" ||
              state.connection === "refused",
          )) ||
        configs.length === 0,
      // An added machine can take long to connect, so it holds no skeleton.
      loaded:
        threads.length > 0 ||
        sources.every(
          (state) => state.config.runner !== undefined || isSettled(state),
        ),
      now: at,
    }
  }

  function snapshot(): ThreadListSnapshot {
    cached ??= build()
    return cached
  }

  /**
   * A snooze or a limit that ends changes the set with no frame: wake the
   * list then.
   */
  function armWake(snap: ThreadListSnapshot) {
    if (wakeTimer !== null) clearTimeout(wakeTimer)
    wakeTimer = null
    const at = nextWakeAt(snap.all, snap.now)
    if (at === null || listeners.size === 0) return
    // A timer can fire late: its delay may not count the time that the
    // computer sleeps. So the timer checks the time at least once a second,
    // and wakes the list only once `at` passed.
    const check = () => {
      const left = at - now()
      if (left < 0) changed()
      else wakeTimer = setTimeout(check, Math.min(left + 1, 1000))
    }
    wakeTimer = setTimeout(check, Math.min(Math.max(0, at - now()) + 1, 1000))
  }

  /**
   * The source of a thread: the source of its joined row, so the pick does
   * not hang on the order of the sources. Else the first source with a row
   * of it (an archived one too).
   */
  function sourceOf(thread: string): string | null {
    const snap = snapshot()
    const joined =
      snap.all.find((item) => item.summary.id === thread) ??
      snap.archived.find((item) => item.summary.id === thread)
    if (joined !== undefined) return joined.source
    for (const [source, rows] of lists) {
      if (rows.has(thread)) return source
    }
    for (const [source, rows] of archivedLists) {
      if (rows.has(thread)) return source
    }
    return null
  }

  /** True when a row of the thread has the state `waiting`. */
  function waits(thread: string): boolean {
    for (const rows of lists.values()) {
      if (rows.get(thread)?.state === "waiting") return true
    }
    return false
  }

  /**
   * Keeps a held card only while its thread waits, its new stream has no
   * card yet, and it is the open thread or has a tail stream.
   */
  function pruneHeld(): boolean {
    const before = heldCards.size
    const tailCards = tailStreams.cards()
    for (const id of heldCards.keys()) {
      const follows = id === openThread || tailPlan.has(id)
      if (!follows || !waits(id) || tailCards.has(id) || pageCards.has(id)) {
        heldCards.delete(id)
      }
    }
    return heldCards.size !== before
  }

  /**
   * Opens and closes the tail streams by the plan of spec 5.10: each
   * thread in the state `waiting`, at most 5 for each source with the open
   * thread.
   */
  let syncing = false
  let syncAgain = false
  function syncTails(): boolean {
    if (!running) return false
    if (syncing) {
      syncAgain = true
      return false
    }
    syncing = true
    let held = false
    try {
      do {
        syncAgain = false
        const snap = snapshot()
        const protocol = snap.sources
        const bases = new Map(
          protocol.map((state) => [state.config.key, state.config.baseUrl]),
        )
        // The list stream of the Archived view takes one more place.
        const archivedPlace = archivedViews > 0 ? 1 : 0
        const caps = new Map(
          protocol.map((state) => [
            state.config.key,
            (state.config.tailCap ?? TAIL_CAP) - archivedPlace,
          ]),
        )
        const candidates = snap.threads.filter((thread) =>
          bases.has(thread.source),
        )
        const openSource =
          openThread === null
            ? null
            : { id: openThread, source: sourceOf(openThread) }
        const plan = planTails({
          threads: candidates.map((thread) => ({
            id: thread.summary.id,
            source: thread.source,
            state: thread.summary.state,
            lastAt: thread.summary.lastAt,
            seq: thread.summary.seq,
          })),
          open: openSource,
          inView,
          caps,
        })
        tailPlan = plan
        const targets: TailTarget[] = []
        for (const thread of candidates) {
          const base = bases.get(thread.source)
          if (plan.has(thread.summary.id) && base !== undefined) {
            targets.push({ id: thread.summary.id, base })
          }
        }
        // The open thread leaves its tail stream: its row keeps the card
        // until the page gives its own.
        const tailCards = tailStreams.cards()
        const closing =
          openThread === null ? undefined : tailCards.get(openThread)
        if (
          openThread !== null &&
          closing !== undefined &&
          !plan.has(openThread) &&
          !pageCards.has(openThread)
        ) {
          heldCards.set(openThread, closing)
          held = true
        }
        tailStreams.sync(targets)
        if (pruneHeld()) held = true
      } while (syncAgain)
    } finally {
      syncing = false
    }
    // The snapshot of the plan has the held cards of before.
    if (held) cached = null
    return held
  }

  /** A paint of the live frames waits for its task (`changedSoon`). */
  let paintSoon = false

  /**
   * Paints once for each live frame that waits now. A paint draws the whole
   * list, so a paint of each frame kept a list of thousands busy and behind
   * its stream while several threads ran. The snapshot is fresh at once.
   */
  function changedSoon() {
    cached = null
    if (paintSoon) return
    paintSoon = true
    nextTask(() => {
      if (paintSoon) changed()
    })
  }

  function changed() {
    paintSoon = false
    cached = null
    syncTails()
    syncSeen()
    if (listeners.size === 0) return
    armWake(snapshot())
    for (const listener of listeners) listener()
  }

  function setState(key: string, patch: Partial<SourceState>) {
    const state = states.get(key)
    if (state !== undefined) states.set(key, { ...state, ...patch })
  }

  function listOf(key: string): Map<string, ThreadRow> {
    let list = lists.get(key)
    if (list === undefined) {
      list = new Map()
      lists.set(key, list)
    }
    return list
  }

  /**
   * The source of a thread in the joined list or the archived list, and
   * its row there.
   */
  function find(
    thread: string,
  ): { list: ListThread; config: SourceConfig } | null {
    const snap = snapshot()
    const list =
      snap.all.find((item) => item.summary.id === thread) ??
      snap.archived.find((item) => item.summary.id === thread)
    const config =
      list === undefined ? undefined : states.get(list.source)?.config
    return list === undefined || config === undefined ? null : { list, config }
  }

  /**
   * The seen writes to a source, by thread: when the last one went, and the
   * timer of the write that waits for the 2s to pass.
   */
  const seenWrites = new Map<
    string,
    { at: number; timer: ReturnType<typeof setTimeout> | null }
  >()

  /**
   * The local mark that a source will not take, by thread: it refused it
   * with a 4xx, or kept a smaller mark (the mark is past its last entry).
   * No write goes again until the local mark changes. A 5xx or a failed
   * request goes again behind the 2s.
   */
  const seenRefused = new Map<string, number>()

  /**
   * Writes the local seen mark of a thread to its source: the mark that the
   * owner saw, not the last `seq` now, as a write that waits goes out after
   * the owner may have left. The source keeps the larger mark.
   */
  async function writeSourceSeen(thread: string): Promise<void> {
    const found = find(thread)
    if (found === null) return
    if (found.config.seenPath !== true) return
    const seq = marks.seen[thread] ?? 0
    if ((found.list.summary.seenSeq ?? 0) >= seq) return
    if (seenRefused.get(thread) === seq) return
    const held = seenWrites.get(thread)
    const wait = held === undefined ? 0 : held.at + SEEN_WRITE_MS - now()
    if (held !== undefined && wait > 0) {
      held.timer ??= setTimeout(() => {
        held.timer = null
        if (running) void writeSourceSeen(thread).catch(() => undefined)
      }, wait)
      return
    }
    if (held !== undefined && held.timer !== null) clearTimeout(held.timer)
    seenWrites.set(thread, { at: now(), timer: null })
    try {
      const kept = await writeSeen(fetch, found.config.baseUrl, thread, seq)
      if (kept !== null && kept < seq) seenRefused.set(thread, seq)
    } catch (error) {
      const status = error instanceof SourceError ? error.status : 0
      if (status >= 400 && status < 500) seenRefused.set(thread, seq)
      throw error
    }
  }

  /**
   * Writes each local seen mark that is larger than the mark of its source,
   * at each change of the list, behind the same 2s for each thread. So a
   * write that waited when the window closed goes out at the next load, a
   * failed write goes again, and a local mark of before the seen path
   * reaches the source once (protocol 5.16).
   */
  function syncSeen() {
    if (!running) return
    const snap = snapshot()
    for (const row of snap.all) {
      const id = row.summary.id
      const seq = marks.seen[id] ?? 0
      if (seq <= (row.summary.seenSeq ?? 0)) continue
      if (seenRefused.get(id) === seq) continue
      if (states.get(row.source)?.config.seenPath !== true) continue
      void writeSourceSeen(id).catch(() => undefined)
    }
  }

  function patchRow(key: string, thread: string, patch: Partial<ThreadRow>) {
    for (const list of [listOf(key), archivedLists.get(key)]) {
      const row = list?.get(thread)
      if (row !== undefined) list?.set(thread, { ...row, ...patch })
    }
  }

  /**
   * Sends a command that moves a thread and its children to another section
   * (thread sections spec 4.9). The rows change before the receipt, and a
   * refusal puts back each row that no frame changed since.
   */
  async function sendPlace(
    thread: string,
    command: RowCommand,
    change: (row: ThreadRow) => ThreadRow,
  ) {
    const found = find(thread)
    if (found === null) return
    const undo: (() => void)[] = []
    for (const rows of [
      listOf(found.config.key),
      archivedLists.get(found.config.key),
    ]) {
      for (const [id, row] of rows ?? []) {
        if (id !== thread && (row.parent !== thread || row.archived)) continue
        const moved = change(row)
        rows?.set(id, moved)
        undo.push(() => {
          if (rows?.get(id) === moved) rows.set(id, row)
        })
      }
    }
    changed()
    try {
      await sendRowCommand(fetch, found.config.baseUrl, thread, command)
    } catch (error) {
      for (const back of undo) back()
      changed()
      throw error
    }
  }

  /**
   * Changes the marks, on top of those in the port: another window may
   * have written them since this one read them.
   */
  function saveMarks(change: (base: LocalMarks) => LocalMarks) {
    const unsaved = marksUnsaved
    marksUnsaved = false
    const base = freshMarks(storage, marks)
    const next = change(base)
    if (next !== base || unsaved) writeMarks(storage, next)
    if (sameMarks(next, marks)) return
    marks = next
    changed()
  }

  /**
   * The seen marks that moved in memory since the last write to the port,
   * and the timer of the next write.
   */
  let marksUnsaved = false
  let marksTimer: ReturnType<typeof setTimeout> | null = null
  /**
   * The seen object that only the marks of now hold, as a move in memory
   * copied it. The next moves set their key in it: a copy for each entry
   * cost as much as the marks of every thread that the device has seen.
   * A snapshot reads it at once, so no one keeps an old value of it.
   */
  let ownSeen: Record<string, number> | null = null

  /**
   * Moves the local seen mark of a thread. The first move writes the port at
   * once. The moves of the next `MARKS_SAVE_MS` change the marks in memory
   * only, and one write at the end of it takes them all.
   */
  function saveSeen(thread: string, seq: number) {
    if (marksTimer === null) {
      saveMarks((base) => withSeen(base, thread, seq))
      marksTimer = setTimeout(saveUnsaved, MARKS_SAVE_MS)
      return
    }
    if ((marks.seen[thread] ?? 0) >= seq) return
    if (ownSeen !== marks.seen) ownSeen = { ...marks.seen }
    ownSeen[thread] = seq
    marks = { ...marks, seen: ownSeen }
    marksUnsaved = true
    changed()
  }

  function saveUnsaved() {
    marksTimer = null
    if (!marksUnsaved) return
    saveMarks((base) => base)
    marksTimer = setTimeout(saveUnsaved, MARKS_SAVE_MS)
  }

  /** Writes the moves that wait, as the page hides or the list stops. */
  function flushMarks() {
    if (marksTimer !== null) clearTimeout(marksTimer)
    marksTimer = null
    if (marksUnsaved) saveMarks((base) => base)
  }

  /** The snoozes of this device that the list sent to their runner. */
  const movedSnoozes = new Set<string>()

  /**
   * Moves the snoozes that an older app kept on this device to the runner of
   * a source, once each (thread sections spec 4.8). The local one goes after
   * the receipt, so a machine that does not answer waits for the next start.
   */
  async function moveSnoozes({ key, baseUrl }: SourceConfig) {
    for (const [thread, { until }] of Object.entries(marks.snoozes)) {
      if (movedSnoozes.has(thread) || !listOf(key).has(thread)) continue
      movedSnoozes.add(thread)
      try {
        if (until > now()) {
          await sendRowCommand(fetch, baseUrl, thread, {
            type: "thread.snooze",
            until,
          })
        }
        saveMarks((base) => withoutSnooze(base, thread))
      } catch {
        // It stays on this device until the next start.
      }
    }
  }

  /** Shows the kept list of a source until the source gives its own. */
  async function showSeed(config: SourceConfig, signal: AbortSignal) {
    const seed = await options.seed?.(config).catch(() => null)
    const state = states.get(config.key)
    if (seed == null || signal.aborted || state === undefined) return
    if (state.loaded || state.connection === "refused") return
    lists.set(config.key, pageRows(seed.rows, "exclude"))
    setState(config.key, {
      // The source answered this device before, so a source that is down now
      // went away. It does not start for the first time.
      answered: true,
      info: state.info ?? seed.info,
      loaded: true,
      saved: true,
    })
    changed()
  }

  /** Follows a source of the protocol: its info, its list and its stream. */
  async function follow(config: SourceConfig, signal: AbortSignal) {
    const { key, baseUrl: base } = config
    /** The source stopped answering: keep the time of the first failure. */
    const down = (reason: SourceState["reason"]) =>
      setState(key, {
        reason,
        downSince: states.get(key)?.downSince ?? now(),
      })
    // The default list leaves out archived threads (protocol 5.21).
    const stream = listStream("exclude", {
      get: () => listOf(key),
      set: (rows) => lists.set(key, rows),
    })
    void showSeed(config, signal)
    let delay = FIRST_RETRY_MS
    /** The count of info reads asked for: an older answer is dropped. */
    let infoAsked = 0
    /** A read of the info found a version problem: stop following. */
    let refused = false
    const automationsChanged = (version: string | null) =>
      setState(key, {
        automationVersion: version,
        automationChanges: (states.get(key)?.automationChanges ?? 0) + 1,
      })
    /** The info. Another machine that answers for this one is refused. */
    const infoOf = async (until: AbortSignal) => {
      const info = await readInfo(fetch, base, until)
      if (config.runner !== undefined && info.id !== config.runner) {
        throw new SourceError(
          410,
          "machine_replaced",
          "Another machine answers for this one.",
        )
      }
      return info
    }
    const refuse = (error: SourceError) => {
      setState(key, {
        connection: "refused",
        problem: error.message,
        update: error.isVersion ? updateOfCode(error.code) : null,
        signinRequired: error.isSigninRequired,
      })
      changed()
    }
    /** Reads the info again while the stream goes on. */
    const refreshInfo = () => {
      const ask = (infoAsked += 1)
      void infoOf(signal).then(
        (info) => {
          if (signal.aborted || ask !== infoAsked) return
          const problem = versionProblem(info)
          if (problem !== null) {
            refused = true
            setState(key, {
              info,
              connection: "refused",
              problem,
              update: versionUpdate(info),
            })
          } else {
            setState(key, { info })
          }
          changed()
        },
        (error: unknown) => {
          if (signal.aborted || ask !== infoAsked) return
          if (!(error instanceof SourceError)) return
          if (error.code !== "machine_replaced") return
          refused = true
          refuse(error)
        },
      )
    }
    while (!signal.aborted) {
      try {
        if (stream.cursor === null) {
          const info = await infoOf(within(INFO_MS, signal))
          // A source that left the list writes nothing more.
          if (signal.aborted) return
          const answer = { answered: true, reason: null, downSince: null }
          const problem = versionProblem(info)
          if (problem !== null) {
            setState(key, {
              ...answer,
              info,
              connection: "refused",
              problem,
              update: versionUpdate(info),
            })
            changed()
            return
          }
          setState(key, { ...answer, info, update: null })
          const page = await readThreads(
            fetch,
            base,
            "exclude",
            within(LIST_MS, signal),
          )
          if (signal.aborted) return
          lists.set(key, pageRows(page, "exclude"))
          setState(key, { loaded: true, saved: false })
          changed()
        }
        stream.connect()
        // Each frame before `live` catches up on what the app missed.
        let catchUp = true
        const frames = listFrames(
          fetch,
          base,
          stream.cursor,
          "exclude",
          signal,
          () => heard.set(key, now()),
        )
        for await (const frame of frames) {
          if (signal.aborted) return
          // The replay before `live` paints once, at its end.
          const paint = stream.apply(frame)
          switch (frame.type) {
            case "reset":
              catchUp = true
              break
            case "thread.gone":
              options.onDeleted?.(frame.thread)
              break
            case "info":
              // The stream goes on while the info is read again.
              refreshInfo()
              break
            case "automations":
              automationsChanged(frame.automations)
              break
            case "live":
              catchUp = false
              delay = FIRST_RETRY_MS
              // The runner sends an `info` frame to open streams only. A
              // change while this stream was down reaches no reader, so each
              // connect reads the info again.
              refreshInfo()
              automationsChanged(frame.automations)
              setState(key, {
                connection: "open",
                loaded: true,
                saved: false,
                problem: null,
                reason: null,
                downSince: null,
              })
              void moveSnoozes(config)
              break
          }
          if (refused) return
          // A change of the catch-up paints at `live`, with the others: a
          // paint of each one draws the whole list, so a list of thousands
          // fell minutes behind its stream. A cut stream paints at the retry.
          // A live change paints with the frames that came with it.
          if (paint && !catchUp) changedSoon()
        }
        if (signal.aborted) return
        // The stream ended: the source went away.
        down(null)
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof SourceError && isFinal(error)) {
          refuse(error)
          return
        }
        setState(key, { problem: messageOf(error) })
        down(error instanceof SourceError ? error.reason : null)
      }
      if (refused) return
      setState(key, { connection: "retrying" })
      changed()
      await sleep(delay, signal)
      delay = Math.min(delay * 2, MAX_RETRY_MS)
    }
  }

  /**
   * Follows the archived threads of a protocol source (`archived=only`,
   * protocol 5.21) until the signal aborts. It leaves the state of the
   * source to the follow of its list.
   */
  async function followArchived(config: SourceConfig, signal: AbortSignal) {
    const { key, baseUrl: base } = config
    const stream = listStream("only", {
      get: () => archivedOf(key),
      set: (rows) => archivedLists.set(key, rows),
    })
    let delay = FIRST_RETRY_MS
    while (!signal.aborted) {
      // As in `follow`, the catch-up before `live` paints once, at `live`,
      // or at the end of a cut stream.
      let catchUp = true
      try {
        if (stream.cursor === null) {
          const page = await readThreads(
            fetch,
            base,
            "only",
            within(LIST_MS, signal),
          )
          if (signal.aborted) return
          archivedLists.set(key, pageRows(page, "only"))
          archivedSettled.add(key)
          changed()
        }
        stream.connect()
        const frames = listFrames(fetch, base, stream.cursor, "only", signal)
        for await (const frame of frames) {
          if (signal.aborted) return
          if (frame.type === "reset") catchUp = true
          if (frame.type === "live") {
            catchUp = false
            delay = FIRST_RETRY_MS
          }
          if (stream.apply(frame) && !catchUp) changedSoon()
        }
        if (catchUp) changed()
      } catch (error) {
        if (signal.aborted) return
        if (catchUp) changed()
        // It stays unsettled: the view shows the line of the runner, not
        // "No archived threads.". The follow of the list shows a refusal.
        if (error instanceof SourceError && isFinal(error)) {
          return
        }
      }
      await sleep(delay, signal)
      delay = Math.min(delay * 2, MAX_RETRY_MS)
    }
  }

  function archivedOf(key: string): Map<string, ThreadRow> {
    let rows = archivedLists.get(key)
    if (rows === undefined) {
      rows = new Map()
      archivedLists.set(key, rows)
    }
    return rows
  }

  /** Follows the archived list of each source, while the list runs. */
  function startArchived() {
    if (!running || archivedFollow !== null) return
    archivedFollow = new AbortController()
    for (const config of configs) startArchivedSource(config)
  }

  /** Follows the archived list of one source, while a view follows. */
  function startArchivedSource(config: SourceConfig) {
    if (archivedFollow === null) return
    const stop = childOf(archivedFollow.signal)
    archivedFollows.set(config.key, stop)
    void followArchived(config, stop.signal)
  }

  function stopArchived() {
    archivedFollow?.abort()
    archivedFollow = null
    archivedFollows.clear()
    archivedLists.clear()
    archivedSettled.clear()
  }

  /** Follows one source until the list stops or the source leaves. */
  function startSource(config: SourceConfig): Promise<void> {
    if (listSignal === null || !running) return Promise.resolve()
    const stop = childOf(listSignal)
    follows.set(config.key, stop)
    return follow(config, stop.signal)
  }

  /** Stops a source that left the list, and drops all it held. */
  function dropSource(key: string) {
    follows.get(key)?.abort()
    follows.delete(key)
    archivedFollows.get(key)?.abort()
    archivedFollows.delete(key)
    states.delete(key)
    lists.delete(key)
    heard.delete(key)
    archivedLists.delete(key)
    archivedSettled.delete(key)
  }

  return {
    async start(signal) {
      running = true
      listSignal = signal
      // A window that closes keeps the seen marks that wait for their write.
      globalThis.addEventListener?.("pagehide", flushMarks)
      signal.addEventListener(
        "abort",
        () => {
          globalThis.removeEventListener?.("pagehide", flushMarks)
          flushMarks()
          if (wakeTimer !== null) clearTimeout(wakeTimer)
          wakeTimer = null
          for (const write of seenWrites.values()) {
            if (write.timer !== null) clearTimeout(write.timer)
          }
          seenWrites.clear()
          seenRefused.clear()
          running = false
          listSignal = null
          follows.clear()
          tailStreams.stop()
          stopArchived()
        },
        { once: true },
      )
      // A list that starts again (the phone came to the front) has no stream
      // yet, so a source that was open before connects again.
      for (const [key, { connection }] of states) {
        if (connection === "open") setState(key, { connection: "connecting" })
      }
      changed()
      // A view that opened before the start follows now.
      if (archivedViews > 0) startArchived()
      await Promise.all(configs.map((config) => startSource(config)))
    },

    setSources(next) {
      const byKey = new Map(next.map((config) => [config.key, config]))
      for (const [key, state] of states) {
        const config = byKey.get(key)
        if (config === undefined || !sameConfig(config, state.config)) {
          dropSource(key)
        }
      }
      for (const config of next) {
        if (states.has(config.key)) continue
        addSource(config)
        void startSource(config)
        startArchivedSource(config)
      }
      configs = next
      // The snapshot lists the sources in the order of the configs.
      const kept = new Map(states)
      states.clear()
      for (const config of next) {
        const state = kept.get(config.key)
        if (state !== undefined) states.set(config.key, state)
      }
      // The tail streams of a source that left close here.
      changed()
    },

    snapshot,
    heardAt: (source) => heard.get(source) ?? null,

    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) armWake(snapshot())
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && wakeTimer !== null) {
          clearTimeout(wakeTimer)
          wakeTimer = null
        }
      }
    },

    async searchLog(q, signal, onPart) {
      const seen = new Set<string>()
      const parts: LogSearch[] = []
      const silent: string[] = []
      let left = configs.length
      await Promise.all(
        configs.map(async (config) => {
          const answer = await searchLog(
            fetch,
            config.baseUrl,
            q,
            within(SEARCH_MS, signal),
          )
            // The others still show.
            .catch(() => {
              silent.push(config.key)
              return { hits: [], more: false, archived: [] }
            })
          left -= 1
          if (answer === null) return
          const last = parts.at(-1)
          const hits = answer.hits
            .filter((hit) => !seen.has(hit.thread))
            .map((hit) => ({ ...hit, source: config.key }))
          for (const hit of hits) seen.add(hit.thread)
          const found: LogSearch = {
            hits: [...(last?.hits ?? []), ...hits],
            more: last?.more === true || answer.more,
            // A thread lives on one runner: the first source keeps it.
            archived: joinLists(
              [
                ...(last?.archived ?? []).map((thread) => ({
                  source: thread.source,
                  summaries: [thread.summary],
                })),
                { source: config.key, summaries: answer.archived },
              ],
              ownRunnerId(),
            ),
            silent: [...silent],
          }
          parts.push(found)
          // A source with nothing says nothing: "No match." waits for the rest.
          if (left > 0 && hits.length + answer.archived.length > 0) {
            onPart?.(found)
          }
        }),
      )
      return parts.at(-1) ?? null
    },

    followArchived() {
      archivedViews += 1
      if (archivedViews === 1) {
        startArchived()
        changed()
      }
      let stopped = false
      return () => {
        if (stopped) return
        stopped = true
        archivedViews -= 1
        if (archivedViews > 0) return
        stopArchived()
        changed()
      }
    },

    look(thread) {
      const found = find(thread)
      if (found === null) return null
      const { seq } = found.list.summary
      if (seenSeqOf(found.list.summary, shownMarks()) < seq) {
        looked = { ...looked, [thread]: seq }
        changed()
      }
      return seq
    },

    async holdPush(thread, seq, quiet) {
      const found = find(thread)
      if (found === null || found.config.seenPath !== true) return
      if ((found.list.summary.seenSeq ?? 0) >= seq) return
      await writeSeen(fetch, found.config.baseUrl, thread, seq, quiet)
    },

    async markSeen(thread, upTo) {
      const found = find(thread)
      if (found === null) return
      // The last `seq` of the list, not the last entry that the view drew.
      // The list frame can come a moment before the entry, so the mark can
      // pass an entry by that moment. The view draws it at once after.
      const seq = upTo ?? found.list.summary.seq
      if ((looked[thread] ?? Infinity) <= seq) {
        const { [thread]: _seen, ...others } = looked
        looked = others
      }
      saveSeen(thread, seq)
      // A mark that moved went out from `changed` already: this call only
      // waits behind the same 2s.
      await writeSourceSeen(thread)
    },

    snooze: (thread, until) =>
      sendPlace(
        thread,
        { type: "thread.snooze", until },
        ({ settled: _was, ...row }) => ({
          ...row,
          snooze: { until, at: now() },
        }),
      ),

    wake: (thread) =>
      sendPlace(
        thread,
        { type: "thread.snooze", until: null },
        ({ snooze: _was, ...row }) => ({ ...row, returnedAt: now() }),
      ),

    setOpenCards(cards) {
      // A page that leaves a thread that still waits: its row keeps the
      // card until the tail stream gives its own.
      for (const [id, card] of pageCards) {
        if (!cards.has(id) && waits(id)) heldCards.set(id, card)
      }
      pageCards = cards
      changed()
    },

    setOpenThread(thread) {
      if (thread === openThread) return
      openThread = thread
      // Only the streams change, unless a row keeps or drops a held card.
      if (syncTails()) changed()
    },

    setInView(ids) {
      const next = new Set(ids)
      if (
        next.size === inView.size &&
        [...next].every((id) => inView.has(id))
      ) {
        return
      }
      inView = next
      if (syncTails()) changed()
    },

    tails: () => tailPlan,

    async rename(thread, title) {
      const found = find(thread)
      if (found === null) return
      await sendRowCommand(fetch, found.config.baseUrl, thread, {
        type: "thread.update",
        title,
      })
      patchRow(found.config.key, thread, { title })
      changed()
    },

    async archive(thread, archived) {
      const found = find(thread)
      if (found === null) return
      await sendRowCommand(fetch, found.config.baseUrl, thread, {
        type: "thread.update",
        archived,
      })
      // The row moves now: an archived row hides in the list, and a row out
      // of the archive leaves the Archived view and comes back to the list.
      // The frames of the sources then hold the same (protocol 5.21).
      const { key } = found.config
      patchRow(key, thread, { archived })
      const row = archivedLists.get(key)?.get(thread)
      if (!archived && row !== undefined && !listOf(key).has(thread)) {
        listOf(key).set(thread, row)
      }
      changed()
    },

    async remove(thread) {
      const found = find(thread)
      if (found === null) return
      await sendRowCommand(fetch, found.config.baseUrl, thread, {
        type: "thread.delete",
      })
      // The row goes now, before the frame of the source.
      listOf(found.config.key).delete(thread)
      archivedLists.get(found.config.key)?.delete(thread)
      changed()
    },

    settle: (thread) =>
      sendPlace(
        thread,
        { type: "thread.settle", settled: true },
        ({ settled: _was, returnedAt: _back, snooze: _held, ...row }) => ({
          ...row,
          settled: { at: now(), seq: row.newsSeq ?? row.seq },
        }),
      ),

    unsettle: (thread) =>
      sendPlace(
        thread,
        { type: "thread.settle", settled: false },
        ({ settled: _was, ...row }) => ({ ...row, returnedAt: now() }),
      ),
  }
}

/** A stop of its own, which the parent signal also aborts. */
function childOf(parent: AbortSignal): AbortController {
  const child = new AbortController()
  if (parent.aborted) child.abort()
  else {
    parent.addEventListener("abort", () => child.abort(), { once: true })
  }
  return child
}

/** Whether two configs name the same source in the same way. */
function sameConfig(a: SourceConfig, b: SourceConfig): boolean {
  return (
    a.baseUrl === b.baseUrl &&
    a.runner === b.runner &&
    a.seenPath === b.seenPath &&
    a.tailCap === b.tailCap
  )
}

/** Whether two sets of marks hold the same seen marks and snoozes. */
function sameMarks(a: LocalMarks, b: LocalMarks): boolean {
  if (a === b) return true
  return JSON.stringify(a) === JSON.stringify(b)
}
