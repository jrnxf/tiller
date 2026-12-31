// The unsent thread that the new thread page has open (draft threads spec 5):
// which one the address names, when it goes to the store of this device, and
// the bytes of its files.
import { mapFileLinks } from "@jrnxf/tiller/chat/protocol"
import { useRouter, useRouterState } from "@tanstack/react-router"
import * as React from "react"

import { unsentStore } from "@/api/unsent-threads"

import type {
  BranchPick,
  ThreadCreate,
  UnsentFields,
  UnsentThread,
} from "@jrnxf/tiller/chat/client"

import type { FileKeep } from "./draft-files"

/** The paths of the new thread page: a wide window, and the phone. */
export type NewThreadPath = "/" | "/threads/new"

/** A change of the page is on the device after this time at most. */
const WRITE_AFTER_MS = 300

/** The draft of one visit of the page. */
export type UnsentSession = {
  id: string
  /** What the store held when the page opened. Null: a fresh thread. */
  kept: UnsentThread | null
  /** The draft that the address names now. */
  at: string | undefined
  /** The key of the "New thread in" that opened it, if one did. */
  press: string | undefined
}

function openSession(
  draft: string | undefined,
  press: string | undefined,
): UnsentSession {
  const kept = draft === undefined ? null : unsentStore.read(draft)
  return { id: kept?.id ?? crypto.randomUUID(), kept, at: draft, press }
}

/**
 * The history entry of the page. An entry of another page does not count: the
 * router names it while this page still shows and waits for the next one.
 */
export function useNewThreadEntry(path: NewThreadPath) {
  const now = useRouterState({ select: (state) => state.location })
  const [entry, setEntry] = React.useState(now)
  if (now !== entry && now.pathname === path) setEntry(now)
  const { draft } = entry.search as { draft?: unknown }
  return {
    draft: typeof draft === "string" ? draft : undefined,
    state: entry.state,
  }
}

/**
 * The draft that the address names. The page of a session keeps its state while
 * the address gets the id. Any other change of the draft is a new session, also
 * "New thread" over an open draft. "New thread in" a project is one too, also
 * over an empty form: the page opens on another machine and folder.
 */
export function useUnsentSession({
  draft,
  state: { startIn },
}: ReturnType<typeof useNewThreadEntry>): UnsentSession {
  const press = startIn?.key
  const [session, setSession] = React.useState(() => openSession(draft, press))
  if (press !== undefined && press !== session.press) {
    setSession(openSession(draft, press))
  } else if (session.at !== draft) {
    const sameOne =
      draft === session.id ||
      // The id of a draft that is gone leaves the address.
      (draft === undefined && session.at !== session.id)
    setSession(sameOne ? { ...session, at: draft } : openSession(draft, press))
  }
  return session
}

/** Why a send made no thread. `moved`: the place changed before it. */
type SendFailure = { error: string; moved?: boolean }

/** How a send ended: the thread of the draft, or why there is none. */
export type SendEnd =
  | { thread: string; search: { machine?: string } }
  | SendFailure

/**
 * The sends that run, by draft. A page that opens the draft again before the
 * end shows the send, and starts no second thread.
 */
const sends = new Map<string, Promise<SendEnd>>()

/**
 * The `thread.create` of each send that failed, by draft. It may have reached the
 * runner, so a Send of the same draft sends it again, also from a later page.
 */
const retries = new Map<string, Retry>()

/** A pick of the branch chip, for one folder of one machine. */
export type BranchAt = { at: string; pick: BranchPick }

/** `place`: where the chip said that the thread starts, if the page knew it. */
type Retry = { command: ThreadCreate; place: BranchAt | null }

/** The place of a send of the draft that failed, also from an earlier page. */
export const sentPlace = (id: string) => retries.get(id)?.place ?? null

/** True: a send of the draft runs in this window. */
export const sendRuns = (id: string) => sends.has(id)

/** Tells the other windows which draft a window sends. */
const SEND_CHANNEL = "tiller-unsent-send"

/** The lock of a send, over all windows of this device. */
const lockName = (id: string) => `${SEND_CHANNEL} ${id}`

/** A window can hear of the end of a send this long after its lock is free. */
const HEAR_MS = 1000

/**
 * Takes the lock of a send. The call it gives frees it, and a window that
 * closes frees it too. Null: another window sends this draft.
 */
function takeLock(id: string): Promise<(() => void) | null> {
  const free = Promise.withResolvers<void>()
  const taken = Promise.withResolvers<(() => void) | null>()
  // A page with no secure context has no locks.
  if (navigator.locks === undefined) return Promise.resolve(() => undefined)
  navigator.locks
    .request(lockName(id), { ifAvailable: true }, (lock) => {
      taken.resolve(lock === null ? null : () => free.resolve())
      return lock === null ? undefined : free.promise
    })
    // A browser that gives no lock stops no send.
    .catch(() => taken.resolve(() => undefined))
  return taken.promise
}

/** True when another window sends this draft now. */
async function sendsElsewhere(id: string): Promise<boolean> {
  if (navigator.locks === undefined || sends.has(id)) return false
  const { held = [] } = await navigator.locks.query()
  return !sends.has(id) && held.some(({ name }) => name === lockName(id))
}

/** Says to each other window that this one has the send of the draft. */
function tellSend(id: string) {
  const channel = new BroadcastChannel(SEND_CHANNEL)
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel takes no origin
  channel.postMessage(id)
  channel.close()
}

/** Waits for the send of another window. True: the thread started. */
async function endElsewhere(id: string): Promise<boolean> {
  await navigator.locks.request(lockName(id), () => undefined)
  if (unsentStore.sent(id)) return true
  // The storage of the other window can come after its lock.
  const { promise, resolve } = Promise.withResolvers<void>()
  const stop = unsentStore.subscribe(() => {
    if (unsentStore.sent(id)) resolve()
  })
  const timer = setTimeout(resolve, HEAR_MS)
  await promise
  clearTimeout(timer)
  stop()
  return unsentStore.sent(id)
}

/** The words of a text, with no names of files. */
const wordsOf = (text: string) =>
  mapFileLinks(text, () => "")
    .replace(/\s+/g, " ")
    .trim()

const sameJson = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b)

/**
 * The fields to write: what this page changed since `base`, over `stored`, so
 * a second window keeps its own changes. The picks that depend on each other
 * go as one.
 */
function mergedFields(
  base: UnsentFields | null,
  stored: UnsentFields | null,
  next: UnsentFields,
): UnsentFields {
  if (base === null || stored === null) return next
  const parts = [
    ({ text }: UnsentFields) => ({ text }),
    ({ files }: UnsentFields) => ({ files }),
    ({ machine, folder, branch }: UnsentFields) => ({
      machine,
      folder,
      branch,
    }),
    ({ provider, model, effort, mode }: UnsentFields) => ({
      provider,
      model,
      effort,
      mode,
    }),
  ]
  const merged = { ...next }
  for (const part of parts) {
    if (sameJson(part(base), part(next))) Object.assign(merged, part(stored))
  }
  // A file adds its name to the text. With no other change here, the words
  // of the other window stay, and `openingText` gives the file its name.
  if (stored.text !== base.text && wordsOf(base.text) === wordsOf(next.text)) {
    merged.text = stored.text
  }
  return merged
}

/** Writes the draft, and stops when it is gone or its thread started. */
function draftWriter(id: string) {
  /** What this page last read from the store or wrote to it. */
  let base: UnsentFields | null = unsentStore.read(id)
  /** The change that is not in the store yet. */
  let next: UnsentFields | null = null
  /** The last change as text: the same fields are no change. */
  let last: string | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let ended = false
  let held = base !== null

  function drop() {
    next = null
    clearTimeout(timer)
    timer = undefined
  }

  function flush() {
    const fields = next
    drop()
    if (fields === null) return
    const merged = mergedFields(base, unsentStore.read(id), fields)
    base = fields
    unsentStore.write(id, merged)
  }

  return {
    change(fields: UnsentFields) {
      if (ended) return
      const json = JSON.stringify(fields)
      if (json === last) return
      last = json
      next = fields
      // The address names the draft at its first content.
      if (unsentStore.read(id) === null) flush()
      else timer ??= setTimeout(flush, WRITE_AFTER_MS)
    },
    flush,
    /** The thread started: nothing makes the draft again. */
    end() {
      ended = true
      drop()
    },
    /**
     * Follows the store. A discard, as from a row, drops the late change.
     * `onSent`: another page or window started the thread.
     */
    follow: (onSent: () => void) =>
      unsentStore.subscribe(() => {
        const holds = unsentStore.read(id) !== null
        const gone = held && !holds
        held = holds
        if (!gone || ended) return
        drop()
        if (!unsentStore.sent(id)) return
        ended = true
        onSent()
      }),
  }
}

const FAILED_ELSEWHERE =
  "Another window tried to send this draft. Look for its thread before you send it again."

/** Keeps the draft of the page on this device, and its id in the address. */
export function useUnsentWrites(
  { id, kept, at }: UnsentSession,
  path: NewThreadPath,
  fields: UnsentFields,
  /** Another window sends this draft. */
  onSending: () => void,
  /** A send of an earlier page or another window ended with no thread. */
  onFailed: (end: SendFailure) => void,
) {
  const router = useRouter()
  const [writer] = React.useState(() => draftWriter(id))
  const mounted = React.useRef(false)

  React.useEffect(() => writer.change(fields))

  /** The words went: a fresh page, so no second Send starts them again. */
  const leave = React.useCallback(() => {
    // The owner can be on the way to another page.
    if (!mounted.current || router.history.location.pathname !== path) return
    void router.navigate({
      to: path,
      search: (search) => ({ ...search, draft: undefined }),
      replace: true,
      resetScroll: false,
    })
  }, [path, router])

  const failed = React.useEffectEvent(onFailed)
  const sendingElsewhere = React.useEffectEvent(onSending)

  React.useEffect(() => {
    mounted.current = true
    const stop = writer.follow(() => {
      // The page of a send that runs in this window opens the thread.
      if (!sends.has(id)) leave()
    })
    const hidden = () => {
      if (document.visibilityState === "hidden") writer.flush()
    }
    window.addEventListener("pagehide", writer.flush)
    document.addEventListener("visibilitychange", hidden)
    return () => {
      mounted.current = false
      window.removeEventListener("pagehide", writer.flush)
      document.removeEventListener("visibilitychange", hidden)
      writer.flush()
      stop()
    }
  }, [writer, id, leave])

  // The send that an earlier page of this draft started.
  const [running] = React.useState(() => sends.get(id))
  React.useEffect(() => {
    let closed = false
    void running?.then((end) => {
      if (closed || router.history.location.pathname !== path) return
      if ("error" in end) {
        failed(end)
        return
      }
      void router.navigate({
        to: "/threads/$threadId",
        params: { threadId: end.thread },
        search: end.search,
        replace: true,
      })
    })
    return () => {
      closed = true
    }
  }, [running, path, router])

  // The send that another window started, before this page or after it.
  React.useEffect(() => {
    let closed = false
    let following = false
    async function follow() {
      if (!(await sendsElsewhere(id)) || closed || following) return
      following = true
      sendingElsewhere()
      const started = await endElsewhere(id)
      following = false
      if (closed) return
      if (started) leave()
      else failed({ error: FAILED_ELSEWHERE })
    }
    // With no answer about the locks, the press of Send asks again.
    const look = () => void follow().catch(() => undefined)
    look()
    const channel = new BroadcastChannel(SEND_CHANNEL)
    channel.addEventListener("message", ({ data }) => {
      if (data === id) look()
    })
    return () => {
      closed = true
      channel.close()
    }
  }, [id, leave])

  // A draft has no row while it is open for the first time.
  const fresh = kept === null
  React.useEffect(() => (fresh ? unsentStore.hide(id) : undefined), [fresh, id])

  const empty = fields.text.trim() === "" && fields.files.length === 0
  const wanted = empty && at !== id ? undefined : id
  React.useEffect(() => {
    // The owner can be on the way to another page.
    if (wanted === at || router.history.location.pathname !== path) return
    void router.navigate({
      to: path,
      search: (search) => ({ ...search, draft: wanted }),
      // The page took them when it opened: a draft has its own picks.
      state: ({
        startFocus: _focus,
        noFolder: _none,
        startIn: _in,
        ...state
      }) => state,
      replace: true,
      resetScroll: false,
    })
  }, [wanted, at, path, router])

  return {
    /** The command of the last send, when it can have reached the runner. */
    retry: () => retries.get(id)?.command ?? null,
    /** False: the owner left the page, or is on the way to another one. */
    here: () => mounted.current && router.history.location.pathname === path,
    /**
     * Takes the draft out of the list for the time of a send, so it never
     * shows beside its thread. With a thread at the end, the draft goes for
     * good. `retry`: the command, when no answer came. Null: another window
     * had the send, and this page did what its end asks.
     */
    async sending() {
      const show = unsentStore.hide(id)
      const { promise, resolve } = Promise.withResolvers<SendEnd>()
      sends.set(id, promise)
      const free = await takeLock(id)
      if (free === null || unsentStore.sent(id)) {
        free?.()
        sends.delete(id)
        const started = free !== null || (await endElsewhere(id))
        show()
        resolve({ error: FAILED_ELSEWHERE })
        if (started) leave()
        else if (mounted.current) onFailed({ error: FAILED_ELSEWHERE })
        return null
      }
      tellSend(id)
      return (end: SendEnd, retry?: Retry) => {
        if (retry === undefined) retries.delete(id)
        else retries.set(id, retry)
        if ("thread" in end) {
          writer.end()
          unsentStore.remove(id)
        }
        sends.delete(id)
        free()
        show()
        resolve(end)
      }
    },
  }
}

/**
 * The files that the store does not hold yet, or that it refused. A draft that
 * opens again before a reload still has them.
 */
const unkept = new Map<string, File>()

/** The kept files of a draft, for `useDraftFiles`. */
export function unsentFiles({ id, kept }: UnsentSession): FileKeep {
  return {
    files: kept?.files ?? [],
    put(key, file) {
      const name = `${id} ${key}`
      unkept.set(name, file)
      unsentStore.putFile(id, key, file).then(
        () => unkept.delete(name),
        () => undefined,
      )
    },
    async get(key) {
      return unkept.get(`${id} ${key}`) ?? (await unsentStore.file(id, key))
    },
  }
}
