// What the owner saw of the open thread, in the window of the Mac app. A
// thread in front of an owner who makes no input can be one that they read, or
// one that they left a moment ago. Only an input after an entry came says that
// they saw it. Until then the lists show the thread as seen, the source gets
// no seen mark, and the runner holds the push back (protocol 5.16).
import { machineId } from "@/lib/machine-id"
import {
  followOwner,
  type Owner,
  type OwnerShell,
  whenOwnerInFront,
} from "@/lib/owner-here"

import type { ThreadList } from "@jrnxf/tiller/chat/client"

type Look = { seq: number; at: number }

type Waiting = {
  /** The looks with no input since, oldest first. */
  looks: Look[]
  /** Runs when the owner counts as away before their next input. */
  away: () => void
}

/** By thread. The owner can go to another thread: that is an input too. */
const waiting = new Map<string, Waiting>()

type Open = {
  list: ThreadList
  shell: OwnerShell
  thread: string
  /** The thread does not work now, so it can have a push to hold back. */
  asks: boolean
}

function warn(error: unknown): void {
  console.warn(`[seen] no write: ${String(error)}`)
}

function lookAt(
  { list, shell, thread, asks }: Open,
  owner: Owner,
  since: number,
  away: () => void,
): void {
  const seq = list.look(thread)
  if (seq === null) return
  const window = machineId()
  if (asks) {
    const ms = Math.max(Math.round(owner.awayAt - performance.now()), 1)
    list.holdPush(thread, seq, { window, ms }).catch(warn)
  }

  const known = waiting.get(thread)
  const looks = known?.looks ?? []
  // A thread that works gives many entries a second. One look is enough for
  // each second.
  const before = looks.at(-1)
  if (before && Math.floor(before.at / 1000) === Math.floor(since / 1000)) {
    looks.pop()
  }
  looks.push({ seq, at: since })
  if (known !== undefined) {
    known.away = away
    return
  }
  const mine: Waiting = { looks, away }
  waiting.set(thread, mine)
  const stop = followOwner(shell, (now) => {
    if (now === null) {
      end()
      const last = looks.at(-1)?.seq ?? seq
      list.holdPush(thread, last, { window, ms: 0 }).catch(warn)
      mine.away()
      return
    }
    const seen = looks.findLast((look) => look.at <= now.inputAt)
    if (seen === undefined) return
    looks.splice(0, looks.indexOf(seen) + 1)
    if (looks.length === 0) end()
    // The local mark is kept. Only a source write can fail.
    list.markSeen(thread, seen.seq).catch(() => {})
  })
  const end = () => {
    stop()
    waiting.delete(thread)
  }
}

/**
 * The end of a thread is in view of the window in front. The thread counts as
 * seen at the first input of the owner from now on. The returned function ends
 * the wait for an owner who is away, not the wait for that input.
 */
export function markWhenRead(open: Open): () => void {
  const since = performance.now()
  let ended = false
  let stop: (() => void) | null = null
  const wait = () => {
    if (ended) return
    stop = whenOwnerInFront(open.shell, (owner) =>
      lookAt(open, owner, since, wait),
    )
  }
  wait()
  return () => {
    ended = true
    stop?.()
  }
}
