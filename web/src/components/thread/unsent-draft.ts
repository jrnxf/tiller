// The unsent thread that the new thread page has open (draft threads spec 5):
// which one the address names, when it goes to the store of this device, and
// the bytes of its files.
import { useRouter, useRouterState } from "@tanstack/react-router"
import * as React from "react"

import { unsentStore } from "@/api/unsent-threads"

import type { UnsentFields, UnsentThread } from "@jrnxf/tiller/chat/client"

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
}

function openSession(draft: string | undefined): UnsentSession {
  const kept = draft === undefined ? null : unsentStore.read(draft)
  return { id: kept?.id ?? crypto.randomUUID(), kept, at: draft }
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
 * "New thread" over an open draft.
 */
export function useUnsentSession(draft: string | undefined): UnsentSession {
  const [session, setSession] = React.useState(() => openSession(draft))
  if (session.at !== draft) {
    const sameOne =
      draft === session.id ||
      // The id of a draft that is gone leaves the address.
      (draft === undefined && session.at !== session.id)
    setSession(sameOne ? { ...session, at: draft } : openSession(draft))
  }
  return session
}

/** Writes the draft, and stops when it is gone or its thread started. */
function draftWriter(id: string) {
  /** The change that is not in the store yet. */
  let next: UnsentFields | null = null
  /** The last change as text: the same fields are no change. */
  let last: string | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let ended = false
  let held = unsentStore.read(id) !== null

  function drop() {
    next = null
    clearTimeout(timer)
    timer = undefined
  }

  function flush() {
    const fields = next
    drop()
    if (fields !== null) unsentStore.write(id, fields)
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
    /** Follows the store. A discard, as from a row, drops the late change. */
    follow: () =>
      unsentStore.subscribe(() => {
        const holds = unsentStore.read(id) !== null
        if (held && !holds) drop()
        held = holds
      }),
  }
}

/** Keeps the draft of the page on this device, and its id in the address. */
export function useUnsentWrites(
  { id, kept, at }: UnsentSession,
  path: NewThreadPath,
  fields: UnsentFields,
) {
  const router = useRouter()
  const [writer] = React.useState(() => draftWriter(id))
  const mounted = React.useRef(false)

  React.useEffect(() => writer.change(fields))

  React.useEffect(() => {
    mounted.current = true
    const stop = writer.follow()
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
  }, [writer])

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
      // The page took both when it opened: a draft has its own picks.
      state: ({ startFocus: _focus, noFolder: _none, ...state }) => state,
      replace: true,
      resetScroll: false,
    })
  }, [wanted, at, path, router])

  return {
    /** False: the owner left the page, or is on the way to another one. */
    here: () => mounted.current && router.history.location.pathname === path,
    /**
     * Takes the draft out of the list for the time of a send, so it never
     * shows beside its thread. `started`: the draft goes for good.
     */
    sending() {
      const show = unsentStore.hide(id)
      return (started: boolean) => {
        if (started) {
          writer.end()
          unsentStore.remove(id)
        }
        show()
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
