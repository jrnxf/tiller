// The memory of the fake thread source: the log, the state and the summary
// of each thread, and the list of threads with a cursor of its own. It
// writes what the runner writes, in the same shape (runner/core and
// runner/thread). Each entry, state and summary passes the schema of
// `chat/protocol` before it goes in, so a fixture or a module that writes a
// wrong frame fails at once, not in the page.
import { CLAUDE_PROVIDER, runningTurnOf } from "@jrnxf/tiller/chat/client"
import {
  checkEvent,
  deltaEventSchema,
  effortOption,
  EMPTY_PLACE_FOLD,
  EMPTY_QUIET_FOLD,
  firstLine,
  foldPlace,
  foldQuiet,
  isAutomationFrom,
  needsYouOf,
  placeOf,
  summaryFactsOf,
  threadStateSchema,
  threadSummarySchema,
  type BranchOf,
  type DeltaEvent,
  type Entry,
  type KeptCommand,
  type PlaceFold,
  type SlashCommand,
  type ThreadPlace,
  type ThreadStartEvent,
  type ThreadState,
  type ThreadSummary,
  type UserMessageEvent,
} from "@jrnxf/tiller/chat/protocol"

import { fakeFiles, fakeModels } from "./providers"

import type { SummaryGaps } from "@jrnxf/tiller/chat/client"

/**
 * The fields of a summary that a fixture sets: the gaps of spec 5.24, and
 * the start of the state, which a fixture puts in the past.
 */
export type FakeGaps = SummaryGaps & {
  stateSince?: number
  /** The live tasks of the agent (runner spec 5.13). */
  tasks?: ThreadSummary["tasks"]
  /** What the thread left in its folder. Absent: from the gap fields. */
  gitWork?: ThreadSummary["gitWork"]
  /** The options that wait for a new process. */
  pending?: ThreadSummary["pending"]
  /** The marks of a settle, a return and a snooze (thread sections spec 4.1). */
  settled?: ThreadSummary["settled"]
  returnedAt?: ThreadSummary["returnedAt"]
  snooze?: ThreadSummary["snooze"]
}

/** What a reader of one thread gets after its replay. */
export type ThreadFrame =
  | { type: "entry"; entry: Entry }
  | { type: "state"; state: ThreadState }
  | { type: "delta"; delta: DeltaEvent }

/** What a reader of the list gets after its replay. */
export type ListChange =
  | { type: "thread"; cursor: string; summary: ThreadSummary }
  | { type: "gone"; cursor: string; thread: string }

export type FakeThread = {
  id: string
  /** The id of the log. A new log gets a new id. */
  log: string
  entries: Entry[]
  state: ThreadState
  /** The commands that the thread took, with their receipts. */
  kept: Map<string, KeptCommand>
  /** The timers of a turn that the fake plays now. */
  timers: Set<ReturnType<typeof setTimeout>>
  /** The gap fields that the log does not give (`setGaps`). */
  gaps: FakeGaps
}

/** A short slash menu with each source, as the Claude driver gives it. */
export const fakeCommands: SlashCommand[] = [
  {
    name: "clear",
    description: "Start a new conversation",
    source: "agent",
  },
  {
    name: "compact",
    description: "Summarize the conversation so far",
    hint: "[instructions]",
    source: "agent",
  },
  {
    name: "review",
    description: "Review the changes of this branch",
    source: "repository",
  },
  {
    name: "release-notes",
    description: "Write the notes of a release",
    hint: "<version>",
    source: "user",
  },
  {
    name: "docs:check",
    description: "Check the links of the docs",
    source: "plugin",
  },
  {
    name: "frontend-design",
    description: "Design a page that does not look generic",
    source: "skill",
  },
]

/** The state of a runner thread, as `ThreadHost.state()` gives it. */
export function runnerState(
  state: ThreadState["state"],
  options: { model: string; permissionMode: string; effort?: string },
): ThreadState {
  const effort = effortOption(
    fakeModels.find((m) => m.value === options.model),
    options.effort,
  )
  return {
    state,
    can: {
      send: { whileBusy: "steer", interrupt: true },
      cancel: state === "running" || state === "waiting",
      approvals: true,
      attachments: fakeFiles,
      branch: true,
    },
    options: [
      {
        id: "permissionMode",
        label: "Mode",
        value: options.permissionMode,
        // The modes of the Claude driver, with the labels the runner gives.
        choices: CLAUDE_PROVIDER.modes,
      },
      {
        // The models of the Claude driver, as the runner lists them: the
        // default ("") first, and a value it does not list before them.
        id: "model",
        label: "Model",
        value: options.model,
        choices: [
          ...(options.model === "" ||
          CLAUDE_PROVIDER.models.some((m) => m.value === options.model)
            ? []
            : [{ value: options.model, label: options.model }]),
          { value: "", label: "Opus 5.5" },
          ...CLAUDE_PROVIDER.models.map((m) => ({
            value: m.value,
            label: m.label,
          })),
        ],
      },
      ...(effort ? [effort] : []),
    ],
    queued: [],
    commands: fakeCommands,
  }
}

/** The fields of the log that the summary reads, as the runner keeps them. */
type Facts = {
  title?: string
  /** The first line of the first `user.message` (thread screens spec 5.2). */
  firstLine?: string
  archived: boolean
  archivedAt?: number
  place: ThreadPlace
  provider: string
  model: string
  parent?: string
  startedBy?: { id: string; name: string }
  branchOf?: BranchOf
}

function factsOf(entries: readonly Entry[]): Facts | null {
  let facts: Facts | null = null
  for (const { event, at } of entries) {
    if (event.type === "thread.start") {
      const start = event as ThreadStartEvent
      facts = {
        ...(start.title === undefined ? {} : { title: start.title }),
        archived: false,
        place: start.place,
        provider: start.provider,
        model: start.model,
        ...(start.parent === undefined ? {} : { parent: start.parent }),
        ...(start.branchOf === undefined ? {} : { branchOf: start.branchOf }),
      }
    } else if (event.type === "thread.update" && facts !== null) {
      const update = event as {
        title?: string
        archived?: boolean
        model?: string
      }
      if (update.title !== undefined) facts.title = update.title
      if (update.archived !== undefined) {
        facts.archivedAt = update.archived
          ? (facts.archivedAt ?? at)
          : undefined
        facts.archived = update.archived
      }
      if (update.model !== undefined) facts.model = update.model
    } else if (event.type === "user.message" && facts !== null) {
      const { text, from } = event as UserMessageEvent
      // Only the first message says who started the thread.
      if (facts.firstLine === undefined && from && isAutomationFrom(from)) {
        facts.startedBy = { id: from.automation, name: from.name }
      }
      facts.firstLine ??= firstLine(text)
    }
  }
  return facts
}

/**
 * The title of a summary, as `runner/thread/host.ts` gives it: the newest
 * title of `thread.start` and `thread.update`, else the first line of the
 * first message. None when the thread has neither.
 */
function titleOf(facts: Facts): { title?: string } {
  if (facts.title !== undefined && facts.title.trim() !== "") {
    return { title: facts.title }
  }
  return facts.firstLine ? { title: facts.firstLine } : {}
}

/** The place of the thread in the list, by the rule of the runner. */
function listPlaceOf(entries: readonly Entry[]): PlaceFold {
  let quiet = EMPTY_QUIET_FOLD
  let place = EMPTY_PLACE_FOLD
  for (const entry of entries) {
    quiet = foldQuiet(quiet, entry)
    place = foldPlace(place, quiet, entry)
  }
  return place
}

export type FakeStore = ReturnType<typeof makeFakeStore>

export function makeFakeStore(options: { runner: string }) {
  const threads = new Map<string, FakeThread>()
  const readers = new Map<string, Set<(frame: ThreadFrame) => void>>()
  const listReaders = new Set<(change: ListChange) => void>()
  // The list cursor: the id of this start, and the number of the change.
  const start = crypto.randomUUID()
  const changes = new Map<string, { n: number; text: string }>()
  let last = 0

  function summaryOf(thread: FakeThread): ThreadSummary | null {
    const facts = factsOf(thread.entries)
    if (facts === null) return null
    const state = thread.state.state
    // The facts of the log, with the fold of the runner: the latest event,
    // the last result, its limit and the last card answer.
    const { subagents, ...logFacts } = summaryFactsOf(thread.entries)
    // The active turn, for the Stop of a child row, as the runner names it.
    const turn =
      state === "running" || state === "waiting"
        ? runningTurnOf(thread.entries)
        : null
    const { uncommitted, toPush, gitWork } = thread.gaps
    const summary = threadSummarySchema.parse({
      ...thread.gaps,
      ...(uncommitted === undefined && toPush === undefined
        ? {}
        : {
            gitWork: {
              state: "known",
              pushed: 0,
              ...gitWork,
              uncommitted: uncommitted?.files ?? 0,
              unpushed: toPush?.commits ?? 0,
            },
          }),
      ...logFacts,
      ...(subagents === null ? {} : { subagents }),
      id: thread.id,
      runner: options.runner,
      ...titleOf(facts),
      state,
      needsYou: false,
      place: facts.place,
      provider: facts.provider,
      model: facts.model,
      ...(facts.parent === undefined ? {} : { parent: facts.parent }),
      ...(facts.startedBy === undefined ? {} : { startedBy: facts.startedBy }),
      ...(facts.branchOf === undefined ? {} : { branchOf: facts.branchOf }),
      ...(turn === null ? {} : { turn }),
      firstAt: thread.entries[0]?.at ?? null,
      ...placeOf(listPlaceOf(thread.entries), state),
      seq: thread.entries.length,
      archived: facts.archived,
      ...(facts.archivedAt === undefined
        ? {}
        : { archivedAt: facts.archivedAt }),
    })
    // The mark of the runner (protocol 5.18), with the seen mark of the
    // summary.
    const seen = { seenSeq: summary.seenSeq ?? 0, now: Date.now() }
    return { ...summary, needsYou: needsYouOf(summary, seen) }
  }

  /** Writes the summary of a thread on the list path when it changed. */
  function show(thread: FakeThread) {
    const summary = summaryOf(thread)
    if (summary === null) return
    const text = JSON.stringify(summary)
    if (changes.get(thread.id)?.text === text) return
    last += 1
    changes.set(thread.id, { n: last, text })
    const change: ListChange = {
      type: "thread",
      cursor: `${start}:${last}`,
      summary,
    }
    for (const reader of listReaders) reader(change)
  }

  function emit(thread: string, frame: ThreadFrame) {
    for (const reader of readers.get(thread) ?? []) reader(frame)
  }

  function get(id: string): FakeThread {
    const thread = threads.get(id)
    if (thread === undefined) throw new Error(`No fake thread ${id}.`)
    return thread
  }

  return {
    runner: options.runner,

    /** Adds a thread with no entry. `append` writes its `thread.start`. */
    create(id: string, state: ThreadState): FakeThread {
      const thread: FakeThread = {
        id,
        log: crypto.randomUUID(),
        entries: [],
        state: threadStateSchema.parse(state),
        kept: new Map(),
        timers: new Set(),
        gaps: {},
      }
      threads.set(id, thread)
      return thread
    },

    thread(id: string): FakeThread | undefined {
      return threads.get(id)
    },

    /** Each summary, the newest last entry first, as the runner sorts them. */
    summaries(): ThreadSummary[] {
      return [...threads.values()]
        .map(summaryOf)
        .filter((s): s is ThreadSummary => s !== null)
        .toSorted((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))
    },

    /**
     * Writes one entry: the next `seq`, the time and the turn. The event
     * must be one that `checkEvent` knows and accepts.
     */
    append(
      id: string,
      event: { type: string } & Record<string, unknown>,
      options: { turn?: string; at?: number } = {},
    ): Entry {
      const thread = get(id)
      const check = checkEvent(event)
      if (check.status !== "known") {
        throw new Error(
          `The fake source cannot write ${event.type}: ${check.status === "invalid" ? check.error.message : "an unknown type"}.`,
        )
      }
      const entry: Entry = {
        seq: thread.entries.length + 1,
        at: options.at ?? Date.now(),
        ...(options.turn === undefined ? {} : { turn: options.turn }),
        event,
      }
      thread.entries.push(entry)
      emit(id, { type: "entry", entry })
      show(thread)
      return entry
    },

    /**
     * Sets the gap fields of a thread that the log does not give (spec
     * 5.24), and sends its summary on the list path.
     */
    setGaps(id: string, gaps: FakeGaps) {
      const thread = get(id)
      thread.gaps = { ...thread.gaps, ...gaps }
      show(thread)
    },

    /** Sends a delta to the readers of a thread. A delta is not stored. */
    delta(id: string, delta: DeltaEvent) {
      get(id)
      emit(id, { type: "delta", delta: deltaEventSchema.parse(delta) })
    },

    /** Sets the state of a thread, and sends the `session` frame. */
    setState(id: string, patch: Partial<ThreadState>) {
      const thread = get(id)
      // A new state name starts a new time, as the runner keeps it
      // (protocol 5.17), so the list row counts from the send.
      if (patch.state !== undefined && patch.state !== thread.state.state) {
        thread.gaps = { ...thread.gaps, stateSince: Date.now() }
      }
      thread.state = threadStateSchema.parse({ ...thread.state, ...patch })
      emit(id, { type: "state", state: thread.state })
      show(thread)
    },

    /** Reads the frames of a thread after its replay. */
    subscribe(id: string, reader: (frame: ThreadFrame) => void): () => void {
      const set = readers.get(id) ?? new Set()
      readers.set(id, set)
      set.add(reader)
      return () => set.delete(reader)
    },

    /**
     * The list after a cursor: the changes after it, or each summary with
     * `reset` for a cursor of another start or none.
     */
    listAfter(cursor: string | null): {
      reset: boolean
      changes: ListChange[]
    } {
      const colon = cursor?.lastIndexOf(":") ?? -1
      const same = cursor !== null && cursor.slice(0, colon) === start
      // A whole number with no sign and no leading zero, as
      // `runner/core/list.ts` reads it: else the list starts again.
      const text = same ? cursor.slice(colon + 1) : ""
      const after = /^(0|[1-9]\d*)$/.test(text) ? Number(text) : null
      const known = after !== null && after <= last
      const from = known ? after : 0
      const list: { n: number; summary: ThreadSummary }[] = []
      for (const thread of threads.values()) {
        const change = changes.get(thread.id)
        const summary = summaryOf(thread)
        if (change === undefined || summary === null || change.n <= from) {
          continue
        }
        list.push({ n: change.n, summary })
      }
      return {
        reset: cursor !== null && !known,
        // In the order of the changes, as the runner replays them.
        changes: list
          .toSorted((a, b) => a.n - b.n)
          .map(({ n, summary }) => ({
            type: "thread",
            cursor: `${start}:${n}`,
            summary,
          })),
      }
    },

    subscribeList(reader: (change: ListChange) => void): () => void {
      listReaders.add(reader)
      return () => listReaders.delete(reader)
    },
  }
}
