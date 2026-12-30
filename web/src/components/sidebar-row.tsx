// The rows of the sidebar list (thread sections spec 4.11): a thread as a row
// of one to three lines, its child threads under it, and a thread that needs
// the owner as a card.
import {
  hasNews,
  placeLabel,
  titleOf,
  type ListThread,
  type OpenCard,
  type OwnerLabel,
  type ThreadMark,
  type TreeRow,
} from "@jrnxf/tiller/chat/client"
import { Link } from "@tanstack/react-router"
import { ChevronDownIcon, PinIcon, PinOffIcon } from "lucide-react"
import * as React from "react"

import { AutomationMark } from "@/components/automation-mark"
import {
  BandLead,
  BandSide,
  OwnerButtons,
  useRowBand,
  useRowCommands,
} from "@/components/full-list"
import { PlaceMark } from "@/components/repo-mark"
import {
  FieldLine,
  ProjectName,
  RowAge,
  RowMark,
  rowShapeOf,
  TitleFields,
} from "@/components/row-fields"
import { ShownText } from "@/components/shown-text"
import { Button } from "@/components/ui/button"
import { OPEN_ROW } from "@/lib/shortcut"
import { defaultSets, togglePin, type RowLayout } from "@/lib/sidebar-rows"
import { cn } from "@/lib/utils"

import type { ThreadPopoverHandle } from "@/components/thread-popover"

/** What the owner does, in one line: "Wants to run git push". */
function OwnerLine({
  owner,
  className,
}: {
  owner: OwnerLabel
  className?: string
}) {
  return (
    <span
      data-slot="owner-line"
      data-who={owner.who}
      data-case={owner.case}
      title={owner.text}
      className={cn(
        "truncate text-xs leading-4 text-soft-foreground",
        className,
      )}
    >
      <ShownText
        text={owner.text}
        parts={owner.textParts}
        interactive={false}
      />
    </span>
  )
}

/** The buttons of part 3 in a thin row of the filter, under its link. */
function ThinOwnerActions({
  thread,
  owner,
  onOpen,
}: {
  thread: ListThread
  owner: OwnerLabel
  onOpen: () => void
}) {
  const commands = useRowCommands(thread, owner, onOpen)
  if (commands.actions.length === 0 && commands.sent === null) return null
  return (
    <div
      data-slot="thin-owner"
      className="col-start-2 col-end-5 row-start-2 flex min-w-0 flex-col items-start gap-1 pt-0.5 pr-2.5 pb-2"
    >
      <OwnerButtons commands={commands} wrap />
    </div>
  )
}

/** "2 child threads". */
function kidsLabel(kids: number): string {
  return `${kids} child ${kids === 1 ? "thread" : "threads"}`
}

/** A click with a modifier keeps its own meaning (a new window). */
function isPlain(event: React.MouseEvent): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  )
}

type RowProps = {
  thread: ListThread
  /** The open card of the thread (`ThreadListSnapshot.openCards`), or null. */
  openCard: OpenCard | null
  /** The seen mark of the thread (`seenSeqOf`). */
  seenSeq: number
  selected: boolean
  onNavigate?: () => void
  /** Opens a thread from the full list: the list shrinks first. */
  onOpen: (id: string) => void
}

/**
 * A row of the list. It gets only its own data, never the whole snapshot,
 * and it is memoized: a change to one thread draws one row again, not
 * each row of the list.
 */
export const ThinRow = React.memo(function ThinRow({
  thread,
  openCard,
  seenSeq,
  selected,
  marked,
  banded,
  filtered,
  full,
  holds,
  kids,
  kidsMark,
  fold,
  joined,
  onToggleFold,
  rowActions,
  muted,
  needs,
  quiet,
  inProject,
  project,
  start,
  child,
  layout,
  pinned,
  wakesAt,
  onNavigate,
  onOpen,
  popover,
}: RowProps & {
  /** The keyboard mark of the full list is on this row. */
  marked: boolean
  /** The band of the full list is in the page (`FullList.mounted`). */
  banded: boolean
  /** The "Needs you" filter is on: a thin row shows its part 3. */
  filtered: boolean
  /** The list is wide, or grows (`FullList.full`). */
  full: boolean
  /** The open thread sits under this row, and the fold hides it. */
  holds: boolean
  /** The children in the list, in view or not. */
  kids: number
  /** The most urgent mark of the children that never have a row, or null. */
  kidsMark: ThreadMark | null
  /**
   * The fold of the children under the row (thread family spec 5.8). Null:
   * the count opens nothing, so it is a text.
   */
  fold: TreeRow["fold"]
  /** A child row shows under this row, so the line of the tree starts here. */
  joined: boolean
  /** Opens or closes the fold of the row with this id. */
  onToggleFold?: (id: string) => void
  /** The actions at the right of the row (`SidebarSlots.rowActions`). */
  rowActions?: (thread: ListThread) => React.ReactNode
  muted: boolean
  /** The thread needs the owner. */
  needs: boolean
  /** The row is of a part that waits on nothing of the owner. */
  quiet: boolean
  /** A header or a parent over the row names its project. */
  inProject: boolean
  /** The name of the project of the thread, as the list shows it. */
  project: string
  /** The room at the start of the row, in px. */
  start: number
  /** The row is a child thread, under its parent. */
  child: boolean
  /** The lines of the row and the fields of each one. */
  layout: RowLayout
  /** The pin of the row, or null for a row that takes no pin. */
  pinned: boolean | null
  /** When the snooze of the thread ends, or null: it has none. */
  wakesAt: number | null
  /** The popover of the list: the row tells it about the pointer. */
  popover: React.RefObject<ThreadPopoverHandle | null>
}) {
  const { summary } = thread
  const rowBand = useRowBand(thread, seenSeq, openCard, banded || filtered)
  const band = banded ? rowBand : null
  // The filter of a thin list: the row shows part 3 under its line.
  const owner = !banded && filtered ? (rowBand?.owner ?? null) : null
  const actions = rowActions?.(thread) ?? null
  const news = hasNews(summary, seenSeq)
  const shape = rowShapeOf(thread, layout, {
    inProject,
    child,
    snoozed: wakesAt !== null,
  })
  const { lead, details } = shape
  const over = shape.project !== null
  const lines = 1 + Number(over) + Number(details !== null)
  const field = {
    thread,
    openCard,
    seenSeq,
    wakesAt,
    needs,
    // A child row is short: it has the age and no words.
    full: child ? defaultSets["1"].full : layout.set.full,
  }
  const projectMark = (
    <PlaceMark
      place={summary.place}
      machine={thread.source}
      className={quiet && !selected ? "opacity-65" : undefined}
    />
  )
  const stateMark = (slot = false) => (
    <RowMark
      thread={thread}
      needs={needs}
      seenSeq={seenSeq}
      kidsMark={kidsMark}
      slot={slot}
    />
  )
  // The count of the children is on the line of the title.
  const kidsTop = child ? "mt-1" : over ? "mt-7.25" : "mt-1.5"
  const PinMark = pinned === true ? PinOffIcon : PinIcon
  return (
    <div
      data-slot="thread-row"
      data-lines={lines}
      data-child={child || undefined}
      data-buttons={layout.buttons}
      onPointerMove={(event) => popover.current?.over(event, summary.id)}
      onPointerLeave={() => popover.current?.leave()}
      data-owned={owner !== null || undefined}
      style={
        {
          "--row-start": `${start}px`,
          // The height of the line over the title, with its gap.
          "--row-above": over ? "22px" : "0px",
        } as React.CSSProperties
      }
      className="group/row relative grid grid-cols-[auto_minmax(--spacing(12),1fr)_auto_minmax(0,auto)_0%] rounded-md data-owned:hover:bg-sidebar-accent/60 data-owned:has-data-selected:bg-sidebar-accent"
    >
      <Link
        to="/threads/$threadId"
        params={{ threadId: summary.id }}
        onClick={(event) => {
          // A plain click on a card opens the thread after the shrink.
          if (full && isPlain(event)) {
            event.preventDefault()
            onOpen(summary.id)
            return
          }
          onNavigate?.()
        }}
        data-slot="thin-row"
        data-thread={summary.id}
        data-selected={selected || undefined}
        data-marked={marked || undefined}
        data-holds={holds || undefined}
        data-muted={muted || undefined}
        aria-current={selected ? "page" : undefined}
        {...{ [OPEN_ROW]: selected || undefined }}
        title={muted ? "The last state the runner gave" : undefined}
        className={cn(
          "col-span-full row-start-1 grid min-w-0 grid-cols-subgrid rounded-md text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-muted:opacity-70",
          child ? "py-1" : over ? "py-1.75" : "py-1.5",
          owner === null
            ? "group-hover/row:not-data-holds:not-data-selected:bg-sidebar-accent/60 group-has-[[data-slot=row-actions]_[aria-expanded=true]]/row:not-data-holds:not-data-selected:bg-sidebar-accent/60 data-holds:bg-sidebar-accent/40 data-selected:bg-sidebar-accent"
            : "pb-1",
        )}
      >
        <span
          data-slot="row-lead"
          className={cn(
            "col-start-1 row-start-2 flex h-5 items-center self-start pl-(--row-start)",
            lead !== "none" && "pr-2",
          )}
        >
          {lead === "mark" && stateMark(true)}
          {lead === "icon" && (
            <span title={placeLabel(summary.place)} className="flex shrink-0">
              {projectMark}
            </span>
          )}
        </span>
        {shape.project !== null && (
          <span
            data-slot="row-above"
            className="col-start-2 col-end-5 row-start-1 mb-0.5 flex h-5 min-w-0 items-center gap-2.25 overflow-hidden pr-2.5"
          >
            <span
              title={placeLabel(summary.place)}
              className="flex min-w-8.5 items-center gap-1"
            >
              {projectMark}
              <ProjectName name={project} />
            </span>
            <FieldLine
              {...field}
              fields={shape.project}
              mark={shape.mark === "project" ? stateMark() : null}
            />
          </span>
        )}
        <span className="col-start-2 row-start-2 flex h-5 min-w-0 items-center gap-1.5">
          <AutomationMark thread={thread} />
          <span
            data-slot="row-title"
            className={cn(
              "truncate",
              child ? "text-ui" : "text-sm",
              selected
                ? "font-medium text-sidebar-title-open"
                : news && !quiet
                  ? "font-medium text-sidebar-title-new"
                  : "text-sidebar-title",
            )}
          >
            {titleOf(summary)}
          </span>
        </span>
        <span
          data-slot="row-tail"
          className={cn(
            "col-start-4 row-start-2 flex h-5 items-center justify-end gap-1.25 overflow-hidden pr-2.5 pl-1.75",
            // The buttons never cover the count of the child threads.
            kids > 0 ? "min-w-13" : "min-w-0 empty:min-w-2.5 empty:px-0",
            // The room of the buttons beside the fields. It wins over the
            // padding of an empty tail.
            actions !== null &&
              !full &&
              layout.buttons === "beside" &&
              (pinned === null
                ? "group-hover/row:pr-8.5! group-has-focus-visible/row:pr-8.5! group-has-[[data-slot=row-actions]_[aria-expanded=true]]/row:pr-8.5!"
                : "group-hover/row:pr-14.5! group-has-focus-visible/row:pr-14.5! group-has-[[data-slot=row-actions]_[aria-expanded=true]]/row:pr-14.5!"),
          )}
        >
          <TitleFields {...field} shape={shape} mark={stateMark()} />
        </span>
        {details !== null && (
          <span
            data-slot="row-below"
            className={cn(
              "col-start-2 col-end-5 row-start-3 flex h-4 min-w-0 items-center gap-2.25 overflow-hidden pr-2.5",
              over && "mt-0.5",
            )}
          >
            <FieldLine
              {...field}
              fields={details}
              mark={shape.mark === "details" ? stateMark() : null}
            />
          </span>
        )}
        {owner !== null && (
          <OwnerLine
            owner={owner}
            className="col-start-2 col-end-5 row-start-3 pr-2.5"
          />
        )}
        {band !== null && (
          <span className="col-start-1 col-end-5 row-start-4 min-w-0 pl-(--row-start)">
            <BandLead openCard={openCard} band={band} />
          </span>
        )}
      </Link>
      {kids > 0 && fold === null && (
        <span
          data-slot="row-kids"
          className={cn(
            // A click goes through it, to the link of the row.
            "pointer-events-none relative col-start-3 row-start-1 ml-1 flex h-5 items-center self-start px-1 text-xs text-muted-foreground num group-has-data-muted/row:opacity-70",
            kidsTop,
          )}
        >
          <span aria-hidden>{kids}</span>
          <span className="sr-only">{kidsLabel(kids)}</span>
        </span>
      )}
      {kids > 0 && fold !== null && (
        // Beside the link, not in it: a button cannot live inside a link.
        <button
          type="button"
          data-slot="row-kids"
          aria-expanded={fold === "open"}
          aria-controls={fold === "open" ? childrenIdOf(summary.id) : undefined}
          aria-label={kidsLabel(kids)}
          title={`${fold === "open" ? "Hide" : "Show"} ${kidsLabel(kids)}`}
          onClick={() => onToggleFold?.(summary.id)}
          className={cn(
            "relative col-start-3 row-start-1 ml-1 flex h-5 items-center gap-0.5 self-start rounded-sm px-1 text-xs text-muted-foreground num outline-none group-has-data-muted/row:opacity-70 before:absolute before:inset-x-0 before:-inset-y-1.5 hover:bg-fg10 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
            kidsTop,
          )}
        >
          {kids}
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 transition-transform duration-120 ease-out motion-reduce:transition-none",
              fold === "closed" && "-rotate-90",
            )}
          />
        </button>
      )}
      {owner !== null && (
        <ThinOwnerActions
          thread={thread}
          owner={owner}
          onOpen={() => onOpen(summary.id)}
        />
      )}
      {band !== null && (
        <BandSide
          thread={thread}
          band={band}
          onOpen={() => onOpen(summary.id)}
        />
      )}
      {actions !== null && (
        <div
          data-slot="row-actions"
          className={cn(
            "absolute right-1 flex items-center opacity-0 group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 has-aria-expanded:opacity-100",
            child ? "top-0.5" : over ? "top-6.75" : "top-1",
          )}
        >
          {pinned !== null && (
            <button
              type="button"
              data-command="pin"
              aria-label={`${pinned ? "Unpin" : "Pin"} ${titleOf(summary)}`}
              title={pinned ? "Unpin" : "Pin"}
              onClick={() => togglePin(summary.id)}
              className="flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <PinMark aria-hidden className="size-3.5" />
            </button>
          )}
          {actions}
        </div>
      )}
      {joined && !child && lines > 1 && lead !== "none" && (
        <span
          aria-hidden
          data-slot="tree-line"
          className="top-7 -bottom-px left-(--tree-line)"
          style={
            { "--tree-line": `${treeLineOf(start)}px` } as React.CSSProperties
          }
        />
      )}
    </div>
  )
})

/** The id of the box of the children of a row, for `aria-controls`. */
function childrenIdOf(id: string): string {
  return `thread-children-${id}`
}

/** The left edge of the line under a row: the middle of its lead, in px. */
export function treeLineOf(start: number): number {
  return start + 8
}

/** From the line of a tree to the text of the rows on it, in px. */
const TREE_TEXT = 16
/** From the line of a tree to the line of the tree under a child, in px. */
const TREE_STEP = 20

/**
 * A row and, under it, its child rows in view, each on the line of the tree
 * (thread family spec 5.8). The line ends at the last one: the button of the
 * finished children is not on it.
 */
export function TreeRows({
  row,
  depth = 0,
  start,
  line,
  onToggleFinished,
  renderRow,
}: {
  row: TreeRow
  depth?: number
  /** The room at the start of the row, in px. */
  start: number
  /** The left edge of the line of its children, in px. */
  line: number
  /** Shows or hides the finished children of the row with this id. */
  onToggleFinished: (id: string) => void
  renderRow: (row: TreeRow, depth: number, start: number) => React.ReactNode
}) {
  const { id } = row.thread.summary
  const { finished } = row
  return (
    <>
      {renderRow(row, depth, start)}
      {(row.rows.length > 0 || finished !== null) && (
        <div
          id={childrenIdOf(id)}
          role="group"
          aria-label={`Child threads of ${titleOf(row.thread.summary)}`}
          data-slot="thread-children"
          className="flex flex-col gap-px"
        >
          {row.rows.map((child, index) => (
            <div
              key={`${child.thread.source}:${child.thread.summary.id}`}
              className="relative flex flex-col gap-px"
              style={{ "--tree-line": `${line}px` } as React.CSSProperties}
            >
              <TreeRows
                row={child}
                depth={depth + 1}
                start={line + TREE_TEXT}
                line={line + TREE_STEP}
                onToggleFinished={onToggleFinished}
                renderRow={renderRow}
              />
              {index < row.rows.length - 1 && (
                <span
                  aria-hidden
                  data-slot="tree-line"
                  className="-inset-y-px left-(--tree-line)"
                />
              )}
              <span
                aria-hidden
                data-slot="tree-elbow"
                className="-top-px left-(--tree-line) h-3.75 w-2.25"
              />
            </div>
          ))}
          {finished !== null && (
            <button
              type="button"
              data-control="sidebar-finished-children"
              aria-expanded={finished.open}
              onClick={() => onToggleFinished(id)}
              className="flex h-7 w-full items-center gap-1 rounded-md pr-2.5 pl-(--fold-start) text-xs text-soft-foreground num outline-none hover:bg-sidebar-accent/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              style={
                {
                  "--fold-start": `${line + TREE_TEXT}px`,
                } as React.CSSProperties
              }
            >
              {finished.open
                ? "Hide finished"
                : `Show ${finished.count} finished`}
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "size-3 transition-transform duration-120 ease-out motion-reduce:transition-none",
                  !finished.open && "-rotate-90",
                )}
              />
            </button>
          )}
        </div>
      )}
    </>
  )
}

/**
 * A thread that needs the owner, as a card on top of the list. An approval
 * and a question have their answers. Each other need is one line with one
 * button.
 */
export const NeedCard = React.memo(function NeedCard({
  thread,
  openCard,
  seenSeq,
  selected,
  onNavigate,
  onOpen,
}: RowProps) {
  const { summary } = thread
  const waits = summary.state === "waiting"
  const owner = useRowBand(thread, seenSeq, openCard, true)?.owner
  const open = () => onOpen(summary.id)
  if (owner === undefined) return null
  const link = (
    <Link
      to="/threads/$threadId"
      params={{ threadId: summary.id }}
      onClick={onNavigate}
      data-slot="need-card-link"
      aria-current={selected ? "page" : undefined}
      {...{ [OPEN_ROW]: selected || undefined }}
      // The link covers the card. The buttons sit over it.
      className="min-w-0 flex-1 truncate rounded-sm text-sm font-medium text-sidebar-title-new outline-none before:absolute before:inset-0 before:rounded-lg focus-visible:before:ring-3 focus-visible:before:ring-ring/50"
    >
      {titleOf(summary)}
    </Link>
  )
  const mark = <PlaceMark place={summary.place} machine={thread.source} />
  return (
    <div
      data-slot="need-card"
      data-thread={summary.id}
      data-selected={selected || undefined}
      className="relative rounded-lg border bg-foreground/3 hover:bg-sidebar-accent/60 data-selected:bg-sidebar-accent"
    >
      {waits ? (
        <div className="flex flex-col px-2.5 py-2.25">
          <div className="flex h-5 items-center gap-2">
            {mark}
            {link}
            <RowAge
              thread={thread}
              openCard={openCard}
              className="text-xs text-muted-foreground"
            />
          </div>
          <OwnerLine owner={owner} className="mt-0.75" />
          <CardActions thread={thread} owner={owner} onOpen={open} />
        </div>
      ) : (
        <div className="flex items-center gap-2.25 py-1.75 pr-2 pl-2.5">
          {mark}
          <div className="flex min-w-0 flex-1 flex-col">
            {link}
            <OwnerLine owner={owner} />
          </div>
          <CardAction thread={thread} owner={owner} onOpen={open} />
        </div>
      )}
    </div>
  )
})

type CardActionProps = {
  thread: ListThread
  owner: OwnerLabel
  onOpen: () => void
}

/** The answers of an approval or a question, and Open. */
function CardActions({ thread, owner, onOpen }: CardActionProps) {
  const commands = useRowCommands(thread, owner, onOpen)
  return (
    <div className="relative mt-2 flex items-end gap-1.5 self-stretch">
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <OwnerButtons commands={commands} wrap />
      </div>
      {commands.actions.some((action) => action.kind !== "open") && (
        <Button size="xs" variant="ghost" onClick={onOpen}>
          Open
        </Button>
      )}
    </div>
  )
}

/** The one button of a card of one line: its first action, else Open. */
function CardAction({ thread, owner, onOpen }: CardActionProps) {
  const commands = useRowCommands(thread, owner, onOpen, 1)
  return (
    <div className="relative flex max-w-1/2 shrink-0 flex-col items-end gap-1">
      {commands.actions.length === 0 && commands.sent === null ? (
        <Button size="xs" variant="outline" onClick={onOpen}>
          Open
        </Button>
      ) : (
        <OwnerButtons commands={commands} />
      )}
    </div>
  )
}
