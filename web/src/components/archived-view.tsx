// The Archived view (desktop shell spec 5.17, issue 11): the archived
// threads, in place of the thin sidebar. The palette entry "Archived
// threads" opens it, and Esc or the back button goes back to the list. Its
// row menu gives Unarchive in place of Archive, so an archived thread can
// always come back. The default list leaves archived threads out, so the
// view follows `archived=only` of each source while it is open (thread
// protocol 5.21).
import {
  providerLabelOf,
  titleOf,
  type ListThread,
} from "@jrnxf/tiller/chat/client"
import { Link } from "@tanstack/react-router"
import { ArrowLeftIcon } from "lucide-react"
import * as React from "react"

import { useThreadModel } from "@/api/thread-model"
import { useThreadList, useThreadListSnapshot } from "@/app/thread-list"
import { AgentMark } from "@/components/agent-mark"
import { PlaceLabel } from "@/components/place-chip"
import { RowMenu } from "@/components/row-menu"
import {
  blocksThread,
  RunnerBanner,
  useRunnerView,
  useRunnerViews,
} from "@/components/runner-state"
import { Skeleton } from "@/components/ui/skeleton"
import { SidebarTop } from "@/components/window-bar"
import { OPEN_ROW } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

function ArchivedRow({
  thread,
  selected,
  onNavigate,
}: {
  thread: ListThread
  selected: boolean
  onNavigate?: () => void
}) {
  const { summary } = thread
  const model = useThreadModel(thread)
  return (
    <div data-slot="thread-row" className="group/row relative grid">
      <Link
        to="/threads/$threadId"
        params={{ threadId: summary.id }}
        onClick={onNavigate}
        data-slot="archived-row"
        data-thread={summary.id}
        data-selected={selected || undefined}
        aria-current={selected ? "page" : undefined}
        {...{ [OPEN_ROW]: selected || undefined }}
        className="col-start-1 row-start-1 flex min-w-0 flex-col gap-1 rounded-md px-2 py-2 outline-none hover:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50 data-selected:bg-sidebar-accent"
      >
        <span className="flex h-5 min-w-0 items-center">
          <span className="truncate text-sm text-foreground">
            {titleOf(summary)}
          </span>
        </span>
        <span className="flex h-4 min-w-0 items-center gap-2">
          <PlaceLabel thread={thread} />
          <AgentMark
            provider={summary.provider}
            title={`${providerLabelOf(summary.provider)} · ${model}`}
            className="ml-auto"
          />
        </span>
      </Link>
      <div
        data-slot="row-actions"
        className="absolute top-1 right-1 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-aria-expanded:opacity-100"
      >
        <RowMenu thread={thread} />
      </div>
    </div>
  )
}

/** Rows in the shape of archived rows, while the list loads. */
function SkeletonRows() {
  return (
    <div
      data-slot="archived-skeleton"
      aria-hidden
      className="flex flex-col gap-0.5"
    >
      {[0, 1, 2, 3].map((n) => (
        <div key={n} className="flex flex-col gap-1 px-2 py-2">
          <div className="flex h-5 items-center">
            <Skeleton className={cn("h-3.5", n % 2 === 0 ? "w-40" : "w-32")} />
          </div>
          <div className="flex h-4 items-center gap-1.5">
            <Skeleton className="size-3.5" />
            <Skeleton className="h-3 w-8" />
            <Skeleton shape="mark" className="ml-auto size-3" />
          </div>
        </div>
      ))}
    </div>
  )
}

export function ArchivedView({
  selectedThread,
  onBack,
  onNavigate,
  className,
}: {
  selectedThread: string | undefined
  onBack: () => void
  onNavigate?: () => void
  className?: string
}) {
  const list = useThreadList()
  React.useEffect(() => list.followArchived(), [list])
  const snapshot = useThreadListSnapshot()
  const { archived } = snapshot
  // While the runner is down, the line of the runner says why the view is
  // empty, as over the list: no skeleton that never ends, and no "No
  // archived threads." after a read that failed.
  const runner = useRunnerView()
  const views = useRunnerViews()
  const back = React.useRef<HTMLButtonElement>(null)
  // The view takes the focus, so Esc and the keys of the list reach it.
  React.useEffect(() => {
    back.current?.focus({ preventScroll: true })
  }, [])
  return (
    <div
      data-slot="archived-view"
      className={cn(
        "flex min-h-0 flex-col bg-sidebar text-ui leading-5",
        className,
      )}
    >
      <SidebarTop />
      {/* Its own row, as Search has in the thread list: next to the window
          corner, the shell leaves too little room for the words. */}
      <div
        data-slot="archived-head"
        className="mt-1.5 flex h-8 shrink-0 items-center gap-1.5 pr-4 pl-3"
      >
        <button
          ref={back}
          type="button"
          data-slot="archived-back"
          onClick={onBack}
          aria-label="Back to the threads"
          title="Back to the threads (Esc)"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-4"
        >
          <ArrowLeftIcon aria-hidden />
        </button>
        <span className="text-ui font-semibold">Archived</span>
        {archived.length > 0 && (
          <span className="ml-auto meta-size text-muted-foreground num">
            {archived.length}
          </span>
        )}
      </div>
      <RunnerBanner />
      <nav
        aria-label="Archived threads"
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3"
      >
        {!snapshot.archivedLoaded
          ? !blocksThread(runner) && <SkeletonRows />
          : archived.length === 0
            ? [...views.values()].every(({ state }) => state === "ok") && (
                <p
                  data-slot="archived-empty"
                  className="px-2 py-1 text-xs text-muted-foreground"
                >
                  No archived threads.
                </p>
              )
            : archived.map((thread) => (
                <ArchivedRow
                  key={`${thread.source}:${thread.summary.id}`}
                  thread={thread}
                  selected={thread.summary.id === selectedThread}
                  onNavigate={onNavigate}
                />
              ))}
      </nav>
    </div>
  )
}
