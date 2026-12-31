// The saved copy of the threads of a machine on this device (no server spec
// 5.5), so a thread is readable while the machine is off. The database of the
// device (`./device.ts`) holds the list of the machine, each thread that the
// owner opened, and the newest threads of the list (`./keep.ts`). It holds the
// automations of the machine too (no server spec 5.8).
//
// - A copy never leads. The log of the machine wins (`./follow-log.ts`).
// - Each record has the id of its machine in its key. A machine whose store
//   was replaced has a new id, so its threads never mix with the old ones.
// - Two tabs write at one time. Each write reads and writes in one
//   transaction, so it adds to what the other tab wrote.
// - A copy that fails is no copy: each call then gives null or does nothing,
//   and the page works as it does with no database.
import {
  automationListSchema,
  automationSettingsSchema,
  firstGap,
  formatCursor,
  frameBytes,
  parseCursor,
  sessionInfoSchema,
  sourceInfoSchema,
  threadSummarySchema,
  type SourceInfo,
} from "../../protocol"
import { savedLog, type SavedLog, type ThreadLog } from "../thread-log"
import { followPage } from "./follow-log"

import type { ThreadRow } from "../threads"
import type { SavedAutomations, SavedDevice, SavedTx } from "./device"

const NAME = "tiller-saved"

/**
 * The most bytes of entries on the device. A choice, not a measurement: a
 * browser gives an origin far more, and the owner still sees a site that
 * takes this much in the storage list of the phone.
 */
export const SAVED_BYTES = 50 * 1024 * 1024
/** The trim runs again after this much growth, so not on each write. */
const TRIM_STEP_BYTES = 1024 * 1024
/** The most rows of the kept list. The newest stay. */
const SAVED_ROWS = 1000
/** An open thread writes its copy at most once in this time. */
const SAVE_MS = 1000
/** A database can stay with no answer. The page goes on without. */
const READ_MS = 1000
/** The same for a write, which can wait for the write of another tab. */
const WRITE_MS = 10_000
/** The most time of one try to clear the copy. */
const CLEAR_MS = 5000

/** The answer of `work`, or an error when it takes longer than `ms`. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("The database is late.")), ms)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

/** The id of the log that a page shows. */
function logOf(log: ThreadLog): string | null {
  return log.cursor === null ? null : (parseCursor(log.cursor)?.log ?? null)
}

async function dropThread(tx: SavedTx, machine: string, id: string) {
  await Promise.all([
    tx.delete("threads", [machine, id]),
    tx.delete("states", [machine, id]),
    tx.drop("entries", [machine, id]),
  ])
}

async function dropMachine(tx: SavedTx, machine: string) {
  await Promise.all([
    tx.delete("lists", machine),
    tx.drop("threads", [machine]),
    tx.drop("states", [machine]),
    tx.drop("entries", [machine]),
    tx.delete("automations", machine),
  ])
}

export type SavedThreads = {
  /** The list as the device kept it, in step at `at`, or null. */
  readList(): Promise<{
    info: SourceInfo
    rows: readonly ThreadRow[]
    at: number
  } | null>
  /**
   * Keeps the whole list of the machine, in step at `at`. A thread that is
   * not in the list loses its copy. A machine with a new id loses all of its
   * old copy.
   */
  saveList(
    info: SourceInfo,
    rows: readonly ThreadRow[],
    at: number,
  ): Promise<void>
  /** The kept list was still in step at `at`. */
  touchList(at: number): Promise<void>
  /** A thread as the device kept it, or null. */
  read(thread: string): Promise<SavedLog | null>
  /**
   * Keeps what a read of the machine gave for a thread, in step at `at`.
   * Gives false when the device did not keep it.
   */
  save(
    thread: string,
    log: ThreadLog,
    how: { at: number; usedAt: number },
  ): Promise<boolean>
  /** Keeps the log of an open thread as it grows. */
  follow(thread: string): SavedFollow
  /** Whether an open thread of this page keeps its own copy. */
  follows(thread: string): boolean
  /** The last kept `seq` of each thread, or null with no copy to read. */
  heads(): Promise<ReadonlyMap<string, number> | null>
  /** The automations as the device kept them, or null. */
  readAutomations(): Promise<SavedAutomations | null>
  /**
   * Keeps the automations that a runner gave. False: the device did not keep
   * them. The list of the machine comes first, so a copy with no list keeps
   * none.
   */
  saveAutomations(runner: string, kept: SavedAutomations): Promise<boolean>
  /**
   * Drops the copy of one thread: the machine has it no more. Each follow of
   * it ends.
   */
  forget(thread: string): Promise<void>
  /**
   * Drops all of the machine: this device may not read it any more. Each open
   * page then stops its writes for good. A new page starts again. When the
   * device refuses, this page still stops, and the next call tries again.
   * True: the copy is gone.
   */
  clear(): Promise<boolean>
}

export type SavedFollow = {
  /**
   * Takes the log of now, and when it was last in step. A log that never was
   * has no time (null), and goes only on top of a copy that has one.
   */
  keep(log: ThreadLog, inStepAt: number | null): void
  /** Writes what waits, now. */
  flush(): void
  /** Writes what waits, and ends. */
  stop(): void
}

export type SavedThreadsOptions = {
  device: SavedDevice
  /** The base URL of the machine. */
  base: string
  /** Another page of this device cleared the copy of the machine. */
  onCleared?: () => void
  now?: () => number
  maxBytes?: number
}

export function openSavedThreads(options: SavedThreadsOptions): SavedThreads {
  const { device, base, now = Date.now, maxBytes = SAVED_BYTES } = options
  const database = device.openSaved()
  /** The count of clears when this page opened the copy. */
  let clears: number | null = null
  /** This page neither reads nor writes the copy any more. */
  let closed = false
  /** The copy of the machine is gone from the device. */
  let cleared = false
  let grown = TRIM_STEP_BYTES
  const follows = new Map<string, Set<SavedFollow & { end(): void }>>()
  /**
   * A call that the database left with no answer. No call goes to it until that
   * one ends, so a device that hangs costs the page one wait.
   */
  let stuck: Promise<unknown> | null = null

  const channel = device.channel<string>(NAME, (gone) => {
    if (gone !== base || cleared) return
    closed = true
    cleared = true
    options.onCleared?.()
  })

  /** Learns the count of clears before the first work on the copy. */
  async function start() {
    clears ??= await database.read(
      async (tx) => (await tx.get("clears", base)) ?? 0,
    )
  }

  /** One transaction in at most `ms`. A failure gives null. */
  async function run<T>(ms: number, work: () => Promise<T>): Promise<T | null> {
    if (closed || stuck !== null) return null
    const answer = attempt(work)
    try {
      return await within(ms, answer)
    } catch {
      stuck ??= answer.finally(() => (stuck = null))
      return null
    }
  }

  /** The next call after a failure opens again. */
  async function attempt<T>(work: () => Promise<T>): Promise<T | null> {
    try {
      await start()
      return await work()
    } catch (error) {
      // This page goes on with no copy, and leaves the newer one whole.
      if (database.isNewer(error)) closed = true
      database.drop()
      // `trim` runs in a write of its own. It frees half, once.
      if (database.isFull(error)) {
        await write((tx) => trim(tx, 0.5)).catch(() => undefined)
      }
      return null
    }
  }

  async function write(work: (tx: SavedTx) => Promise<void>): Promise<void> {
    await start()
    if (closed) return
    await database.write(async (tx) => {
      const count = (await tx.get("clears", base)) ?? 0
      // A clear only counts up. A lower count is the one of a new file, after
      // a damage or the clear of another machine deleted the old one.
      if (count > (clears ?? 0)) closed = true
      else {
        clears = count
        await work(tx)
      }
    })
  }

  const change = async (work: (tx: SavedTx) => Promise<void>) => {
    await run(WRITE_MS, () => write(work))
  }

  async function read<T>(work: (tx: SavedTx) => Promise<T | null>) {
    const answer = await run(READ_MS, () => database.read(work))
    return closed ? null : answer
  }

  /**
   * Drops the threads that the owner used the longest time ago, of each
   * machine, until the rest fits. The newest one always stays: it is the one
   * that the owner reads now.
   */
  async function trim(tx: SavedTx, part = 1) {
    const threads = await tx.all("threads")
    threads.sort((a, b) => a.used - b.used)
    let bytes = threads.reduce((sum, thread) => sum + thread.bytes, 0)
    const most = Math.min(maxBytes, bytes * part)
    for (const thread of threads.slice(0, -1)) {
      if (bytes <= most) break
      await dropThread(tx, thread.machine, thread.id)
      bytes -= thread.bytes
    }
  }

  /** Drops all of the machine in one transaction. */
  const empty = () =>
    database.write(async (tx) => {
      const machine = await tx.get("machines", base)
      if (machine !== undefined) await dropMachine(tx, machine.id)
      await tx.delete("machines", base)
      // A late write of another page finds a new count, and stops.
      const count = (await tx.get("clears", base)) ?? 0
      await tx.put("clears", [[base, Math.max(count, clears ?? 0) + 1]])
    })

  /** Whether one try to clear the copy ended well. */
  async function tryClear(work: () => Promise<void>): Promise<boolean> {
    try {
      await within(CLEAR_MS, work())
      return true
    } catch {
      database.drop()
      return false
    }
  }

  /**
   * Gives the machine that the thread was saved for, or null. Only a thread
   * of the kept list is saved: a thread that was archived or deleted must not
   * come back from a page that still shows it.
   */
  async function saveThread(
    thread: string,
    log: ThreadLog,
    how: { inStepAt: number | null; used: number; machine: string | null },
  ): Promise<string | null> {
    let saved: string | null = null
    await change(async (tx) => {
      const machine = (await tx.get("machines", base))?.id
      // With no list of the machine yet, no one knows whose thread it is. A
      // log that the page read from the machine before must not go in the
      // copy of a new one.
      if (machine === undefined) return
      if (how.machine !== null && how.machine !== machine) return
      const list = await tx.get("lists", machine)
      if (list?.ids.has(thread) !== true) return
      const key: [string, string] = [machine, thread]
      const held = await tx.get("threads", key)
      const newest =
        held === undefined
          ? undefined
          : await tx.get("entries", [...key, held.last])
      const move = followPage(thread, held ?? null, newest ?? null, log)
      if (move === null) {
        if (log.entries.length > 0) await dropThread(tx, machine, thread)
        return
      }
      const old = move.replace ? undefined : held
      // The time of a copy that goes says nothing about the new log.
      const at = Math.max(how.inStepAt ?? 0, old?.at ?? 0)
      if (at === 0) return
      saved = machine
      if (move.replace) await dropThread(tx, machine, thread)
      const added = move.put.reduce((sum, one) => sum + frameBytes(one), 0)
      await Promise.all([
        tx.put(
          "entries",
          move.put.map((entry) => [[...key, entry.seq], entry] as const),
        ),
        // A page that is behind the copy has an older state too.
        ...(log.state === null ||
        (log.entries.at(-1)?.seq ?? 0) < move.kept.last
          ? []
          : [tx.put("states", [[key, log.state]])]),
        tx.put("threads", [
          [
            key,
            {
              ...move.kept,
              machine,
              id: thread,
              earlier:
                old !== undefined && old.after === move.kept.after
                  ? old.earlier
                  : log.earlier,
              at,
              used: Math.max(how.used, held?.used ?? 0),
              bytes: (old?.bytes ?? 0) + added,
            },
          ],
        ]),
      ])
      grown += added
      if (grown >= TRIM_STEP_BYTES) {
        await trim(tx)
        grown = 0
      }
    })
    return saved
  }

  function follow(thread: string): SavedFollow {
    let next: { log: ThreadLog; inStepAt: number | null } | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    // The machine and the log of the first save. A machine that was replaced
    // gives another log, and that one is of the machine of then.
    let machine: string | null = null
    let first: string | null = null
    let ended = false
    const flush = () => {
      if (timer !== null) clearTimeout(timer)
      timer = null
      if (next === null) return
      const id = logOf(next.log)
      void saveThread(thread, next.log, {
        inStepAt: next.inStepAt,
        used: now(),
        machine: id === first ? machine : null,
      }).then((saved) => {
        if (saved === null || first !== null) return
        machine = saved
        first = id
      })
    }
    const one = {
      keep(log: ThreadLog, inStepAt: number | null) {
        if (ended) return
        next = { log, inStepAt }
        timer ??= setTimeout(flush, SAVE_MS)
      },
      flush,
      stop() {
        flush()
        one.end()
      },
      end() {
        if (timer !== null) clearTimeout(timer)
        timer = null
        next = null
        ended = true
        const all = follows.get(thread)
        all?.delete(one)
        if (all?.size === 0) follows.delete(thread)
      },
    }
    follows.set(thread, (follows.get(thread) ?? new Set()).add(one))
    return one
  }

  return {
    readList: () =>
      read(async (tx) => {
        const machine = await tx.get("machines", base)
        const info = sourceInfoSchema.safeParse(machine?.info)
        if (machine === undefined || !info.success) return null
        const kept = await tx.get("lists", machine.id)
        return {
          info: info.data,
          at: machine.at,
          rows: (kept?.rows ?? []).filter(
            (row) => threadSummarySchema.safeParse(row).success,
          ),
        }
      }),
    async saveList(info, rows, at) {
      await change(async (tx) => {
        const old = await tx.get("machines", base)
        if (old !== undefined && old.id !== info.id) {
          await dropMachine(tx, old.id)
        }
        const ids = new Set(rows.map((row) => row.id))
        for (const { machine, id } of await tx.all("threads", [info.id])) {
          if (!ids.has(id)) await dropThread(tx, machine, id)
        }
        await tx.put("machines", [[base, { base, id: info.id, info, at }]])
        await tx.put("lists", [
          [info.id, { rows: newestRows(rows, SAVED_ROWS), ids }],
        ])
      })
      // A new thread that is open before the list names it waits for it.
      for (const all of follows.values()) for (const one of all) one.flush()
    },
    touchList: (at) =>
      change(async (tx) => {
        const machine = await tx.get("machines", base)
        if (machine === undefined) return
        await tx.put("machines", [
          [base, { ...machine, at: Math.max(machine.at, at) }],
        ])
      }),
    read: (thread) =>
      read(async (tx) => {
        const machine = await tx.get("machines", base)
        if (machine === undefined) return null
        const key: [string, string] = [machine.id, thread]
        const [held, state, entries, list] = await Promise.all([
          tx.get("threads", key),
          tx.get("states", key),
          tx.all("entries", key),
          tx.get("lists", machine.id),
        ])
        if (held === undefined || entries.at(-1)?.seq !== held.last) return null
        if (firstGap(entries, held.after) !== null) return null
        const parsed = sessionInfoSchema.safeParse(state)
        const row = list?.rows.find((one) => one.id === thread)
        return {
          log: savedLog({
            cursor: formatCursor({ log: held.log, seq: held.last }),
            before:
              held.after === 0
                ? null
                : formatCursor({ log: held.log, seq: held.after }),
            earlier: held.earlier,
            entries,
            state: parsed.success ? parsed.data : null,
          }),
          // A quiet thread writes nothing. The list says that it had no new
          // entry, so the thread was in step as late as the list.
          inStepAt:
            row?.seq === held.last ? Math.max(held.at, machine.at) : held.at,
        }
      }),
    async save(thread, log, { at, usedAt }) {
      const how = { inStepAt: at, used: usedAt, machine: null }
      return (await saveThread(thread, log, how)) !== null
    },
    follow,
    follows: (thread) => follows.has(thread),
    async heads() {
      const threads = await read(async (tx) => {
        const machine = await tx.get("machines", base)
        return machine === undefined ? [] : tx.all("threads", [machine.id])
      })
      return threads && new Map(threads.map((one) => [one.id, one.last]))
    },
    async forget(thread) {
      for (const one of follows.get(thread) ?? []) one.end()
      await change(async (tx) => {
        const machine = (await tx.get("machines", base))?.id
        if (machine === undefined) return
        await dropThread(tx, machine, thread)
        // Another tab can still show the thread. It writes no copy of it.
        const list = await tx.get("lists", machine)
        if (list?.ids.has(thread) !== true) return
        const ids = new Set(list.ids)
        ids.delete(thread)
        const rows = list.rows.filter((row) => row.id !== thread)
        await tx.put("lists", [[machine, { rows, ids }]])
      })
    },
    readAutomations: () =>
      read(async (tx) => {
        const machine = await tx.get("machines", base)
        if (machine === undefined) return null
        const kept = await tx.get("automations", machine.id)
        const list = automationListSchema.safeParse(kept)
        if (kept === undefined || !list.success) return null
        const settings = automationSettingsSchema.safeParse(kept.settings)
        return {
          automations: list.data.automations,
          settings: settings.success ? settings.data : null,
          at: kept.at,
        }
      }),
    async saveAutomations(runner, kept) {
      let done = false
      await change(async (tx) => {
        const machine = await tx.get("machines", base)
        if (machine?.id !== runner) return
        // Two tabs write. A read that started earlier is older.
        if (((await tx.get("automations", runner))?.at ?? 0) <= kept.at) {
          await tx.put("automations", [[runner, kept]])
        }
        done = true
      })
      return done
    },
    async clear() {
      if (cleared) return true
      // No write of this page can follow, also when each try below fails.
      closed = true
      const gone =
        (await tryClear(empty)) ||
        (await tryClear(empty)) ||
        // This device may not keep the threads, so all of it goes. The new
        // database has only the count, for a late write of another page.
        (await tryClear(async () => {
          await database.destroy()
          await empty().catch(database.drop)
        }))
      // The next call, or the next page that the machine refuses, tries again.
      if (!gone || cleared) return cleared
      cleared = true
      channel.post(base)
      return true
    },
  }
}

/** The newest rows by their last entry. */
export function newestRows(
  rows: readonly ThreadRow[],
  count: number,
): ThreadRow[] {
  return rows
    .toSorted((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))
    .slice(0, count)
}
