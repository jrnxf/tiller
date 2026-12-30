// The row of a message that the owner did not write (tools for threads spec
// 5.8): in a turn, and while it waits on this device.
import {
  type NoticeFrom,
  type ThreadNotice,
  type ThreadRow,
} from "@jrnxf/tiller/chat/client"
import { plainTitle } from "@jrnxf/tiller/chat/protocol"
import { Link } from "@tanstack/react-router"
import {
  ClockIcon,
  GitForkIcon,
  GitPullRequestIcon,
  WrenchIcon,
} from "lucide-react"
import * as React from "react"

import { useThreadListSnapshot } from "@/app/thread-list"

/** The summaries of the thread list by id, for the live marks of children. */
export function useSummaries(): ReadonlyMap<string, ThreadRow> {
  const { all } = useThreadListSnapshot()
  return React.useMemo(
    () => new Map(all.map(({ summary }) => [summary.id, summary])),
    [all],
  )
}

/**
 * "From <thread title>" with a link, "From the watch of #421" or "From the
 * automation Morning triage", over the stored text (spec 5.8). It sits on
 * the left with a rule, not in the bubble of the owner, so it never reads as
 * the owner's words. `children` go under the text.
 */
export function NoticeRow({
  notice,
  summaries,
  children,
}: {
  notice: ThreadNotice
  summaries: ReadonlyMap<string, ThreadRow>
  children?: React.ReactNode
}) {
  return (
    <div
      data-slot="thread-notice"
      data-from={notice.from.kind}
      className="flex flex-col gap-1 border-l-2 border-border pl-3"
    >
      <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <NoticeHead from={notice.from} summaries={summaries} />
      </p>
      <p
        // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
        className="text-[13.5px]/[21px] wrap-break-word whitespace-pre-wrap text-soft-foreground"
      >
        {notice.text}
      </p>
      {children}
    </div>
  )
}

function threadTitle(
  thread: string,
  summaries: ReadonlyMap<string, ThreadRow>,
): string {
  return plainTitle(summaries.get(thread)?.title) ?? "a thread"
}

/** The sender of a queued message that the owner did not write. */
export function QueueSender({ from }: { from: NoticeFrom }) {
  const summaries = useSummaries()
  return (
    <span className="max-w-1/2 shrink-0 self-center truncate meta-size text-muted-foreground">
      {noticeLabel(from, summaries)}
    </span>
  )
}

/** The sender of a notice in words, for a place with no room for a link. */
function noticeLabel(
  from: NoticeFrom,
  summaries: ReadonlyMap<string, ThreadRow>,
): string {
  switch (from.kind) {
    case "watch":
      return `From the watch of #${from.number}`
    case "automation":
      return `From the automation ${from.name}`
    case "thread":
      return `From ${threadTitle(from.thread, summaries)}`
    case "other":
      return "From another sender, not you"
  }
}

function NoticeHead({
  from,
  summaries,
}: {
  from: NoticeFrom
  summaries: ReadonlyMap<string, ThreadRow>
}) {
  if (from.kind === "watch") {
    return (
      <>
        <GitPullRequestIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{noticeLabel(from, summaries)}</span>
      </>
    )
  }
  if (from.kind === "automation") {
    return (
      <>
        <ClockIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{noticeLabel(from, summaries)}</span>
      </>
    )
  }
  if (from.kind === "thread") {
    const title = threadTitle(from.thread, summaries)
    return (
      <>
        <GitForkIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0">From</span>
        <Link
          to="/threads/$threadId"
          params={{ threadId: from.thread }}
          className="min-w-0 truncate font-medium text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
        >
          {title}
        </Link>
      </>
    )
  }
  return (
    <>
      <WrenchIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{noticeLabel(from, summaries)}</span>
    </>
  )
}
