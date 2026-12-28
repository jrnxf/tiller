// The page of a thread of the protocol source. One route,
// `/threads/$threadId`, serves each thread. The route opens this page when a
// thread source holds the id.
import { useQuery } from "@tanstack/react-query"
import { useRouterState } from "@tanstack/react-router"
import * as React from "react"

import { HOME } from "@/api/other-machines"
import {
  hubArchivedThreadsQuery,
  hubThreadsQuery,
  protocolArchivedThreadsQuery,
  protocolInfoQuery,
  protocolThreadsQuery,
} from "@/api/protocol-source"
import { savedThreadsAt } from "@/api/saved-threads"
import { MachineProvider } from "@/app/machine"
import { useThreadList, useThreadListSnapshot } from "@/app/thread-list"
import { SendArrival } from "@/components/new-thread/send-motion"
import {
  blocksThread,
  isAway,
  RunnerDownNotice,
  useRunnerView,
} from "@/components/runner-state"
import {
  blocksHubThread,
  HubDownNotice,
  HubLine,
} from "@/components/thread/hub-line"
import { SavedLine } from "@/components/thread/saved-line"
import { TerminalDrawer } from "@/components/thread/terminal-drawer"
import { ThreadActionsProvider } from "@/components/thread/thread-actions"
import { ThreadCards } from "@/components/thread/thread-cards"
import { ThreadComposer } from "@/components/thread/thread-composer"
import { ThreadPanel } from "@/components/thread/thread-panel"
import { ThreadPlanLine } from "@/components/thread/thread-plan-line"
import { ThreadView, ThreadViewSkeleton } from "@/components/thread/thread-view"
import { atDoor } from "@/lib/shell"

import type { SavedLog, ThreadRow } from "@jrnxf/tiller/chat/client"

import type { ProtocolClient } from "@/api/protocol-client"

export function ProtocolThreadPage({
  client,
  kind,
  machine,
  found,
  saved = null,
  threadId,
}: {
  /** The client that the loader of the route loaded. */
  client: ProtocolClient
  /**
   * The source of the thread: the runner of this Mac, or the copy of the
   * hub for a thread of another Mac or of a Mac that is off (hub copy
   * issue 15).
   */
  kind: "runner" | "hub"
  /** The key of the source of the thread, as in the thread list. */
  machine: string
  /** The summary that the route found, for a thread that no list names. */
  found?: ThreadRow | undefined
  /** The copy of the thread on this device, as the loader read it. */
  saved?: SavedLog | null
  threadId: string
}) {
  // The info and the summaries come from the thread list of the window,
  // which follows the source: they keep their last value while the source
  // is down, and a pull request that changes shows at once. The summaries
  // give the panel the pull requests (a gap field) and the child threads.
  const snapshot = useThreadListSnapshot()
  const own = snapshot.sources.find((state) => state.config.key === machine)
  const atHome = machine === HOME
  // The route loader read the info and the list of the source. Until the
  // thread list loads its own, the page reads those, so the panel draws its
  // pull requests, child threads and place in the first frame, and nothing
  // moves when the list arrives.
  const { data: infoAtLoad } = useQuery({
    ...protocolInfoQuery,
    enabled: false,
  })
  const { data: threadsAtLoad } = useQuery({
    ...(kind === "hub" ? hubThreadsQuery : protocolThreadsQuery),
    enabled: false,
  })
  // The info of the source of the thread: the runner of this Mac names the
  // place ("This Mac"). A thread of the hub is never one of this Mac (the
  // route opens those from the runner), so the info of the hub gives its
  // capabilities, and the owner of its copy names its Mac.
  const info = own?.info ?? (atHome ? infoAtLoad : null) ?? null
  // The default list leaves archived threads out (protocol 5.21). An
  // archived thread that the list does not hold follows the archived list
  // while it is open, so its panel has its own summary.
  const list = useThreadList()
  const { data: archivedAtLoad } = useQuery({
    ...(kind === "hub"
      ? hubArchivedThreadsQuery
      : protocolArchivedThreadsQuery),
    enabled: false,
  })
  const inList = snapshot.all.some((thread) => thread.summary.id === threadId)
  const followsArchived =
    !inList &&
    (found?.archived === true ||
      Boolean(archivedAtLoad?.some((one) => one.id === threadId)))
  React.useEffect(
    () => (followsArchived ? list.followArchived() : undefined),
    [list, followsArchived],
  )
  const listLoaded = own?.loaded === true
  const summaries = React.useMemo(() => {
    // The reads of the loader are about the home or the hub.
    const atLoad: readonly ThreadRow[] =
      listLoaded || (kind === "runner" && !atHome)
        ? []
        : [...(archivedAtLoad ?? []), ...(threadsAtLoad ?? [])]
    const byId = new Map(
      [
        ...(found === undefined ? [] : [found]),
        ...atLoad,
        ...[...snapshot.archived, ...snapshot.all]
          .filter((thread) => thread.source === machine)
          .map((thread) => thread.summary),
      ].map((summary) => [summary.id, summary]),
    )
    return [...byId.values()]
  }, [
    kind,
    machine,
    atHome,
    found,
    listLoaded,
    archivedAtLoad,
    threadsAtLoad,
    snapshot.all,
    snapshot.archived,
  ])
  const runnerView = useRunnerView(machine)
  // At the door, the machine can be off for hours. A thread with no copy on
  // this device then says so, not a skeleton that never ends.
  const blocks =
    kind === "hub"
      ? blocksHubThread(own)
      : isAway(runnerView, machine) || blocksThread(runnerView)
  const down = !blocks ? undefined : kind === "hub" ? (
    <HubDownNotice />
  ) : (
    <RunnerDownNotice view={runnerView} machine={machine} />
  )
  const source = React.useMemo(
    () => client.thread(threadId),
    [client, threadId],
  )
  // The pages before the tail of the view (thread protocol 5.14), and the
  // summary that gives the title and the place until the first page loads.
  const history = React.useCallback(
    (before: string, signal: AbortSignal) =>
      client.history(threadId, before, signal),
    [client, threadId],
  )
  const summary = summaries.find((thread) => thread.id === threadId)
  const slots = React.useMemo(
    () => ({
      // A thread of the hub says first when its Mac is off, or when the
      // hub does not answer: the copy then stops at its last entry.
      cards: (
        <>
          {kind === "hub" && <HubLine threadId={threadId} />}
          {kind === "runner" && atDoor && <SavedLine />}
          <ThreadCards client={client} threadId={threadId} />
        </>
      ),
      planLine: <ThreadPlanLine />,
      // No key here: the route keys this whole page by the thread, so a
      // child-thread link drops the pick and the failure of the thread before.
      // A key on the composer would also repeat the key of the turns that
      // sit beside it in the thread view.
      composer: (
        <ThreadComposer
          client={client}
          threadId={threadId}
          pending={summary?.pending}
        />
      ),
      panel: (
        <ThreadPanel
          client={client}
          threadId={threadId}
          summaries={summaries}
        />
      ),
      // The app reads the socket of the runner, on this Mac and on an added
      // machine, and that serves terminals. A hub and a door answer 404.
      ...(kind === "runner" && !atDoor
        ? { terminal: <TerminalDrawer client={client} threadId={threadId} /> }
        : {}),
    }),
    [client, kind, threadId, summaries, summary?.pending],
  )
  const withDown = down === undefined ? slots : { ...slots, down }
  // A hit of the log search opens the thread at its entry.
  const openAt = useRouterState({ select: (s) => s.location.state.openAt })
  return (
    <MachineProvider value={kind === "hub" ? HOME : machine}>
      <ThreadActionsProvider
        client={client}
        threadId={threadId}
        folder={summary?.place.folder}
        title={summary?.title}
      >
        {/* The send of the new thread page plays its last part here. */}
        <div className="relative h-full min-h-0">
          <ThreadView
            source={source}
            history={history}
            summary={summary}
            info={info}
            threadId={threadId}
            slots={withDown}
            openAt={openAt}
            saved={saved}
            keepIn={kind === "runner" ? savedThreadsAt(machine) : null}
          />
          <SendArrival threadId={threadId} />
        </div>
      </ThreadActionsProvider>
    </MachineProvider>
  )
}

/**
 * The pending page of the thread route, in the shape of the thread view. A
 * tap on a row knows its thread at once. An id that no list holds can still
 * be a thread (one that waits for its Mac) or no thread at all: the page
 * stays blank until the source answers, so the owner never sees a thread
 * take shape and go.
 */
export function ThreadPending({ threadId }: { threadId: string }) {
  const snapshot = useThreadListSnapshot()
  // The loader fetches the lists, then the archived lists when the thread
  // is not in them. This reads the cache only.
  const { data: threads } = useQuery({
    ...protocolThreadsQuery,
    enabled: false,
  })
  const { data: archived } = useQuery({
    ...protocolArchivedThreadsQuery,
    enabled: false,
  })
  const { data: hubThreads } = useQuery({
    ...hubThreadsQuery,
    enabled: false,
  })
  const { data: hubArchived } = useQuery({
    ...hubArchivedThreadsQuery,
    enabled: false,
  })
  const held =
    [...snapshot.all, ...snapshot.archived].some(
      (thread) => thread.summary.id === threadId,
    ) ||
    [threads, archived, hubThreads, hubArchived].some((list) =>
      list?.some((thread) => thread.id === threadId),
    )
  return held ? (
    <ThreadViewSkeleton threadId={threadId} />
  ) : (
    <div aria-busy className="h-full" />
  )
}
