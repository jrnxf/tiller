// The work that each thread left behind: what is in no commit, what is not
// pushed, and what is pushed. The board puts a thread under Landed from it,
// so it must never call work safe that can still get lost. `facts.ts` says
// which work is of which thread. This file says when to read, and what holds
// when a read fails: a failed read is "not known", never "nothing left".
//
// When it reads: at the end of a turn, after a git command of the owner,
// when a thread opens again after a failed step, at the start, and each
// `WORK_SWEEP_MS` for the threads with work that can still get lost. One
// read serves each thread of a folder. No row reads git to show.
//
// What a background task writes is work of the turn that started it. So while
// one runs, each sweep looks at all since that turn, and so does the first
// read after the task ends.
import { NEW, readFacts, type Asked } from "./facts"

import type { ThreadGitWork } from "@jrnxf/tiller/chat/protocol"

import type { ThreadWorkRows, WorkFacts } from "../store/thread-work"
import type { MergedWork } from "../watch/watch"

/** The time between two looks at the work that can still get lost. */
export const WORK_SWEEP_MS = 60_000

/**
 * The longest time between two looks at a folder that git cannot read. Each
 * failure doubles the wait, so a folder that is gone costs little.
 */
const RETRY_MOST_MS = 60 * 60_000

/** How long an ended turn counts for the overlap with a later read, in ms. */
const TURNS_KEPT_MS = 24 * 60 * 60_000

export type WorkThread = {
  folder: string | undefined
  /** The folder is the own worktree of the thread. */
  worktree: boolean
  parent: string | undefined
  /** The owner put it away: archived or settled. No sweep reads it. */
  away: boolean
  live: boolean
  /** Work of a turn still runs in the background: a shell or a subagent. */
  tasks: boolean
}

export type WorkOptions = {
  rows: ThreadWorkRows
  threads: () => string[]
  thread: (id: string) => WorkThread | null
  /** What the merged pull requests brought in. */
  merged: () => MergedWork
  /** The view of the thread changed. */
  changed: (thread: string) => void
  sweepMs?: number
}

export type Work = {
  turnStarted(thread: string): void
  /**
   * `plan`: the turn ran in plan mode. The caller shows the thread after it,
   * and `changed` comes when the read ends.
   */
  turnEnded(thread: string, plan: boolean): void
  /** Runs a git command of the owner in the thread, and reads after it. */
  during<T>(thread: string, command: () => Promise<T>): Promise<T>
  /** The thread opened again after a failed step. */
  opened(thread: string): void
  view(thread: string): ThreadGitWork | undefined
  deleted(thread: string): void
  /** Reads what a stop of the runner left, and starts the sweep. */
  start(): void
  stop(): void
}

type Span = { from: number; to: number | null }

const isSafe = ({ place }: WorkFacts["commits"][number]) =>
  place === "merged" || place === "remote"

/** Work that the next read can find gone, pushed, merged or lost. */
function canChange(facts: WorkFacts): boolean {
  return (
    facts.paths.length > 0 ||
    facts.stashes.length > 0 ||
    facts.commits.some((one) => one.place !== "merged")
  )
}

export function makeWork(options: WorkOptions): Work {
  // The clock of the disk and of git, so never the clock of a test.
  const now = Date.now
  const all = options.rows.list()
  /** The turns of each thread since this start, for the overlap. */
  const spans = new Map<string, Span[]>()
  /** How many turns of each thread began since this start. */
  const begun = new Map<string, number>()
  /** The threads that wait for their first read after a turn. */
  const reading = new Set<string>()
  /** The last read of each thread, in ms. */
  const readAt = new Map<string, number>()
  /** The folders in a read now, and whether to read again after it. */
  const busy = new Map<string, { again: boolean; done: Promise<void> }>()
  /** The folders whose last read failed, and when to try again. */
  const failures = new Map<string, { count: number; until: number }>()
  /** The threads whose last read failed. */
  const failed = new Set<string>()
  /**
   * The threads whose turns a read covers, but not yet their background
   * tasks: the counts are at most one sweep old.
   */
  const covered = new Set<string>()
  const sweepMs = options.sweepMs ?? WORK_SWEEP_MS
  let stopped = false
  let sweeping = false

  function save(thread: string, facts: WorkFacts) {
    const before = all.get(thread)
    if (JSON.stringify(before) === JSON.stringify(facts)) return
    all.set(thread, facts)
    options.rows.save(thread, facts)
  }

  /** The folders in which other threads worked since `from`. */
  function busySince(thread: string, one: WorkThread, from: number): string[] {
    const long = now() - TURNS_KEPT_MS
    const folders = new Set<string>()
    for (const id of new Set([...spans.keys(), ...all.keys()])) {
      if (id === thread) continue
      const other = options.thread(id)
      if (!other?.folder) continue
      // A child works for its parent, so the work is of both.
      if (other.parent === thread || one.parent === id) continue
      const kept = (spans.get(id) ?? []).filter(
        ({ to }) => to === null || to > long,
      )
      if (kept.length > 0) spans.set(id, kept)
      else spans.delete(id)
      if (
        // A turn from before a restart, which no read covers yet.
        (all.get(id)?.since ?? null) !== null ||
        kept.some(({ to }) => to === null || to >= from)
      ) {
        folders.add(other.folder)
      }
    }
    return [...folders]
  }

  function open(thread: string): Span {
    const facts = all.get(thread) ?? NEW
    covered.delete(thread)
    begun.set(thread, (begun.get(thread) ?? 0) + 1)
    const from = now()
    const turns = spans.get(thread) ?? []
    const span: Span = { from, to: null }
    turns.push(span)
    spans.set(thread, turns)
    // A turn that no read covers yet keeps the earlier start.
    save(thread, { ...facts, since: facts.since ?? from })
    return span
  }

  function close(thread: string, span: Span | undefined, plan?: boolean) {
    if (stopped) return
    if (span !== undefined) span.to = now()
    const facts = all.get(thread)
    if (facts === undefined) return
    if (plan !== undefined) save(thread, { ...facts, plan })
    look(thread, plan)
  }

  /** Reads the folder of a thread after its turns. */
  function look(thread: string, plan?: boolean) {
    const facts = all.get(thread)
    const one = options.thread(thread)
    // A thread with no host now keeps its facts and the start of the turn,
    // so it stays unknown until `opened` or the sweep reads it.
    if (facts === undefined || one === null) return
    const { folder } = one
    if (folder === undefined || folder === "") {
      save(thread, { ...NEW, git: false, plan: plan ?? facts.plan })
      return
    }
    reading.add(thread)
    void read(folder)
  }

  /** Reads a folder. A call during a read reads once more after it. */
  function read(folder: string): Promise<void> {
    const running = busy.get(folder)
    if (running !== undefined) {
      running.again = true
      return running.done
    }
    const entry = { again: false, done: Promise.resolve() }
    busy.set(folder, entry)
    entry.done = (async () => {
      try {
        do {
          entry.again = false
          await readOnce(folder)
        } while (entry.again && !stopped)
        failures.delete(folder)
      } catch (error) {
        // The threads whose turn it was to read stay unknown, and the sweep
        // tries again. The error can name a path, so the log says less.
        const name = error instanceof Error ? error.name : "Error"
        const count = (failures.get(folder)?.count ?? 0) + 1
        const wait = Math.min(sweepMs * 2 ** count, RETRY_MOST_MS)
        failures.set(folder, { count, until: now() + wait })
        if (!stopped && count === 1) {
          console.error(`A read of the work failed: ${name}.`)
        }
      } finally {
        busy.delete(folder)
      }
    })()
    return entry.done
  }

  async function readOnce(folder: string) {
    const ids = options.threads().filter((id) => {
      const one = options.thread(id)
      const facts = all.get(id)
      if (one === null || one.live || one.folder !== folder) return false
      if (facts === undefined) return one.worktree
      return facts.since !== null || canChange(facts)
    })
    if (ids.length === 0) return
    const at = now()
    const turns = new Map(ids.map((id) => [id, begun.get(id)]))
    const before = new Map(ids.map((id) => [id, all.get(id)]))
    const hasTasks = (id: string) => options.thread(id)?.tasks === true
    const wrote = new Set(ids.filter(hasTasks))
    try {
      const next = await readFacts(folder, asked(ids), {
        taken: () => takenElsewhere(folder),
        merged: options.merged(),
      })
      if (stopped) return
      for (const id of ids) failed.delete(id)
      for (const [id, facts] of next) {
        // A turn that started during the read makes it old, also when it
        // ended by now and the facts are the same.
        if (begun.get(id) !== turns.get(id)) continue
        if (all.get(id) !== before.get(id)) continue
        if (options.thread(id)?.live !== false) continue
        readAt.set(id, at)
        // The time alone is no change to write.
        const old = before.get(id)
        // A task can write after the look of this read, so the next one
        // covers the same turns again.
        const since =
          wrote.has(id) || hasTasks(id) ? (old?.since ?? null) : null
        if (since === null) covered.delete(id)
        else covered.add(id)
        const same =
          old !== undefined &&
          JSON.stringify({ ...facts, since, readAt: old.readAt }) ===
            JSON.stringify(old)
        if (!same) save(id, { ...facts, since, readAt: at })
      }
    } catch (error) {
      for (const id of ids) failed.add(id)
      throw error
    } finally {
      if (!stopped) {
        for (const id of ids) {
          reading.delete(id)
          options.changed(id)
        }
      }
    }
  }

  function asked(ids: readonly string[]): Asked[] {
    return ids.flatMap((id) => {
      const one = options.thread(id)
      if (one === null) return []
      const facts = all.get(id) ?? NEW
      const from = facts.since
      return {
        id,
        facts,
        worktree: one.worktree,
        from,
        later: readAt.get(id) ?? facts.readAt,
        busy: from === null ? [] : busySince(id, one, from),
      }
    })
  }

  /** The commits that the threads of the other folders have as their own. */
  function takenElsewhere(folder: string): Set<string> {
    const taken = new Set<string>()
    for (const id of options.threads()) {
      const other = options.thread(id)
      if (!other?.folder || other.folder === folder) continue
      for (const one of all.get(id)?.commits ?? []) {
        if (!one.shared) taken.add(one.sha)
      }
    }
    return taken
  }

  /** The folders that a read can change something in, one after the other. */
  async function sweep(first = false) {
    if (sweeping || stopped) return
    sweeping = true
    try {
      const folders = new Set<string>()
      for (const id of options.threads()) {
        const one = options.thread(id)
        if (one === null || one.away || one.live) continue
        const facts = all.get(id)
        const wants =
          facts === undefined
            ? // A worktree says it all, also of a thread from before this.
              first && one.worktree
            : facts.since !== null || canChange(facts)
        if (!wants || !one.folder) continue
        const wait = failures.get(one.folder)?.until ?? 0
        if (wait <= now()) folders.add(one.folder)
      }
      for (const folder of folders) {
        if (stopped) return
        await read(folder)
      }
    } finally {
      sweeping = false
    }
  }

  let timer: ReturnType<typeof setInterval> | null = null
  /** The turn that runs in each thread. */
  const running = new Map<string, Span>()

  return {
    turnStarted(thread) {
      if (!stopped) running.set(thread, open(thread))
    },
    turnEnded(thread, plan) {
      close(thread, running.get(thread), plan)
      running.delete(thread)
    },

    async during(thread, command) {
      const span = open(thread)
      try {
        return await command()
      } finally {
        close(thread, span)
        if (!stopped) options.changed(thread)
      }
    },

    opened(thread) {
      const facts = all.get(thread)
      if (stopped || facts === undefined || facts.since === null) return
      if (options.thread(thread)?.live !== false) return
      look(thread)
      options.changed(thread)
    },

    view(thread) {
      const facts = all.get(thread)
      if (facts === undefined) return undefined
      const uncommitted = facts.paths.length
      const local = facts.commits.filter((one) => !isSafe(one))
      const pushed = facts.commits.filter(isSafe)
      const own = pushed.filter((one) => !one.shared)
      const left = [...facts.paths, ...facts.stashes, ...local]
      const shared =
        left.length > 0
          ? left.some((one) => one.shared)
          : pushed.length > 0 && own.length === 0
      const live = options.thread(thread)?.live ?? false
      return {
        state: reading.has(thread)
          ? "reading"
          : failed.has(thread) ||
              (facts.since !== null && !live && !covered.has(thread))
            ? "unknown"
            : facts.git
              ? "known"
              : "no-git",
        uncommitted,
        unpushed: local.length,
        ...(facts.stashes.length > 0 ? { stashed: facts.stashes.length } : {}),
        pushed: own.length > 0 ? own.length : pushed.length,
        ...(shared ? { shared } : {}),
        ...(facts.plan ? { plan: true } : {}),
      }
    },

    deleted(thread) {
      all.delete(thread)
      spans.delete(thread)
      reading.delete(thread)
      failed.delete(thread)
      covered.delete(thread)
      begun.delete(thread)
      readAt.delete(thread)
      running.delete(thread)
      if (!stopped) options.rows.remove(thread)
    },

    start() {
      if (stopped) return
      void sweep(true)
      timer = setInterval(() => void sweep(), sweepMs)
      timer.unref()
    },

    stop() {
      stopped = true
      if (timer !== null) clearInterval(timer)
    },
  }
}
