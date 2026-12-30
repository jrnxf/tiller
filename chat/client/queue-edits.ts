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

/** The answer counts as lost after this time. Then the command goes again. */
const ANSWER_MS = 5000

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
  /** Drops the edits of a deleted thread: no composer ends them. */
  forget(thread: string): void
  /**
   * Sends the command until the machine answers. One window at a time does
   * it for an edit, also between two sends: the window that made the edit has
   * the words that belong with it, so another one goes on only when this one
   * is gone. It resolves when the edit ended, here or in another window, or
   * when `signal` ended the work.
   */
  take<Answer>(edit: QueueEdit, how: TakeEdit<Answer>): Promise<void>
}

export type TakeEdit<Answer> = {
  /** Ends the work. The edit stays, for the next window. */
  signal: AbortSignal
  /** Sends the command once. `lost`: no sure answer came. */
  ask: () => Promise<Answer | "lost">
  /**
   * No answer came in time. It goes again after a time, or at a sign. Also
   * when another window has the edit and does not end it in that time.
   */
  onLost: () => void
  /** Hears each sign that the machine is back. Gives the unsubscribe. */
  onSign: (again: () => void) => () => void
  /** The answer. The edit left the storage just before the call. */
  onAnswer: (answer: Answer) => void
}

export function queueEditStore(
  storage: StoragePort,
  // A page with no secure address has no locks. Then the first answer wins.
  locks: Pick<LockManager, "request"> | null = (
    globalThis.navigator as Navigator | undefined
  )?.locks ?? null,
  answerMs = ANSWER_MS,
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
  /** True for the one caller that takes the edit out. */
  function drop(edit: QueueEdit): boolean {
    const { [edit.message.id]: mine, ...rest } = read()
    return mine !== undefined && write(rest)
  }

  async function askOn<Answer>(
    edit: QueueEdit,
    { signal, ask, onLost, onSign, onAnswer }: TakeEdit<Answer>,
  ): Promise<void> {
    // A slow answer to an earlier send counts too: it is the same one.
    const got: { answer?: { value: Answer } } = {}
    let resting = false
    let wake: (() => void) | null = null
    const pause = () =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, answerMs)
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
        if (signal.aborted) resolve()
      })
    const end = () => wake?.()
    signal.addEventListener("abort", end)
    const quiet = onSign(() => {
      if (resting) wake?.()
    })
    try {
      while (!signal.aborted && has(edit)) {
        void ask().then((value) => {
          if (value !== "lost") got.answer ??= { value }
          wake?.()
        })
        await pause()
        if (got.answer === undefined && !signal.aborted) {
          onLost()
          resting = true
          await pause()
          resting = false
        }
        // The next window asks again, and gets the same answer.
        if (signal.aborted) return
        if (got.answer !== undefined) {
          if (drop(edit)) onAnswer(got.answer.value)
          return
        }
      }
    } finally {
      quiet()
      signal.removeEventListener("abort", end)
    }
  }

  const of = (thread: string) =>
    Object.values(read()).flatMap((value) => {
      const edit = editSchema.safeParse(value).data
      return edit?.command.thread === thread ? [edit] : []
    })

  return {
    of,
    forget(thread) {
      for (const edit of of(thread)) drop(edit)
    },
    keep: (edit) => write({ ...read(), [edit.message.id]: edit }),
    async take(edit, how) {
      const { signal } = how
      if (locks === null) return askOn(edit, how)
      // The browser can have stopped the window that has the lock.
      const late = setTimeout(() => {
        if (!signal.aborted) how.onLost()
      }, answerMs)
      try {
        await locks.request(
          `${EDITS_KEY} ${edit.message.id}`,
          { signal },
          () => {
            clearTimeout(late)
            return askOn(edit, how)
          },
        )
      } catch (failure) {
        if (!signal.aborted) throw failure
      } finally {
        clearTimeout(late)
      }
    },
  }
}
