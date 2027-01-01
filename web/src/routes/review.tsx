// The review of a thread, `/threads/<id>/review` (review screen spec 3.1).
// The thread page draws it over the thread view, which stays mounted. So it
// reads the open stream of the thread and opens no second one.
import {
  changesPanel,
  pullRequestPanel,
  runningTurnStart,
  threadStartOf,
  threadTitle,
} from "@jrnxf/tiller/chat/client"
import { plainTitle } from "@jrnxf/tiller/chat/protocol"
import * as React from "react"

import { ReviewDrawer } from "@/components/review/drawer"
import { ReviewScreen } from "@/components/review/review-screen"
import { useThreadView } from "@/components/thread/thread-context"
import {
  FailedMark,
  pullRequestUrl,
  RetryIn,
} from "@/components/thread/thread-panel"
import { useIsPhone } from "@/hooks/use-media-query"
import { useReviewRoute } from "@/lib/review-route"

import type { ThreadSummary } from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "@/api/protocol-client"

export function ReviewPage({
  client,
  machine,
  threadId,
  summary,
}: {
  client: ProtocolClient | null
  machine: string
  threadId: string
  summary: ThreadSummary | undefined
}) {
  const { review, move, enter, leave, putList, close } =
    useReviewRoute(threadId)
  const phone = useIsPhone()
  React.useLayoutEffect(() => {
    if (phone) putList()
  }, [phone, putList])
  // Null until the thread is here. The review then has the shape of its
  // skeleton, and the same parts fill it.
  const log = useThreadView()?.log ?? null
  const session = log?.state ?? null
  const changes = session === null ? "reading" : session.changes
  const picked = review?.changes ?? null
  const panel = React.useMemo(() => {
    const read = changesPanel(changes, picked)
    // The runner leaves the field out for a thread with no folder, and for a
    // folder with no git: no change can come (thread protocol 5.3).
    if (changes !== undefined || read.reading) return read
    return { ...read, empty: "This thread has no git repository." }
  }, [changes, picked])
  const entries = log?.entries
  const prs = summary?.pullRequests
  const pullRequest = React.useMemo(() => {
    if (entries === undefined || prs === undefined) return null
    const { open, items, merged } = pullRequestPanel(prs, {
      running: runningTurnStart(entries),
    })
    const shown = open ?? items[0] ?? merged.at(-1)
    if (shown === undefined) return null
    const place = threadStartOf(entries)?.place ?? summary?.place
    return pullRequestUrl(
      shown.pr.repository ?? place?.repository,
      shown.pr.number,
    )
  }, [entries, prs, summary])
  const title =
    (entries === undefined
      ? plainTitle(summary?.title)
      : threadTitle(entries, summary)) ?? "Thread"
  const error = session?.changesError ?? null

  const screen = (
    <ReviewScreen
      // Another thread starts with no filter.
      key={`${machine} ${threadId}`}
      client={client}
      machine={machine}
      threadId={threadId}
      title={title}
      panel={panel}
      turns={log?.turns}
      failure={
        error === null ? null : (
          <ListFailure
            reading={panel.reading}
            reason={error.reason}
            retryAt={error.retryAt}
            offsetMs={log?.clockOffsetMs ?? 0}
          />
        )
      }
      pullRequest={pullRequest}
      search={review ?? {}}
      onMove={move}
      onEnter={enter}
      onLeave={leave}
      onClose={close}
    />
  )
  return phone ? (
    screen
  ) : (
    <ReviewDrawer threadId={threadId} onClose={close}>
      {screen}
    </ReviewDrawer>
  )
}

/** The review while the thread loads. */
export function ReviewPending({
  threadId,
  summary,
}: {
  threadId: string
  summary: ThreadSummary | undefined
}) {
  return (
    <ReviewPage
      client={null}
      machine=""
      threadId={threadId}
      summary={summary}
    />
  )
}

/** Why the list did not read, and when the runner tries again. */
function ListFailure({
  reading,
  reason,
  retryAt,
  offsetMs,
}: {
  /** No good list came before. */
  reading: boolean
  reason: string
  retryAt: number
  offsetMs: number
}) {
  return (
    <div
      role="alert"
      data-slot="review-failed"
      className={
        reading
          ? "flex h-full flex-col items-center justify-center gap-1 px-6 text-center text-xs text-muted-foreground"
          : "flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-4 py-2 text-xs text-muted-foreground"
      }
    >
      <p className="flex items-center gap-1.5 text-foreground">
        <FailedMark />
        {reading
          ? "Can’t read changes."
          : "Could not read the changes. The list may be old."}
      </p>
      <p className="max-w-prose min-w-0 wrap-anywhere">{reason}</p>
      <RetryIn at={retryAt} offsetMs={offsetMs} />
    </div>
  )
}
