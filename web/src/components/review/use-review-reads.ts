// The diffs of the review (review screen spec 3.3 and 3.6): each file near
// the view asks for its diff, through the query cache of the app. Every
// answer passes through `keepRead`, so an answer that says the same draws
// nothing again.
//
// The live changes (issue 07) add to this file: `readAgain` takes the paths
// that `staleFiles` gives.
import * as React from "react"

import { createReadQueue } from "./read-queue"
import { queryClient } from "@/api/queries"
import {
  type FileRead,
  type FileReads,
  keepRead,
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
 * changed first, so the answer is about files that no longer show.
 */
export type Refreshed = "same" | "changed" | "failed" | "left"

/** What a render gives to the reads. */
type Render = Source & {
  scope: string
  reads: FileReads
  /** Whether the box of a file shows no diff, so it needs none. */
  closed: (path: string) => boolean
  /** The files with a viewed mark: they need an answer, also a closed one. */
  marked: ReadonlySet<string>
  onRead: (scope: string, path: string, read: FileRead) => void
}

function createReads(first: Render) {
  let now = first
  /** The files whose answer can be old. */
  let again = new Set(first.reads.keys())
  const waits = new Map<string, ((found: Refreshed) => void)[]>()

  const ask = async (path: string, signal: AbortSignal) => {
    const { client, threadId, view, scope } = now
    if (client === null) return
    const queryKey = keyOf(now, path)
    const stop = () => {
      void queryClient.cancelQueries({ queryKey, exact: true })
    }
    signal.addEventListener("abort", stop)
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
    if (signal.aborted || now.scope !== scope) return
    const before = now.reads.get(path)
    const kept = keepRead(before, next)
    again.delete(path)
    const changed =
      before === undefined || (kept !== before && wasUpdated(before, kept))
    const failed = next !== null && typeof next === "object" && "failed" in next
    const found = failed ? "failed" : changed ? "changed" : "same"
    for (const done of waits.get(path) ?? []) done(found)
    waits.delete(path)
    if (kept === before) return
    // The queue looks again before the next render.
    now = { ...now, reads: new Map(now.reads).set(path, kept) }
    now.onRead(scope, path, kept)
  }

  /** The review needs the answer: it shows the diff, or checks a mark. */
  const needs = (path: string) => now.marked.has(path) || !now.closed(path)

  const queue = createReadQueue({
    ask,
    checks: () => [...now.marked].filter(now.closed),
    wants: (path) =>
      now.client !== null &&
      needs(path) &&
      (now.reads.get(path) === undefined || again.has(path)),
  })

  const readAgain = (paths: readonly string[]) => {
    for (const path of paths) again.add(path)
    queue.pump()
  }

  return {
    ...queue,
    readAgain,
    /** Takes the values of a render, and asks for what it needs now. */
    update(render: Render) {
      const moved = render.scope !== now.scope
      now = render
      if (moved) {
        queue.stop()
        again = new Set(render.reads.keys())
        for (const done of [...waits.values()].flat()) done("left")
        waits.clear()
      }
      queue.pump()
    },
    /**
     * Reads the diffs near the view again, and the others when they come
     * near. Says what it found in those near the view. It waits for a first
     * read too: before that one, nothing is known to be up to date.
     */
    async refresh(): Promise<Refreshed> {
      const near = queue.near().filter(needs)
      const answers = near.map(
        (path) =>
          new Promise<Refreshed>((resolve) => {
            waits.set(path, [...(waits.get(path) ?? []), resolve])
          }),
      )
      readAgain([...now.reads.keys()])
      const found = await Promise.all(answers)
      if (found.includes("left")) return "left"
      if (found.includes("failed")) return "failed"
      return found.includes("changed") ? "changed" : "same"
    },
  }
}

type Held = { scope: string; reads: FileReads }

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
    reads: new Map(
      files.flatMap(({ path }) => {
        const read = queryClient.getQueryData<FileRead>(keyOf(source, path))
        return read === undefined ? [] : [[path, read] as const]
      }),
    ),
  })
  const [held, setHeld] = React.useState(fromCache)
  let { reads } = held
  if (held.scope !== scope) {
    const next = fromCache()
    ;({ reads } = next)
    setHeld(next)
  }
  const onRead = React.useCallback(
    (of: string, path: string, read: FileRead) =>
      setHeld((before) =>
        before.scope === of
          ? { scope: of, reads: new Map(before.reads).set(path, read) }
          : before,
      ),
    [],
  )

  const [store] = React.useState(() =>
    createReads({
      ...source,
      scope,
      reads,
      onRead,
      closed: () => false,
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
  ) => store.update({ ...source, scope, reads, onRead, closed, marked })
  return {
    reads,
    update,
    /** Watches the box of a file, or stops with null. */
    watch: store.watch,
    readAgain: store.readAgain,
    refresh: store.refresh,
    /** The scroll jumped, so the files in the view ask at once. */
    land: store.land,
  }
}
