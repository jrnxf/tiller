// The fields of a thread row (thread sections spec 4.11): the mark of its
// state, the small forms of line 1, and the full words of line 2.
import {
  latestLineOf,
  placeLabel,
  providerLabelOf,
  rowAgeOf,
  rowChangesOf,
  shortAge,
  shownState,
  taskMark,
  thinStatusOf,
  threadMarkOf,
  urgentMark,
  type ListThread,
  type OpenCard,
  type ThreadMark,
} from "@jrnxf/tiller/chat/client"
import { GitBranchIcon } from "lucide-react"

import { AgentMark } from "@/components/agent-mark"
import { PlaceLabel } from "@/components/place-chip"
import { PullRequestBadge } from "@/components/pull-request-icon"
import { PlaceMark } from "@/components/repo-mark"
import { useClockValue } from "@/lib/clock"
import { cn } from "@/lib/utils"

import type { RowField, RowPlaces } from "@/lib/sidebar-rows"

const markWord: Record<ThreadMark, string> = {
  waits: "Needs you",
  failed: "Failed",
  new: "New result",
  running: "Working",
}

const markTone: Record<ThreadMark, string> = {
  waits: "text-attn",
  failed: "text-fail",
  new: "text-sidebar-title-new",
  running: "text-live",
}

/** The mark of a state in its 16px slot, or the empty slot. */
export function StateMark({
  mark,
  title,
}: {
  mark: ThreadMark | null
  /** More than the word of the mark: "2 tasks run in the background". */
  title?: string
}) {
  if (mark === null) return <span aria-hidden className="size-4 shrink-0" />
  return (
    <span
      role="img"
      data-slot="state-mark"
      data-mark={mark}
      aria-label={markWord[mark]}
      title={title ?? markWord[mark]}
      className={cn(
        "flex size-4 shrink-0 items-center justify-center",
        markTone[mark],
      )}
    >
      {mark === "running" ? (
        <span className="size-2.5 animate-spin-slow status-ring motion-reduce:animate-none" />
      ) : (
        <span className="size-1.75 rounded-full bg-current" />
      )}
    </span>
  )
}

/** The mark of a thread at the time of the page clock. */
function useThreadMark(
  thread: ListThread,
  needs: boolean,
  seenSeq: number,
): ThreadMark | null {
  return useClockValue((now) =>
    threadMarkOf(thread.summary, { needs, seenSeq, now }),
  )
}

/**
 * The start of a row: its state, or the icon of its project where no group
 * header names the project. A row of two lines shows the icon at 26px, with
 * the state as a badge on its corner.
 */
export function RowLead({
  thread,
  needs,
  seenSeq,
  kidsMark,
  inProject,
  tall,
  quiet,
}: {
  thread: ListThread
  needs: boolean
  seenSeq: number
  /** The most urgent mark of the child threads that the row hides, or null. */
  kidsMark: ThreadMark | null
  /** The row sits under the header of its project, or under its parent. */
  inProject: boolean
  /** The row has two lines. */
  tall: boolean
  quiet: boolean
}) {
  const mark = urgentMark([useThreadMark(thread, needs, seenSeq), kidsMark])
  const tasks = taskMark(thread.summary.tasks)
  const title =
    mark === "running" && tasks !== null
      ? `Working · ${tasks} in the background`
      : undefined
  if (inProject || (!tall && mark !== null)) {
    return <StateMark mark={mark} title={title} />
  }
  const icon = (
    <PlaceMark
      place={thread.summary.place}
      machine={thread.source}
      large={tall}
      className={quiet ? "opacity-65" : undefined}
    />
  )
  const project = placeLabel(thread.summary.place)
  return (
    <span
      title={project}
      className={cn("relative flex shrink-0", tall ? "size-6.5" : "size-4")}
    >
      {icon}
      {tall && mark !== null && (
        <span className="absolute -right-1 -bottom-1 flex size-3 items-center justify-center rounded-full bg-sidebar [&>[data-slot=state-mark]]:scale-85">
          <StateMark mark={mark} title={title} />
        </span>
      )}
    </span>
  )
}

const ageTone: Record<string, string> = {
  running: "text-live",
  waiting: "text-attn",
}

/** The age of a row. Its tooltip has the state too: "Approval 22m". */
export function RowAge({
  thread,
  openCard,
  needs = false,
  className,
}: {
  thread: ListThread
  openCard: OpenCard | null
  /** The thread needs the owner, so its age has the color of its mark. */
  needs?: boolean
  className?: string
}) {
  const { summary } = thread
  const age = useClockValue((now) => rowAgeOf(summary, now))
  const state = useClockValue((now) => shownState(summary, now))
  const status = useClockValue(
    (now) => thinStatusOf(summary, openCard, now)?.text ?? "",
  )
  return (
    <span
      data-slot="row-status"
      data-state={state}
      title={status === age ? undefined : status}
      className={cn(
        "shrink-0 num",
        // A failed thread keeps the quiet age: its mark is red.
        ageTone[needs && state !== "failed" ? "waiting" : state],
        className,
      )}
    >
      {age}
    </span>
  )
}

/** The time until a snoozed row wakes, in place of its age. */
function WakeTime({ until, className }: { until: number; className?: string }) {
  const left = useClockValue((now) => shortAge(until - now))
  return (
    <span
      data-slot="row-wake"
      title={`Wakes in ${left}`}
      className={cn("shrink-0 num", className)}
    >
      {left}
    </span>
  )
}

/** "+42 −8", or "3 files" from a runner that counts no lines. */
export function Changes({ thread }: { thread: ListThread }) {
  const changes = rowChangesOf(thread.summary)
  if (changes === null) return null
  const files = `${changes.files} ${changes.files === 1 ? "file" : "files"}`
  return (
    <span
      data-slot="row-changes"
      title={`${files} not committed`}
      className="shrink-0 num"
    >
      {changes.kind === "files" ? (
        files
      ) : (
        <>
          <span className="text-pass">+{changes.added}</span>{" "}
          <span className="text-fail">−{changes.removed}</span>
        </>
      )}
    </span>
  )
}

/** The order of the fields of line 2. The pull request goes to its end. */
const secondLine: readonly RowField[] = [
  "latest",
  "computer",
  "agent",
  "branch",
  "changes",
  "time",
  "pull-request",
]

/** True when the thread has something to show for the field. */
function has(
  thread: ListThread,
  field: RowField,
  /** The threads come from more than one computer. */
  computers: boolean,
): boolean {
  const { summary } = thread
  switch (field) {
    case "pull-request":
      return (summary.pullRequests ?? []).length > 0
    case "computer":
      return computers
    case "changes":
      return rowChangesOf(summary) !== null
    case "branch":
      return summary.place.branch !== undefined
    case "latest":
      return latestLineOf(summary.latestEvent).trim() !== ""
    case "time":
    case "agent":
      return true
  }
}

/** The fields of line 2 that this thread fills. With none, it has one line. */
export function secondLineOf(
  thread: ListThread,
  places: RowPlaces,
  computers: boolean,
): RowField[] {
  return secondLine.filter(
    (field) => places[field] === "line-2" && has(thread, field, computers),
  )
}

type FieldProps = {
  thread: ListThread
  openCard: OpenCard | null
  /** When the snooze of the thread ends, or null: it has none. */
  wakesAt: number | null
  /** The thread needs the owner. */
  needs: boolean
}

/** The small forms at the end of line 1: icons and numbers. */
export function FirstLine({
  thread,
  openCard,
  wakesAt,
  needs,
  places,
  computers,
}: FieldProps & { places: RowPlaces; computers: boolean }) {
  const on = (field: RowField) =>
    places[field] === "line-1" && has(thread, field, computers)
  const { summary } = thread
  const { branch } = summary.place
  return (
    <>
      {on("changes") && <Changes thread={thread} />}
      {on("pull-request") && (
        <PullRequestBadge pullRequests={summary.pullRequests} iconOnly />
      )}
      {on("branch") && branch !== undefined && (
        <span
          role="img"
          aria-label={`Branch ${branch}`}
          title={branch}
          className="flex shrink-0"
        >
          <GitBranchIcon aria-hidden className="size-3.25" />
        </span>
      )}
      {on("agent") && (
        <AgentMark
          provider={summary.provider}
          title={providerLabelOf(summary.provider)}
          className="size-3.25"
        />
      )}
      {on("computer") && <PlaceLabel thread={thread} iconOnly />}
      {wakesAt !== null ? (
        <WakeTime until={wakesAt} className="min-w-5.75 text-right" />
      ) : (
        on("time") && (
          <RowAge
            thread={thread}
            openCard={openCard}
            needs={needs}
            className="min-w-5.75 text-right"
          />
        )
      )}
    </>
  )
}

/** The fields of line 2, each with its words. */
export function SecondLine({
  thread,
  openCard,
  wakesAt,
  needs,
  fields,
}: FieldProps & { fields: readonly RowField[] }) {
  const { summary } = thread
  const { branch } = summary.place
  return fields.map((field) => {
    switch (field) {
      case "latest":
        return (
          <span key={field} data-slot="row-latest" className="flex-1 truncate">
            {latestLineOf(summary.latestEvent)}
          </span>
        )
      case "computer":
        return <PlaceLabel key={field} thread={thread} />
      case "agent":
        return (
          <span key={field} className="flex shrink-0 items-center gap-1">
            <AgentMark
              provider={summary.provider}
              title={providerLabelOf(summary.provider)}
            />
            {providerLabelOf(summary.provider)}
          </span>
        )
      case "branch":
        return (
          <span
            key={field}
            title={branch}
            className="flex min-w-0 items-center gap-1"
          >
            <GitBranchIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{branch}</span>
          </span>
        )
      case "changes":
        return <Changes key={field} thread={thread} />
      case "time":
        // A snoozed row has its wake time at the end of line 1.
        return wakesAt !== null ? null : (
          <RowAge
            key={field}
            thread={thread}
            openCard={openCard}
            needs={needs}
          />
        )
      case "pull-request":
        return (
          <span key={field} className="ml-auto shrink-0 pl-1">
            <PullRequestBadge pullRequests={summary.pullRequests} />
          </span>
        )
    }
  })
}
