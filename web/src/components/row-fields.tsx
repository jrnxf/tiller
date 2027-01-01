// The fields of a thread row (thread sections spec 4.11): the mark of its
// state, and each field as an icon or with its words, on the line that the
// owner picked. No code measures a line: a value with words ends in an
// ellipsis, and an icon or a number keeps its size.
import {
  latestLineOf,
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
import { useClockValue } from "@/lib/clock"
import {
  linesOfKind,
  type RowField,
  type RowLayout,
  type RowLine,
  type RowSet,
  type RowSide,
} from "@/lib/sidebar-rows"
import { cn } from "@/lib/utils"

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
      // The time changes the words of the line, not whether it has some.
      return latestLineOf(summary, 0).trim() !== ""
    case "machine":
    case "time":
    case "agent":
      return true
  }
}

type LineFields = Record<RowSide, readonly RowField[]>

/** What each line of the row of a thread holds. */
export type RowShape = {
  /**
   * The start of the title line: the icon of the project, the mark of the
   * state, or nothing where a line over the title names the project.
   */
  lead: "icon" | "mark" | "none"
  /** The line over the title, or null. It starts with the project. */
  project: LineFields | null
  title: readonly RowField[]
  /** The line under the title, or null for a line with nothing to show. */
  details: LineFields | null
  /**
   * The line that holds the mark of the state, or null where the mark leads.
   * The mark is before the time, or it ends the line where no time shows.
   */
  mark: RowLine | null
}

const holdsTime = (line: LineFields | null) =>
  line !== null && [...line.left, ...line.right].includes("time")

export function rowShapeOf(
  thread: ListThread,
  { set, kind }: RowLayout,
  {
    inProject,
    child,
    snoozed,
  }: {
    /** A header over the row names its project. */
    inProject: boolean
    /** The row is a child thread: its title, its mark and its time. */
    child: boolean
    /** A snoozed row always shows when it wakes. */
    snoozed: boolean
  },
): RowShape {
  if (child) {
    return {
      lead: "none",
      project: null,
      title: ["time"],
      details: null,
      mark: "title",
    }
  }
  const lines = linesOfKind[kind]
  const at = (line: RowLine, side: RowSide) =>
    set.lines[line][side].filter((field) => has(thread, field))
  const fieldsOf = (line: RowLine): LineFields => ({
    left: at(line, "left"),
    right: at(line, "right"),
  })
  const project = lines.includes("project") ? fieldsOf("project") : null
  const under = lines.includes("details") ? fieldsOf("details") : null
  const details =
    under !== null && under.left.length + under.right.length > 0 ? under : null
  const beside = at("title", "right")
  const title =
    snoozed &&
    !beside.includes("time") &&
    !holdsTime(project) &&
    !holdsTime(details)
      ? [...beside, "time" as const]
      : beside
  const lead = project !== null ? "none" : inProject ? "mark" : "icon"
  const mark = (): RowLine | null => {
    if (lead === "mark") return null
    if (title.includes("time")) return "title"
    if (holdsTime(details)) return "details"
    return project === null ? "title" : "project"
  }
  return { lead, project, title, details, mark: mark() }
}

/** The height of a row, before the list measures it. */
export function rowHeightOf({ project, details }: RowShape): number {
  if (project === null) return details === null ? 32 : 48
  return details === null ? 56 : 74
}

export type FieldProps = {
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
}

/** The latest event of a thread, in the words of its steps. */
function LatestLine({ summary }: Pick<ListThread, "summary">) {
  const line = useClockValue((now) => latestLineOf(summary, now))
  return (
    <span data-slot="row-latest" className="truncate">
      {line}
    </span>
  )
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
        data-words
        title={age}
        className={cn("truncate", markTone[mark])}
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
function FieldValue({
  field,
  mark,
  onTitle,
  ...props
}: FieldProps & {
  field: RowField
  mark: React.ReactNode
  onTitle: boolean
}) {
  const { thread, full } = props
  const { summary } = thread
  const words = full[field]
  switch (field) {
    case "machine":
      return (
        <PlaceLabel
          thread={thread}
          iconOnly={!words}
          className="max-w-full shrink gap-1 [&>svg]:size-3.25"
        />
      )
    case "agent": {
      const agent = providerLabelOf(summary.provider)
      const icon = (
        <AgentMark
          provider={summary.provider}
          title={agent}
          className="size-3.25 shrink-0"
        />
      )
      return words ? (
        <span className="flex min-w-0 items-center gap-1">
          {icon}
          <span className="truncate">{agent}</span>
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
      return <LatestLine summary={summary} />
    case "time":
      return (
        <>
          {mark}
          <RowTime
            {...props}
            className={onTitle ? "min-w-5.75 text-right" : undefined}
          />
        </>
      )
  }
}

/** The values that give up their room first, because their names can be long. */
const longFields: readonly RowField[] = ["machine", "branch", "latest"]

/**
 * The long values shrink before any other one. The factor is this large
 * because the others still lose a letter to rounding at 100.
 */
const SHRINKS_FIRST = "shrink-[99999]"

/** True when the field shows words that an ellipsis can cut. */
export function cuts(field: RowField, full: RowSet["full"]): boolean {
  return field === "latest" || (field !== "changes" && full[field])
}

/** One field of a line, in the room that the line leaves for it. */
export function Field({
  field,
  onTitle = false,
  mark = null,
  className,
  ...props
}: FieldProps & {
  field: RowField
  className?: string
  /** The field shares its line with the title, so it has less room. */
  onTitle?: boolean
  /** The mark of the state, for the time. */
  mark?: React.ReactNode
}) {
  const long = longFields.includes(field)
  return (
    <span
      data-field={field}
      className={cn(
        "flex items-center overflow-hidden",
        !cuts(field, props.full) && "shrink-0",
        cuts(field, props.full) &&
          field !== "time" &&
          cn(
            long && SHRINKS_FIRST,
            field === "latest"
              ? "min-w-0"
              : long && !onTitle
                ? "min-w-9"
                : "min-w-3.25",
            onTitle && "max-w-28",
          ),
        // The time is an age while the thread has no state to name.
        field === "time" && [
          "shrink-0 gap-1 has-data-words:shrink",
          mark === null
            ? "has-data-words:min-w-5.5"
            : "has-data-words:min-w-9.5",
        ],
        className,
      )}
    >
      <FieldValue field={field} onTitle={onTitle} mark={mark} {...props} />
    </span>
  )
}

/** The fields at the end of the title line, with the mark where it is theirs. */
export function TitleFields({
  shape,
  mark,
  ...props
}: FieldProps & { shape: RowShape; mark: React.ReactNode }) {
  const own = shape.mark === "title" ? mark : null
  return (
    <>
      {shape.title.map((field) => (
        <Field key={field} field={field} onTitle mark={own} {...props} />
      ))}
      {!shape.title.includes("time") && own}
    </>
  )
}

/** The fields of a line over or under the title, at its two ends. */
export function FieldLine({
  fields,
  mark,
  ...props
}: FieldProps & {
  fields: LineFields
  /** The mark of the state, or null where another place has it. */
  mark: React.ReactNode
}) {
  const { left, right } = fields
  const alone = left.includes("time") || right.includes("time") ? null : mark
  return (
    <>
      {left.map((field) => (
        <Field key={field} field={field} mark={mark} {...props} />
      ))}
      {/* No box around them: each one must keep its own least width. */}
      {right.map((field, index) => (
        <Field
          key={field}
          field={field}
          mark={mark}
          className={index === 0 ? "ml-auto" : "-ml-0.5"}
          {...props}
        />
      ))}
      {alone !== null && (
        <span
          className={cn("shrink-0", right.length === 0 ? "ml-auto" : "-ml-0.5")}
        >
          {alone}
        </span>
      )}
    </>
  )
}
