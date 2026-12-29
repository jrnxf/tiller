// The fields of a thread row (thread sections spec 4.11): the mark of its
// state, and each field as an icon or with its words, on the line that the
// owner picked.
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
import * as React from "react"

import { AgentMark } from "@/components/agent-mark"
import { PlaceLabel } from "@/components/place-chip"
import { PullRequestBadge } from "@/components/pull-request-icon"
import { PlaceMark } from "@/components/repo-mark"
import { useClockValue } from "@/lib/clock"
import { cn } from "@/lib/utils"

import type { RowField, RowLayout, RowPlace, RowSet } from "@/lib/sidebar-rows"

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
  ofChild = false,
}: {
  mark: ThreadMark | null
  /** More than the word of the mark: "2 tasks run in the background". */
  title?: string
  /** The state is the one of a child thread that the row hides. */
  ofChild?: boolean
}) {
  if (mark === null) return <span aria-hidden className="size-4 shrink-0" />
  return (
    <span
      role="img"
      data-slot="state-mark"
      data-mark={mark}
      data-of-child={ofChild || undefined}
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

/** The mark of a row: its own, or the one of a child thread that it hides. */
export function RowMark({
  thread,
  needs,
  seenSeq,
  kidsMark,
  slot = false,
}: {
  thread: ListThread
  needs: boolean
  seenSeq: number
  /** The most urgent mark of the child threads that the row hides, or null. */
  kidsMark: ThreadMark | null
  /** The mark keeps its room when the thread has none. */
  slot?: boolean
}) {
  const own = useThreadMark(thread, needs, seenSeq)
  const mark = urgentMark([own, kidsMark])
  const tasks = taskMark(thread.summary.tasks)
  if (mark === null && !slot) return null
  return (
    <StateMark
      mark={mark}
      ofChild={mark !== own}
      title={
        mark === "running" && tasks !== null
          ? `Working · ${tasks} in the background`
          : undefined
      }
    />
  )
}

/** The name of a project. The owner shows only before a name that is not unique. */
export function ProjectName({ name }: { name: string }) {
  const cut = name.lastIndexOf("/") + 1
  return (
    <span className="truncate">
      {cut > 0 && (
        <span className="font-normal text-muted-foreground">
          {name.slice(0, cut)}
        </span>
      )}
      {name.slice(cut)}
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

/** True when the thread has something to show for the field. */
function has({ summary }: ListThread, field: RowField): boolean {
  switch (field) {
    case "pull-request":
      return (summary.pullRequests ?? []).length > 0
    case "changes":
      return rowChangesOf(summary) !== null
    case "branch":
      return summary.place.branch !== undefined
    case "latest":
      return latestLineOf(summary.latestEvent).trim() !== ""
    case "project":
    case "machine":
    case "time":
    case "agent":
      return true
  }
}

/** The fields beside the title, up to the mark and the time at the end. */
const titleOrder: readonly RowField[] = [
  "changes",
  "pull-request",
  "branch",
  "agent",
  "machine",
]
/** The fields at the start of a line of its own, and the ones at its end. */
const startOrder: readonly RowField[] = [
  "project",
  "machine",
  "latest",
  "branch",
  "changes",
]
const endOrder: readonly RowField[] = ["pull-request", "agent"]

type Line = { start: RowField[]; end: RowField[]; time: boolean }

/** What each line of the row of a thread holds. */
export type RowShape = {
  /**
   * The start of the title line: the icon of the project, the mark of the
   * state, or nothing where the line over the title holds the mark.
   */
  lead: "icon" | "large-icon" | "mark" | "none"
  above: Line | null
  title: { fields: RowField[]; time: boolean }
  below: Line | null
}

export function rowShapeOf(
  thread: ListThread,
  { set, lines, largeIcon }: RowLayout,
  {
    inProject,
    child,
  }: {
    /** A header over the row names its project. */
    inProject: boolean
    /** The row is a child thread: its title, its mark and its time. */
    child: boolean
  },
): RowShape {
  if (child) {
    return {
      lead: "none",
      above: null,
      title: { fields: [], time: true },
      below: null,
    }
  }
  const at = (place: RowPlace) => (field: RowField) =>
    set.places[field] === place &&
    has(thread, field) &&
    (field !== "project" || !inProject)
  const line = (place: RowPlace): Line | null => {
    const start = startOrder.filter(at(place))
    const end = endOrder.filter(at(place))
    const time = at(place)("time")
    return start.length + end.length > 0 || time ? { start, end, time } : null
  }
  const above = line("above")
  const below = line("below")
  const icon = at("title")("project")
  return {
    lead: icon
      ? largeIcon && lines === "2" && below !== null
        ? "large-icon"
        : "icon"
      : above === null
        ? "mark"
        : "none",
    above,
    title: {
      fields: titleOrder.filter(at("title")),
      time: at("title")("time"),
    },
    below,
  }
}

/** The height of a row, before the list measures it. */
export function rowHeightOf({ above, below }: RowShape): number {
  if (above === null) return below === null ? 32 : 48
  return below === null ? 59 : 78
}

type FieldProps = {
  thread: ListThread
  openCard: OpenCard | null
  /** The seen mark of the thread (`seenSeqOf`). */
  seenSeq: number
  /** When the snooze of the thread ends, or null: it has none. */
  wakesAt: number | null
  /** The thread needs the owner. */
  needs: boolean
  /** The fields in their full form. */
  full: RowSet["full"]
  /** The name of the project of the thread, as the list shows it. */
  project: string
}

/** The time of a row, or its state in words while it has one. */
function RowTime({
  thread,
  openCard,
  seenSeq,
  wakesAt,
  needs,
  full,
  className,
}: FieldProps & { className?: string }) {
  const mark = useThreadMark(thread, needs, seenSeq)
  const age = useClockValue((now) => rowAgeOf(thread.summary, now))
  if (wakesAt !== null) {
    return <WakeTime until={wakesAt} className={className} />
  }
  if (full.time && mark !== null) {
    return (
      <span
        data-slot="row-status"
        title={age}
        className={cn("shrink-0", markTone[mark])}
      >
        {markWord[mark]}
      </span>
    )
  }
  return (
    <RowAge
      thread={thread}
      openCard={openCard}
      needs={needs}
      className={className}
    />
  )
}

/** One field, as its icon or with its words. */
function Field({
  field,
  thread,
  full,
  project,
}: FieldProps & { field: RowField }) {
  const { summary } = thread
  const words = full[field]
  switch (field) {
    case "project":
      return (
        <span
          title={placeLabel(summary.place)}
          className={cn(
            "flex items-center gap-1",
            words ? "min-w-0" : "shrink-0",
          )}
        >
          <PlaceMark place={summary.place} machine={thread.source} />
          {words && <ProjectName name={project} />}
        </span>
      )
    case "machine":
      return <PlaceLabel thread={thread} iconOnly={!words} />
    case "agent": {
      const agent = providerLabelOf(summary.provider)
      const icon = (
        <AgentMark
          provider={summary.provider}
          title={agent}
          className="size-3.25"
        />
      )
      return words ? (
        <span className="flex shrink-0 items-center gap-1">
          {icon}
          {agent}
        </span>
      ) : (
        icon
      )
    }
    case "pull-request":
      return (
        <PullRequestBadge
          pullRequests={summary.pullRequests}
          iconOnly={!words}
        />
      )
    case "branch": {
      const branch = summary.place.branch ?? ""
      return words ? (
        <span title={branch} className="flex min-w-0 items-center gap-1">
          <GitBranchIcon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{branch}</span>
        </span>
      ) : (
        <span
          role="img"
          aria-label={`Branch ${branch}`}
          title={branch}
          className="flex shrink-0"
        >
          <GitBranchIcon aria-hidden className="size-3.25" />
        </span>
      )
    }
    case "changes":
      return <Changes thread={thread} />
    case "latest":
      return (
        <span data-slot="row-latest" className="flex-1 truncate">
          {latestLineOf(summary.latestEvent)}
        </span>
      )
    case "time":
      return null
  }
}

/**
 * The fields at the end of the title line, from the right: the time, the mark,
 * then the others. The line wraps out of view, so a field with no room leaves
 * whole, and the time leaves last.
 */
export function TitleFields({
  shape,
  mark,
  ...props
}: FieldProps & { shape: RowShape; mark: React.ReactNode }) {
  const { fields, time } = shape.title
  // A snoozed row always shows when it wakes.
  const wakes =
    props.wakesAt !== null &&
    shape.above?.time !== true &&
    shape.below?.time !== true
  return (
    <>
      {(time || wakes) && (
        <RowTime {...props} className="min-w-5.75 text-right" />
      )}
      {mark}
      {fields.toReversed().map((field) => (
        <span
          key={field}
          className={cn(
            "flex shrink-0 items-center",
            field === "branch" && "max-w-21",
          )}
        >
          <Field field={field} {...props} />
        </span>
      ))}
    </>
  )
}

/** The fields of a line over or under the title. */
export function FieldLine({
  line,
  mark = null,
  ...props
}: FieldProps & { line: Line; mark?: React.ReactNode }) {
  return (
    <>
      {line.start.map((field) => (
        <Field key={field} field={field} {...props} />
      ))}
      {(line.end.length > 0 || line.time || mark !== null) && (
        <span className="ml-auto flex shrink-0 items-center gap-1.75">
          {line.end.map((field) => (
            <Field key={field} field={field} {...props} />
          ))}
          <span className="flex items-center gap-1 empty:hidden">
            {mark}
            {line.time && <RowTime {...props} />}
          </span>
        </span>
      )}
    </>
  )
}
