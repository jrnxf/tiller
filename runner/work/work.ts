// The work that each thread left in its folder: what is in no commit, what
// is not pushed, and what is pushed. The board puts a thread under Landed
// from it, so it must never call work safe that can still get lost.
//
// Which work is of which thread. Two threads can use one folder, and git
// knows only the folder. So the runner takes the time of the turns:
// - A commit is of the thread when the reflog of `HEAD` says that it was made
//   during a turn of the thread, or during a git command of the owner in it.
// - A file with changes is of the thread when it changed on the disk during
//   such a turn.
// - When a turn of another thread ran in the folder at the same time, nobody
//   can tell. Both threads get the work, with the mark `shared`.
// - A worktree has one thread, so all of its work is of that thread.
// Later commits follow: one that takes a file of the thread in, and an amend
// or a rebase of one of its commits.
//
// When it reads: at the end of a turn, after a git command of the owner, at
// the start for a turn that a stop cut, and
// each `WORK_SWEEP_MS` for the threads with work that can still get lost.
// One read serves each thread of a folder. No row reads git to show.
import { changedSince, pathsOf, placesOf, readFolder } from "./git"

import type { ThreadGitWork } from "@jrnxf/tiller/chat/protocol"

import type { ThreadWorkRows, WorkFacts } from "../store/thread-work"

/** The time between two looks at the work that can still get lost. */
export const WORK_SWEEP_MS = 60_000

/** The most commits and files that the runner keeps for a thread. */
const COMMITS_KEPT = 300
const PATHS_KEPT = 2_000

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
}

export type WorkOptions = {
  rows: ThreadWorkRows
  threads: () => string[]
  thread: (id: string) => WorkThread | null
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
  view(thread: string): ThreadGitWork | undefined
  deleted(thread: string): void
  /** Reads what a stop of the runner left, and starts the sweep. */
  start(): void
  stop(): void
}

type Span = { from: number; to: number | null }

const NEW: WorkFacts = {
  since: null,
  readAt: 0,
  git: true,
  plan: false,
  commits: [],
  paths: [],
}

/** Git writes the time of a commit in full seconds. */
const second = (at: number) => Math.floor(at / 1000) * 1000

/** Work that the next read can find gone, committed or pushed. */
function canGetLost(facts: WorkFacts): boolean {
  return facts.paths.length > 0 || facts.commits.some((one) => !one.pushed)
}

export function makeWork(options: WorkOptions): Work {
  // The clock of the disk and of git, so never the clock of a test.
  const now = Date.now
  const all = options.rows.list()
  /** The turns of each thread since this start, for the overlap. */
  const spans = new Map<string, Span[]>()
  /** The threads that wait for their first read after a turn. */
  const reading = new Set<string>()
  /** The last read of each thread, in ms. */
  const readAt = new Map<string, number>()
  /** The folders in a read now, and whether to read again after it. */
  const busy = new Map<string, { again: boolean; done: Promise<void> }>()
  let stopped = false
  let sweeping = false

  function save(thread: string, facts: WorkFacts) {
    const before = all.get(thread)
    if (JSON.stringify(before) === JSON.stringify(facts)) return
    all.set(thread, facts)
    options.rows.save(thread, facts)
  }

  /** Whether another thread worked in the folder since `from`. */
  function sharedSince(thread: string, one: WorkThread, from: number) {
    const long = now() - TURNS_KEPT_MS
    for (const [id, turns] of spans) {
      if (id === thread) continue
      const other = options.thread(id)
      if (other === null || other.folder !== one.folder) continue
      // A child works for its parent, so the work is of both.
      if (other.parent === thread || one.parent === id) continue
      const kept = turns.filter(({ to }) => to === null || to > long)
      spans.set(id, kept)
      if (kept.some(({ to }) => to === null || to >= from)) return true
    }
    return false
  }

  function open(thread: string): Span {
    const facts = all.get(thread) ?? NEW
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
    reading.add(thread)
    const folder = options.thread(thread)?.folder
    if (folder === undefined || folder === "") {
      reading.delete(thread)
      save(thread, { ...NEW, git: false, plan: plan ?? facts.plan })
      return
    }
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
      } catch (error) {
        // The threads whose turn it was to read stay unknown, and the sweep
        // tries again. The error can name a path, so the log says less.
        const name = error instanceof Error ? error.name : "Error"
        if (!stopped) console.error(`A read of the work failed: ${name}.`)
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
      return facts.since !== null || canGetLost(facts)
    })
    if (ids.length === 0) return
    const begun = now()
    const before = new Map(ids.map((id) => [id, all.get(id)]))
    try {
      const next = await factsOf(folder, ids)
      if (stopped) return
      for (const [id, facts] of next) {
        // A turn that started during the read makes it old.
        if (all.get(id) !== before.get(id)) continue
        if (options.thread(id)?.live !== false) continue
        readAt.set(id, begun)
        // The time alone is no change to write.
        const old = before.get(id)
        const same =
          old !== undefined &&
          JSON.stringify({ ...facts, readAt: old.readAt }) ===
            JSON.stringify(old)
        if (!same) save(id, { ...facts, readAt: begun })
      }
    } finally {
      if (!stopped) {
        for (const id of ids) {
          reading.delete(id)
          options.changed(id)
        }
      }
    }
  }

  async function factsOf(folder: string, ids: readonly string[]) {
    const next = new Map<string, WorkFacts>()
    const found = await readFolder(folder)
    if (found === null) {
      for (const id of ids) {
        next.set(id, { ...NEW, git: false, plan: all.get(id)?.plan ?? false })
      }
      return next
    }
    for (const id of ids) {
      const one = options.thread(id)
      const facts = all.get(id) ?? NEW
      if (one === null) continue
      // The start of the turns that this read covers, or null for none.
      const from = one.worktree ? 0 : facts.since
      const shared =
        !one.worktree && from !== null && sharedSince(id, one, from)

      const commits = [...facts.commits]
      const known = new Set(commits.map(({ sha }) => sha))
      const own = new Set(facts.paths.map(({ path }) => path))
      const later = second(readAt.get(id) ?? facts.readAt)
      for (const { sha, madeAt, author } of found.made) {
        if (known.has(sha)) continue
        if (from !== null && madeAt >= second(from)) {
          commits.push({ sha, author, pushed: false, shared })
          continue
        }
        if (madeAt < later) continue
        // After the turns: an amend or a rebase of a commit of the thread,
        // or a commit that takes one of its files in.
        const old = commits.find((commit) => commit.author === author)
        const follows =
          old !== undefined ||
          (own.size > 0 &&
            (await pathsOf(found.top, sha)).some((path) => own.has(path)))
        if (follows) {
          commits.push({
            sha,
            author,
            pushed: false,
            shared: old?.shared ?? false,
          })
        }
      }

      const dirty = new Set(found.dirty)
      const paths = facts.paths.filter(({ path }) => dirty.has(path))
      const kept = new Set(paths.map(({ path }) => path))
      if (from !== null) {
        const fresh = found.dirty.filter((path) => !kept.has(path))
        const changed = one.worktree
          ? fresh
          : await changedSince(found.top, fresh, from)
        for (const path of changed) paths.push({ path, shared })
      }
      next.set(id, {
        ...facts,
        since: null,
        git: true,
        commits,
        paths: paths.slice(0, PATHS_KEPT),
      })
    }

    const open = new Set<string>()
    for (const { commits } of next.values()) {
      for (const one of commits) if (!one.pushed) open.add(one.sha)
    }
    if (open.size === 0) return next
    const places = await placesOf(found, [...open])
    for (const [id, facts] of next) {
      const commits = facts.commits.flatMap((one) => {
        if (one.pushed) return [one]
        const place = places.get(one.sha)
        if (place === "gone") return []
        return [{ ...one, pushed: place === "pushed" }]
      })
      next.set(id, { ...facts, commits: commits.slice(-COMMITS_KEPT) })
    }
    return next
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
            : facts.since !== null || canGetLost(facts)
        if (wants && one.folder) folders.add(one.folder)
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

    view(thread) {
      const facts = all.get(thread)
      if (facts === undefined) return undefined
      const uncommitted = facts.paths.length
      const local = facts.commits.filter((one) => !one.pushed)
      const pushed = facts.commits.filter((one) => one.pushed)
      const own = pushed.filter((one) => !one.shared)
      const left = [...facts.paths, ...local]
      const shared =
        left.length > 0
          ? left.some((one) => one.shared)
          : pushed.length > 0 && own.length === 0
      const live = options.thread(thread)?.live ?? false
      return {
        state: reading.has(thread)
          ? "reading"
          : facts.since !== null && !live
            ? "unknown"
            : facts.git
              ? "known"
              : "no-git",
        uncommitted,
        unpushed: local.length,
        pushed: own.length > 0 ? own.length : pushed.length,
        ...(shared ? { shared } : {}),
        ...(facts.plan ? { plan: true } : {}),
      }
    },

    deleted(thread) {
      all.delete(thread)
      spans.delete(thread)
      reading.delete(thread)
      readAt.delete(thread)
      running.delete(thread)
      if (!stopped) options.rows.remove(thread)
    },

    start() {
      if (stopped) return
      void sweep(true)
      timer = setInterval(() => void sweep(), options.sweepMs ?? WORK_SWEEP_MS)
      timer.unref()
    },

    stop() {
      stopped = true
      if (timer !== null) clearInterval(timer)
    },
  }
}
