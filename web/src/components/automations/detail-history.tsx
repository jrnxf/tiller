// The history of an automation (automations spec 5.11 and 5.15): one row for
// each run and for each time with no run, newest first, in the pages of the
// machine. A row takes its wide or its narrow form by the width of the list, not
// of the window.
import { Link } from "@tanstack/react-router"
import { ChevronRightIcon, Clock3Icon } from "lucide-react"
import * as React from "react"

import { AgentLine } from "./detail-parts"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

import type { HistoryRow } from "@/api/automation-view"

export type DetailHistoryProps = {
  /** "Runs", or "Pushes" for a reminder, which has no run. */
  title: string
  /** Null: the first page is on its way. */
  rows: readonly HistoryRow[] | null
  /** What the list says with no row. */
  empty: string
  /** How the poll of GitHub goes, in the place of the order. */
  status?: React.ReactNode
  /** The rows hold events, so the column of the state is wider. */
  events?: boolean
  /** The zone of the times, when it is not the zone of the device. */
  zone: string | null
  /** More pages wait at the machine. */
  more: boolean
  loadingMore: boolean
  /** Why the list or its next page did not load, or null. */
  error: string | null
  onMore: () => void
  /** A row that came while the page was open. */
  isNew: (row: HistoryRow) => boolean
  /** The phone draws the rows to its edges, with no card. */
  phone: boolean
}

export function DetailHistory({
  title,
  rows,
  empty,
  status,
  events = false,
  zone,
  more,
  loadingMore,
  error,
  onMore,
  isNew,
  phone,
}: DetailHistoryProps) {
  const heading = React.useId()
  const order = zone === null ? "Newest first" : `Newest first, ${zone}`
  return (
    <section
      aria-labelledby={heading}
      aria-busy={(rows === null && error === null) || undefined}
      data-panel="automation-history"
      data-layout={phone ? "flush" : "card"}
      data-events={events || undefined}
      className={cn(
        "group/history @container/history",
        !phone && "overflow-hidden rounded-xl border bg-card",
      )}
    >
      <header
        className={cn(
          "flex flex-wrap items-baseline gap-x-2 gap-y-1",
          phone ? "px-4 pt-1 pb-1.5" : "border-b px-3.5 py-3",
        )}
      >
        <h2
          id={heading}
          className={cn(
            phone
              ? "text-xs font-medium text-muted-foreground"
              : "text-ui leading-5 font-semibold",
          )}
        >
          {title}
        </h2>
        {rows !== null && rows.length > 0 && (
          <span
            className={cn(
              "num",
              phone ? "text-xs text-muted-foreground" : "text-ui",
            )}
          >
            {rows.length}
            {more && "+"}
          </span>
        )}
        {status ??
          ((!phone || zone !== null) && (
            <span className="ml-auto text-xs text-muted-foreground">
              {order}
            </span>
          ))}
      </header>
      {rows === null ? (
        error === null ? (
          <HistorySkeleton />
        ) : null
      ) : rows.length === 0 ? (
        <p className="px-4 py-3 text-ui leading-5 text-pretty text-muted-foreground group-data-[layout=card]/history:px-3.5">
          {empty}
        </p>
      ) : (
        <ol className="divide-y">
          {rows.map((row) => (
            <Row key={row.id} row={row} isNew={isNew(row)} phone={phone} />
          ))}
        </ol>
      )}
      {error !== null && (
        <p
          role="alert"
          className="border-t px-4 py-3 text-ui leading-5 text-destructive group-data-[layout=card]/history:px-3.5 first:border-t-0"
        >
          {error}
        </p>
      )}
      {more && rows !== null && (
        <div className="flex justify-center border-t p-2">
          <Button
            variant="ghost"
            size={phone ? "touch" : "sm"}
            data-command="older-runs"
            disabled={loadingMore}
            focusableWhenDisabled
            onClick={onMore}
            className={cn(phone && "h-11 w-full")}
          >
            {loadingMore && <Spinner />}
            Show older {title.toLowerCase()}
          </Button>
        </div>
      )}
    </section>
  )
}

const STATE_TONES: Record<HistoryRow["tone"], string> = {
  attention: "font-semibold text-attn",
  failed: "font-semibold text-destructive",
  quiet: "font-medium text-muted-foreground",
  plain: "font-medium text-muted-foreground",
}

function Row({
  row,
  isNew,
  phone,
}: {
  row: HistoryRow
  isNew: boolean
  phone: boolean
}) {
  const { state, tone, times, detail, todo, when, took, facts, late, thread } =
    row
  const { catchUp, events } = row
  // What started it leads. For events that started nothing, the cause leads.
  const [lead, tail] = row.passed ? [null, events] : [events, null]
  const failed = tone === "failed"
  const extra = facts.join(" · ")
  return (
    <li
      data-run={row.id}
      data-state={state}
      className={cn(
        // Narrow: the state and the time, and what happened below them.
        "relative grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 px-4 pt-2.5 pb-3 group-data-[layout=card]/history:px-3.5",
        // Wide: three columns, with the time under what happened.
        WIDE,
        tone === "attention" && "bg-attn-soft/45",
        isNew &&
          "animate-in duration-200 ease-out-strong fade-in-0 slide-in-from-top-1 motion-reduce:slide-in-from-top-0",
      )}
    >
      <div className="col-span-2 flex items-center gap-2 text-ui leading-5 @md/history:col-span-1 @md/history:text-xs">
        <span className={cn("shrink-0", STATE_TONES[tone])}>{state}</span>
        {catchUp && <Mark>catch-up</Mark>}
        <span className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground num @md/history:hidden">
          {times !== null && <span>{times}</span>}
          {took !== null && <span>{took}</span>}
          {late !== null && <Late text={late} />}
          <span className="ml-auto text-right">{when}</span>
        </span>
      </div>
      <div className="min-w-0 @md/history:col-start-2 @md/history:row-start-1">
        {(detail !== null || events !== null) && (
          <p
            title={[lead, detail, tail]
              .filter((part) => part !== null)
              .join(". ")}
            className={cn(
              // oxlint-disable-next-line shadcn/no-arbitrary-values -- 15px, the row text of the phone screens, between two steps of the scale
              phone ? "text-[15px]/[21px]" : "text-ui leading-5",
              "wrap-break-word",
              tone === "quiet" && "text-muted-foreground",
              // What went wrong shows as a whole. Each other line is cut.
              !failed && "line-clamp-2 @md/history:block @md/history:truncate",
            )}
          >
            {/* A login or a branch is no markdown, so it stays as it is. */}
            {lead}
            {lead !== null && detail !== null && ". "}
            {detail !== null && <AgentLine text={detail} />}
            {tail !== null && ` ${tail}`}
          </p>
        )}
        {todo !== null && (
          <p className="mt-0.5 text-ui leading-5 text-pretty text-muted-foreground @md/history:mt-0">
            {todo}
          </p>
        )}
        {extra !== "" && (
          <p className="mt-0.5 text-xs text-muted-foreground @md/history:hidden">
            {extra}
          </p>
        )}
        <p className="hidden flex-wrap items-center gap-x-2 text-xs leading-4.5 text-muted-foreground num @md/history:flex">
          <span>
            {[times, when, took, ...facts]
              .filter((part) => part !== null)
              .join(" · ")}
          </span>
          {late !== null && <Late text={late} />}
        </p>
      </div>
      {thread !== null && (
        <Button
          variant={tone === "quiet" ? "ghost" : "outline"}
          size="xs"
          nativeButton={false}
          aria-label={`Open the thread of ${when}`}
          data-command="open-run"
          render={
            <Link to="/threads/$threadId" params={{ threadId: thread }} />
          }
          // oxlint-disable-next-line shadcn/no-restyle -- in the narrow form the whole row is the button, so the button has no box of its own
          className="self-center justify-self-end @max-md/history:static @max-md/history:h-auto @max-md/history:border-0 @max-md/history:bg-transparent! @max-md/history:px-0 @max-md/history:after:absolute @max-md/history:after:inset-0 @md/history:col-start-3 @md/history:row-start-1"
        >
          <span className="@max-md/history:hidden">Open</span>
          <ChevronRightIcon
            aria-hidden
            className="size-4 text-muted-foreground @md/history:hidden"
          />
        </Button>
      )}
    </li>
  )
}

/** The columns of a row in a wide list. "Missed, 5 events" needs more room. */
const WIDE =
  "@md/history:grid-cols-[84px_minmax(0,1fr)_52px] @md/history:py-2.5 @md/history:group-data-events/history:grid-cols-[112px_minmax(0,1fr)_52px]"

/** The chip of a row. */
function Mark({ children }: { children: React.ReactNode }) {
  return (
    // oxlint-disable-next-line shadcn/no-arbitrary-values -- 11px, the chip of the thread rows, under the scale
    <span className="inline-flex h-4 shrink-0 items-center gap-1 rounded-xs bg-fg7 px-1 text-[11px] font-medium whitespace-nowrap">
      {children}
    </span>
  )
}

function Late({ text }: { text: string }) {
  return (
    <Mark>
      <Clock3Icon aria-hidden className="size-2.5" />
      {text}
    </Mark>
  )
}

/** Rows in the shape of the list, so nothing moves when the first page shows. */
function HistorySkeleton() {
  return (
    <div aria-hidden className="divide-y">
      {["w-3/4", "w-1/2", "w-2/3", "w-3/5"].map((width) => (
        <div
          key={width}
          className={cn(
            "grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 px-4 pt-2.5 pb-3 group-data-[layout=card]/history:px-3.5",
            WIDE,
          )}
        >
          <Skeleton className="my-1 h-3 w-12" />
          <Skeleton className="my-1 h-3 w-24 @md/history:hidden" />
          <div className="col-span-2 @md/history:col-span-1">
            <div className={width}>
              <Skeleton className="my-1 h-3" />
            </div>
            <Skeleton className="my-1 hidden h-2.5 w-28 @md/history:block" />
          </div>
        </div>
      ))}
    </div>
  )
}
