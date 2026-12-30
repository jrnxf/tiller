// The queued messages on their way back to the field (thread screens spec
// 5.6). The machine takes a message out of its queue first, and only then
// the field gets it. Until then the message is here, in the storage of the
// window: a reload, a closed tab or a lost answer must not lose it. The next
// composer of the thread sends the same command again, and the machine
// answers a repeated id with its first answer.
import { z } from "zod"

import {
  queuedDraftSchema,
  queueRemoveSchema,
  type Command,
  type QueuedDraft,
} from "../protocol"

import type { StoragePort } from "./threads"

const EDITS_KEY = "tiller.thread.queue-edits.v1"

const editSchema = z.object({
  message: queuedDraftSchema,
  command: queueRemoveSchema,
})

/** A queued message on its way back to the field, with its `queue.remove`. */
export type QueueEdit = {
  message: QueuedDraft
  command: Command
}

export type QueueEditStore = {
  /** The edits of a thread that did not end. */
  of(thread: string): readonly QueueEdit[]
  /** False: the storage did not take it, so the message must stay queued. */
  keep(edit: QueueEdit): boolean
  /** True for the one caller that takes the edit out. */
  drop(edit: QueueEdit): boolean
  has(edit: QueueEdit): boolean
  /**
   * Runs `work` in one window at a time for an edit. The window that made the
   * edit keeps it until the answer, and another one goes on when it closes.
   * Null when `signal` ended the wait.
   */
  alone<T>(
    edit: QueueEdit,
    signal: AbortSignal,
    work: () => Promise<T>,
  ): Promise<T | null>
}

export function queueEditStore(
  storage: StoragePort,
  // A page with no secure address has no locks. Then `drop` decides alone.
  locks: Pick<LockManager, "request"> | null = (
    globalThis.navigator as Navigator | undefined
  )?.locks ?? null,
): QueueEditStore {
  /** Each edit by the id of its message, as another version wrote it too. */
  function read(): Record<string, unknown> {
    try {
      const all: unknown = JSON.parse(storage.get(EDITS_KEY) ?? "{}")
      return z.record(z.string(), z.unknown()).safeParse(all).data ?? {}
    } catch {
      return {}
    }
  }
  function write(edits: Record<string, unknown>): boolean {
    const next = JSON.stringify(edits)
    try {
      storage.set(EDITS_KEY, next)
      // The storage of the window hides its refusal.
      return storage.get(EDITS_KEY) === next
    } catch {
      return false
    }
  }
  const has = (edit: QueueEdit) => Object.hasOwn(read(), edit.message.id)

  return {
    of: (thread) =>
      Object.values(read()).flatMap((value) => {
        const edit = editSchema.safeParse(value).data
        return edit?.command.thread === thread ? [edit] : []
      }),
    keep: (edit) => write({ ...read(), [edit.message.id]: edit }),
    drop(edit) {
      const { [edit.message.id]: mine, ...rest } = read()
      return mine !== undefined && write(rest)
    },
    has,
    async alone(edit, signal, work) {
      if (locks === null) return work()
      try {
        return await locks.request(
          `${EDITS_KEY} ${edit.message.id}`,
          { signal },
          work,
        )
      } catch (failure) {
        if (signal.aborted) return null
        throw failure
      }
    },
  }
}
