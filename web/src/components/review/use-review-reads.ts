// The diffs of the review (review screen spec 3.3 and 3.6): each file near
// the view asks for its diff, through the query cache of the app. Every
// answer passes through `keepRead`, so an answer that says the same draws
// nothing again.
//
// A change of the files marks the diffs that can be old (`changed`). Those
// near the view read again at once, and the others when they come near. A
// file that can be a renamed one reads also far from the view, and so do the
// files whose answers name the same old path.
import * as React from "react"

import { createReadQueue } from "./read-queue"
import { queryClient } from "@/api/queries"
import {
  type FileRead,
  type FileReads,
  keepRead,
  type ReviewEvent,
  staleFiles,
  wasUpdated,
} from "@/api/review"

import type { ChangedFile, ChangesView } from "@jrnxf/tiller/chat/client"

import type { ProtocolClient } from "@/api/protocol-client"

/** The time to hold an answer of a closed review. */
const KEEP_MS = 5 * 60_000

/** What the review shows: the thread and the view of its changes. */
type Source = {
  client: ProtocolClient | null
  machine: string
  threadId: string
  view: ChangesView
}

const keyOf = ({ machine, threadId, view }: Source, path: string) => [
  "review-diff",
  machine,
  threadId,
  view,
  path,
]

/**
 * What a refresh found in the diffs near the view. `failed`: one of them was
 * not read, so nothing says that the review is up to date. `left`: the view
 * changed first, or one of the files scrolled away, folded or left the list,
 * so its answer may never come.
 */
export type Refreshed = "same" | "changed" | "failed" | "left"

/** What a render gives to the reads. */
type Render = Source & {
  scope: string
  reads: FileReads
  /** Whether the box of a file shows no diff, so it needs none. */
  closed: (path: string) => boolean
  /** The files that can be renamed ones, each with a stamp. */
  maybe: ReadonlyMap<string, string>
  /** The files whose answers do not agree, each with a stamp of them. */
  claims: ReadonlyMap<string, string>
  /** The files with a viewed mark: they need an answer, also a closed one. */
  marked: ReadonlySet<string>
  onRead: (scope: string, path: string, read: FileRead) => void
}

function createReads(first: Render) {
  let now = first
  /** The files whose answer can be old. */
  let again = new Set(first.reads.keys())
  /** The stamp of `maybe` at the last read of a file. */
  const stamps = new Map<string, string | undefined>()
  /** The stamp of `claims` at the last read of a file. */
  const claimed = new Map<string, string | undefined>()
  /** The reads that run, each with its own signal. */
  const asking = new Map<string, AbortSignal>()
  /** Who waits for the last answer of a file, and if one before it differed. */
  const waits = new Map<
    string,
    { changed: boolean; done: ((found: Refreshed) => void)[] }
  >()
  const settle = (path: string, found: Refreshed) => {
    const wait = waits.get(path)
    if (wait === undefined) return
    waits.delete(path)
    const word = found === "same" && wait.changed ? "changed" : found
    for (const done of wait.done) done(word)
  }

  const ask = async (path: string, signal: AbortSignal) => {
    const { client, threadId, view, scope } = now
    if (client === null) return
    const queryKey = keyOf(now, path)
    const stop = () => {
      void queryClient.cancelQueries({ queryKey, exact: true })
    }
    signal.addEventListener("abort", stop)
    // A change that lands from here on is not in this answer, so its mark
    // stays and the file reads once more.
    const old = again.delete(path)
    asking.set(path, signal)
    stamps.set(path, now.maybe.get(path))
    claimed.set(path, now.claims.get(path))
    const next: FileRead = await queryClient
      .fetchQuery({
        queryKey,
        queryFn: ({ signal: own }) =>
          client.fileDiff(threadId, view, path, own),
        gcTime: KEEP_MS,
        staleTime: 0,
      })
      .catch((error: unknown) => ({
        failed: error instanceof Error ? error.message : String(error),
      }))
    signal.removeEventListener("abort", stop)
    // The file went out of range, or the view changed: this is no answer.
    if (now.scope !== scope) return
    if (asking.get(path) === signal) asking.delete(path)
    if (signal.aborted) {
      if (old) again.add(path)
      stamps.delete(path)
      claimed.delete(path)
      return
    }
    const before = now.reads.get(path)
    const kept = keepRead(before, next)
    const changed =
      before === undefined || (kept !== before && wasUpdated(before, kept))
    const failed = next !== null && typeof next === "object" && "failed" in next
    const found = failed ? "failed" : changed ? "changed" : "same"
    const wait = waits.get(path)
    if (again.has(path) && wait !== undefined) wait.changed ||= changed
    else settle(path, found)
    if (kept === before) return
    // The queue looks again before the next render.
    now = { ...now, reads: new Map(now.reads).set(path, kept) }
    now.onRead(scope, path, kept)
  }

  /** The review needs the answer: it shows the diff, or checks a mark. */
  const needs = (path: string) => now.marked.has(path) || !now.closed(path)

  /** The last answer of the file does not agree with another one. */
  const argues = (path: string) => {
    const claim = now.claims.get(path)
    if (claim === undefined) return false
    return claim !== claimed.get(path) || again.has(path)
  }
  /** The file can be a renamed one, and its last read does not know. */
  const due = (path: string) =>
    argues(path) || now.maybe.get(path) !== stamps.get(path)

  const queue = createReadQueue({
    ask,
    checks: () => {
      const near = new Set(queue.near())
      const hides = (path: string) => now.closed(path) || !near.has(path)
      return [
        ...[...now.marked].filter(now.closed),
        ...[...new Set([...now.claims.keys(), ...now.maybe.keys()])].filter(
          (path) => due(path) && hides(path),
        ),
      ]
    },
    wants: (path) =>
      now.client !== null &&
      (due(path) ||
        (needs(path) &&
          (now.reads.get(path) === undefined || again.has(path)))),
    onLeave: (path) => settle(path, "left"),
  })

  const readAgain = (paths: readonly string[]) => {
    for (const path of paths) again.add(path)
    queue.pump()
  }
  const held = () => new Set([...now.reads.keys(), ...asking.keys()])

  return {
    ...queue,
    readAgain,
    /** Marks the diffs that a change of the files can make old. */
    changed(event: ReviewEvent) {
      const stale = staleFiles(event, held())
      if (stale.size > 0) readAgain([...stale])
    },
    /** Takes the values of a render, and asks for what it needs now. */
    update(render: Render) {
      const moved = render.scope !== now.scope
      now = render
      if (moved) {
        queue.stop()
        again = new Set(render.reads.keys())
        asking.clear()
        stamps.clear()
        claimed.clear()
      }
      // The answers agree again, so the next dispute is a new one.
      for (const path of claimed.keys())
        if (!now.claims.has(path)) claimed.delete(path)
      for (const path of waits.keys())
        if (moved || now.client === null || !needs(path)) settle(path, "left")
      queue.pump()
    },
    /**
     * Reads the diffs near the view again, and the others when they come
     * near. Says what it found in those near the view. It waits for a first
     * read too: before that one, nothing is known to be up to date. The list
     * of the phone shows no diff, so there it waits for the viewed files.
     */
    async refresh(): Promise<Refreshed> {
      if (now.client === null) return "left"
      const near = queue.near().filter(needs)
      const answers = (near.length > 0 ? near : [...now.marked]).map(
        (path) =>
          new Promise<Refreshed>((resolve) => {
            const wait = waits.get(path) ?? { changed: false, done: [] }
            wait.done.push(resolve)
            waits.set(path, wait)
          }),
      )
      readAgain([...held()])
      const found = await Promise.all(answers)
      if (found.includes("left")) return "left"
      if (found.includes("failed")) return "failed"
      return found.includes("changed") ? "changed" : "same"
    },
  }
}

type Held = {
  scope: string
  reads: FileReads
  /**
   * The files with new content that the owner has not looked at yet, each
   * with the count of its changes.
   */
  updated: ReadonlyMap<string, number>
}

export function useReviewReads({
  client,
  machine,
  threadId,
  view,
  files,
  scroller,
}: Source & {
  files: readonly ChangedFile[]
  scroller: HTMLElement | null
}) {
  const source: Source = { client, machine, threadId, view }
  const scope = JSON.stringify([machine, threadId, view])
  // A diff that the review showed a short time ago draws in the first frame.
  const fromCache = (): Held => ({
    scope,
    updated: new Map(),
    reads: new Map(
      files.flatMap(({ path }) => {
        const read = queryClient.getQueryData<FileRead>(keyOf(source, path))
        return read === undefined ? [] : [[path, read] as const]
      }),
    ),
  })
  const [held, setHeld] = React.useState(fromCache)
  let { reads, updated } = held
  if (held.scope !== scope) {
    const next = fromCache()
    ;({ reads, updated } = next)
    setHeld(next)
  }
  const onRead = React.useCallback(
    (of: string, path: string, read: FileRead) =>
      setHeld((before) => {
        if (before.scope !== of) return before
        const reads = new Map(before.reads).set(path, read)
        if (!wasUpdated(before.reads.get(path), read))
          return { ...before, reads }
        const count = (before.updated.get(path) ?? 0) + 1
        return {
          ...before,
          reads,
          updated: new Map(before.updated).set(path, count),
        }
      }),
    [],
  )
  /** The owner looked at a file, so its "Updated" mark goes. */
  const onSeen = React.useCallback(
    (path: string) =>
      setHeld((before) => {
        if (!before.updated.has(path)) return before
        const updated = new Map(before.updated)
        updated.delete(path)
        return { ...before, updated }
      }),
    [],
  )

  const [store] = React.useState(() =>
    createReads({
      ...source,
      scope,
      reads,
      onRead,
      closed: () => false,
      maybe: new Map(),
      claims: new Map(),
      marked: new Set(),
    }),
  )
  React.useEffect(
    () => (scroller === null ? undefined : store.start(scroller)),
    [store, scroller],
  )
  /**
   * Call it in an effect after each render, with the files that show no
   * diff: a file that opens, or a new one of the list, asks for its own.
   */
  const update = (
    closed: (path: string) => boolean,
    marked: ReadonlySet<string>,
    renames: Pick<Render, "maybe" | "claims">,
  ) =>
    store.update({
      ...source,
      scope,
      reads,
      onRead,
      closed,
      marked,
      ...renames,
    })
  return {
    reads,
    updated,
    onSeen,
    update,
    changed: store.changed,
    /** Watches the box of a file, or stops with null. */
    watch: store.watch,
    readAgain: store.readAgain,
    refresh: store.refresh,
    /** The scroll jumped, so the files in the view ask at once. */
    land: store.land,
  }
}
