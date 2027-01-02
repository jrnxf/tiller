// The page of a thread of the protocol source. One route,
// `/threads/$threadId`, serves each thread. The route opens this page when a
// thread source holds the id.
import { familyChildrenOf } from "@jrnxf/tiller/chat/client"
import { plainTitle } from "@jrnxf/tiller/chat/protocol"
import { usePrefetchQuery, useQuery } from "@tanstack/react-query"
import { useNavigate, useRouterState } from "@tanstack/react-router"
import * as React from "react"

import { HOME } from "@/api/other-machines"
import {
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
import { ArchivedLine } from "@/components/thread/archived-line"
import {
  DetailsCard,
  threadServersQuery,
  type CardView,
} from "@/components/thread/details-card"
import { FamilySkeleton, FamilyView } from "@/components/thread/family-view"
import { FileViewerProvider } from "@/components/thread/file-viewer"
import { SavedLine } from "@/components/thread/saved-line"
import { TerminalDrawer } from "@/components/thread/terminal-drawer"
import { ThreadActionsProvider } from "@/components/thread/thread-actions"
import { ThreadCards } from "@/components/thread/thread-cards"
import { ThreadComposer } from "@/components/thread/thread-composer"
import { ThreadPanel } from "@/components/thread/thread-panel"
import { ThreadPlanLine } from "@/components/thread/thread-plan-line"
import { ThreadView, ThreadViewSkeleton } from "@/components/thread/thread-view"
import { useReviewRoute } from "@/lib/review-route"
import { atDoor } from "@/lib/shell"
import { useThreadView } from "@/lib/thread-views"
import { ReviewPage, ReviewPending } from "@/routes/review"

import type { SavedLog, ThreadRow } from "@jrnxf/tiller/chat/client"

import type { ProtocolClient } from "@/api/protocol-client"

export function ProtocolThreadPage({
  client,
  machine,
  found,
  saved = null,
  threadId,
}: {
  /** The client that the loader of the route loaded. */
  client: ProtocolClient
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
    ...protocolThreadsQuery,
    enabled: false,
  })
  // The info of the source of the thread: the runner of this Mac names the
  // place ("This Mac").
  const info = own?.info ?? (atHome ? infoAtLoad : null) ?? null
  // The default list leaves archived threads out (protocol 5.21). A thread
  // that a list of the source does not hold follows the archived list while
  // it is open, so its page has its own summary. The list of this device can
  // still hold a thread that was archived since, so the loader finds it there
  // and reads no archived list: the list of the source decides.
  const list = useThreadList()
  const { data: archivedAtLoad } = useQuery({
    ...protocolArchivedThreadsQuery,
    enabled: false,
  })
  const inList = snapshot.all.some((thread) => thread.summary.id === threadId)
  const followsArchived =
    !inList &&
    ((own?.loaded === true && own.saved !== true) ||
      found?.archived === true ||
      Boolean(archivedAtLoad?.some((one) => one.id === threadId)))
  React.useEffect(
    () => (followsArchived ? list.followArchived() : undefined),
    [list, followsArchived],
  )
  const listLoaded = own?.loaded === true
  const listedSummaries = React.useMemo(() => {
    // The reads of the loader are about the home.
    const atLoad: readonly ThreadRow[] =
      listLoaded || !atHome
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
    machine,
    atHome,
    found,
    listLoaded,
    archivedAtLoad,
    threadsAtLoad,
    snapshot.all,
    snapshot.archived,
  ])
  // The thread leaves one list before the other one comes. Its last summary
  // stands in between, so the title does not change.
  const listedSummary = listedSummaries.find(({ id }) => id === threadId)
  const [lastSummary, setLastSummary] = React.useState(listedSummary)
  if (listedSummary !== undefined && listedSummary !== lastSummary) {
    setLastSummary(listedSummary)
  }
  const summary = listedSummary ?? lastSummary
  const summaries = React.useMemo(
    () =>
      listedSummary === undefined && lastSummary !== undefined
        ? [...listedSummaries, lastSummary]
        : listedSummaries,
    [listedSummaries, listedSummary, lastSummary],
  )
  const runnerView = useRunnerView(machine)
  // At the door, the machine can be off for hours. A thread with no copy on
  // this device then says so, not a skeleton that never ends.
  const blocks = isAway(runnerView, machine) || blocksThread(runnerView)
  const down = blocks ? (
    <RunnerDownNotice view={runnerView} machine={machine} />
  ) : undefined
  const source = React.useMemo(
    () => client.thread(threadId),
    [client, threadId],
  )
  // The pages before the tail of the view (thread protocol 5.14), and the
  // summary that gives the title and the place until the first page loads.
  const history = React.useCallback(
    (before: string, signal: AbortSignal, turns?: number) =>
      client.history(threadId, before, signal, turns),
    [client, threadId],
  )
  // The card has its servers in its first frame when they answer before the log.
  usePrefetchQuery(threadServersQuery(client, machine, threadId))
  const pending = summary?.pending
  const branchOf = summary?.branchOf
  const archived = summary?.archived === true
  const archivedAt = summary?.archivedAt
  const slots = React.useMemo(
    () => ({
      cards: (
        <>
          {atDoor && <SavedLine />}
          {/* In the dock, so the conversation keeps its place when it goes. */}
          {archived && (
            <ArchivedLine threadId={threadId} archivedAt={archivedAt} />
          )}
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
          pending={pending}
          branchOf={branchOf}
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
      // machine, and that serves terminals. A door answers 404.
      ...(!atDoor
        ? { terminal: <TerminalDrawer client={client} threadId={threadId} /> }
        : {}),
    }),
    [client, threadId, summaries, pending, branchOf, archived, archivedAt],
  )
  // A thread with child threads has the views of its family (thread family
  // spec 5.2). Until the list comes, no one knows if it has one.
  const { view, show } = useThreadView(threadId)
  const hasChildren = familyChildrenOf(summaries, threadId).length > 0
  const listed = listLoaded || (atHome && threadsAtLoad !== undefined)
  const onFamily = React.useCallback(() => show("tree"), [show])
  const card = React.useCallback(
    (view: CardView) => (
      <DetailsCard
        {...view}
        client={client}
        threadId={threadId}
        summaries={summaries}
        onFamily={onFamily}
      />
    ),
    [client, threadId, summaries, onFamily],
  )
  const { review } = useReviewRoute(threadId)
  // The view under the review waits for its close: a step to the chat would
  // leave the review.
  const noFamily = view !== "chat" && !hasChildren && listed && review === null
  React.useEffect(() => {
    if (noFamily) show("chat", { replace: true })
  }, [noFamily, show])
  const navigate = useNavigate()
  const showChat = (seq?: number) => {
    if (seq === undefined) {
      show("chat")
      return
    }
    void navigate({
      to: "/threads/$threadId",
      params: { threadId },
      search: ({ machine: at }) => (at === undefined ? {} : { machine: at }),
      state: { openAt: { seq, key: crypto.randomUUID() } },
    })
  }
  // While the machine does not answer, no list comes, so the chat shows.
  const family =
    view === "chat" ||
    noFamily ||
    (blocks && !hasChildren) ? undefined : hasChildren ? (
      <FamilyView
        view={view}
        threadId={threadId}
        summaries={summaries}
        needsYou={snapshot.needsYou}
        onChat={showChat}
      />
    ) : (
      <FamilySkeleton view={view} />
    )
  const shownSlots = {
    ...slots,
    card,
    ...(down === undefined ? {} : { down }),
    ...(hasChildren
      ? {
          views: { view, onChange: show },
        }
      : {}),
    ...(family === undefined ? {} : { family }),
    ...(review === null
      ? {}
      : {
          review: (
            <ReviewPage
              client={client}
              machine={machine}
              threadId={threadId}
              summary={summary}
            />
          ),
        }),
  }
  // A hit of the log search opens the thread at its entry.
  const openAt = useRouterState({ select: (s) => s.location.state.openAt })
  return (
    <MachineProvider value={machine}>
      <ThreadActionsProvider
        client={client}
        threadId={threadId}
        folder={summary?.place.folder}
        title={plainTitle(summary?.title) ?? undefined}
      >
        <FileViewerProvider>
          {/* The send of the new thread page plays its last part here. */}
          <div className="relative h-full min-h-0">
            <ThreadView
              source={source}
              history={history}
              summary={summary}
              info={info}
              threadId={threadId}
              slots={shownSlots}
              openAt={openAt}
              saved={saved}
              keepIn={savedThreadsAt(machine)}
            />
            <SendArrival threadId={threadId} />
          </div>
        </FileViewerProvider>
      </ThreadActionsProvider>
    </MachineProvider>
  )
}

/**
 * The pending page of the thread route, in the shape of the thread view. A
 * tap on a row knows its thread at once. An id that no list holds can still
 * be a thread or no thread at all: the page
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
  const { view, show } = useThreadView(threadId)
  const { review } = useReviewRoute(threadId)
  const known = [
    ...[...snapshot.all, ...snapshot.archived].map((thread) => thread.summary),
    ...(threads ?? []),
    ...(archived ?? []),
  ]
  const slots =
    familyChildrenOf(known, threadId).length > 0
      ? {
          views: { view, onChange: show },
          ...(view === "chat"
            ? {}
            : { family: <FamilySkeleton view={view} /> }),
        }
      : {}
  const found = known.find((summary) => summary.id === threadId)
  return found !== undefined ? (
    <ThreadViewSkeleton
      threadId={threadId}
      slots={
        review === null
          ? slots
          : {
              ...slots,
              review: <ReviewPending threadId={threadId} summary={found} />,
            }
      }
    />
  ) : (
    <div aria-busy className="h-full" />
  )
}
