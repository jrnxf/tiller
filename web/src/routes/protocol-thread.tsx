// The page of a thread of the protocol source. One route,
// `/threads/$threadId`, serves each thread: the thread source decides if an
// id opens the thread view or the run page (thread screens spec 6.3, item
// 8). The thread route opens this page when the source holds the id.
import { HOST_RUNNER, type ThreadRow } from "@jrnxf/tiller/chat/client"
import { useQuery } from "@tanstack/react-query"
import { useRouterState } from "@tanstack/react-router"
import * as React from "react"

import {
  hubArchivedThreadsQuery,
  hubThreadsQuery,
  protocolArchivedThreadsQuery,
  protocolInfoQuery,
  protocolThreadsQuery,
} from "@/api/protocol-source"
import { RunSkeleton } from "@/app/skeletons"
import { useThreadList, useThreadListSnapshot } from "@/app/thread-list"
import { SendArrival, THREAD_STAGE } from "@/components/new-thread/send-motion"
import { threadFaceKey } from "@/components/run/kept-face"
import {
  blocksThread,
  RunnerDownNotice,
  useRunnerView,
} from "@/components/runner-state"
import {
  blocksHubThread,
  HubDownNotice,
  HubLine,
} from "@/components/thread/hub-line"
import { TerminalDrawer } from "@/components/thread/terminal-drawer"
import { ThreadActionsProvider } from "@/components/thread/thread-actions"
import { ThreadCards } from "@/components/thread/thread-cards"
import { ThreadComposer } from "@/components/thread/thread-composer"
import { ThreadPanel } from "@/components/thread/thread-panel"
import { ThreadPlanLine } from "@/components/thread/thread-plan-line"
import { ThreadView, ThreadViewSkeleton } from "@/components/thread/thread-view"

import type { ProtocolClient } from "@/api/protocol-client"

export function ProtocolThreadPage({
  client,
  kind,
  found,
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
  /** The summary that the route found, for a thread that no list names. */
  found?: ThreadRow | undefined
  threadId: string
}) {
  // The info and the summaries come from the thread list of the window,
  // which follows the source: they keep their last value while the source
  // is down, and a pull request that changes shows at once. The summaries
  // give the panel the pull requests (a gap field) and the child threads.
  const snapshot = useThreadListSnapshot()
  const runner = snapshot.sources.find(
    (state) => state.config.kind === "runner",
  )
  const own = snapshot.sources.find((state) => state.config.kind === kind)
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
  const info =
    kind === "hub" ? (own?.info ?? null) : (runner?.info ?? infoAtLoad ?? null)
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
    !inList && Boolean(archivedAtLoad?.some((one) => one.id === threadId))
  React.useEffect(
    () => (followsArchived ? list.followArchived() : undefined),
    [list, followsArchived],
  )
  const listLoaded = own?.loaded === true
  const summaries = React.useMemo(() => {
    const atLoad: readonly ThreadRow[] = listLoaded
      ? []
      : [...(archivedAtLoad ?? []), ...(threadsAtLoad ?? [])]
    const byId = new Map(
      [
        ...(found === undefined ? [] : [found]),
        ...atLoad,
        ...[...snapshot.archived, ...snapshot.all]
          .filter((thread) => thread.sourceKind === kind)
          .map((thread) => thread.summary),
      ].map((summary) => [summary.id, summary]),
    )
    return [...byId.values()]
  }, [
    kind,
    found,
    listLoaded,
    archivedAtLoad,
    threadsAtLoad,
    snapshot.all,
    snapshot.archived,
  ])
  const runnerView = useRunnerView()
  const blocks =
    kind === "hub" ? blocksHubThread(own) : blocksThread(runnerView)
  const down = !blocks ? undefined : kind === "hub" ? (
    <HubDownNotice />
  ) : (
    <RunnerDownNotice view={runnerView} />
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
      // Only the runner of this Mac serves terminals: a hub answers 404.
      ...(kind === "runner"
        ? { terminal: <TerminalDrawer client={client} threadId={threadId} /> }
        : {}),
    }),
    [client, kind, threadId, summaries, summary?.pending],
  )
  const withDown = down === undefined ? slots : { ...slots, down }
  // A hit of the log search opens the thread at its entry.
  const openAt = useRouterState({ select: (s) => s.location.state.openAt })
  return (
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
        />
        <SendArrival threadId={threadId} stage={THREAD_STAGE} />
      </div>
    </ThreadActionsProvider>
  )
}

/**
 * The pending page of the thread route, in the shape of the page that will
 * open: the thread view for a thread of the runner or of the copy of the
 * hub, else the run page. A tap on a row knows the source of its thread at
 * once. Until the lists of the sources are known, the page stays blank, so
 * the owner never sees one skeleton swap for another.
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
  const row = [...snapshot.all, ...snapshot.archived].find(
    (thread) => thread.summary.id === threadId,
  )
  if (row !== undefined) {
    return row.place === "host" ? (
      <RunSkeleton faceKey={threadFaceKey(threadId)} />
    ) : (
      <ThreadViewSkeleton threadId={threadId} />
    )
  }
  // A host thread rides in the hub list, but it opens in the run page.
  const holds = (list: readonly { id: string; runner: string }[] | undefined) =>
    list?.some(
      (thread) => thread.runner !== HOST_RUNNER && thread.id === threadId,
    ) ?? false
  if ([threads, archived, hubThreads, hubArchived].some(holds)) {
    return <ThreadViewSkeleton threadId={threadId} />
  }
  if (
    threads === undefined ||
    archived === undefined ||
    hubThreads === undefined ||
    hubArchived === undefined
  ) {
    return <div aria-busy className="h-full" />
  }
  return <RunSkeleton faceKey={threadFaceKey(threadId)} />
}
