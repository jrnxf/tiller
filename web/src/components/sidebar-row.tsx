// The rows of the sidebar list (thread sections spec 4.11): a thread as a row
// of one or two lines, its child threads under it, and a thread that needs
// the owner as a card.
import {
  hasNews,
  titleOf,
  type ListThread,
  type OpenCard,
  type OwnerLabel,
  type ThreadMark,
  type TreeNode,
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
  FirstLine,
  RowAge,
  RowLead,
  SecondLine,
  secondLineOf,
} from "@/components/row-fields"
import { ShownText } from "@/components/shown-text"
import { Button } from "@/components/ui/button"
import { togglePin, type RowPlaces } from "@/lib/sidebar-rows"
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
  onToggleFold,
  rowActions,
  muted,
  needs,
  quiet,
  inProject,
  indented,
  child,
  places,
  computers,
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
  /** The children that the fold opens: the ones in the tree under the row. */
  kids: number
  /** The most urgent mark of the children that the fold hides, or null. */
  kidsMark: ThreadMark | null
  /**
   * The fold of the children under the row (thread tools spec 5.7). Without
   * it (the "Needs you" filter), the rows are flat and no count shows.
   */
  fold?: "open" | "closed"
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
  /** The row is one step in, under the name of its project. */
  indented: boolean
  /** The row is a child thread, under its parent. */
  child: boolean
  /** Where each field shows. */
  places: RowPlaces
  /** The threads come from more than one computer. */
  computers: boolean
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
  const second =
    child || owner !== null ? [] : secondLineOf(thread, places, computers)
  const tall = second.length > 0
  const field = { thread, openCard, wakesAt, needs }
  const PinMark = pinned === true ? PinOffIcon : PinIcon
  return (
    <div
      data-slot="thread-row"
      data-lines={tall ? 2 : 1}
      onPointerMove={(event) => popover.current?.over(event, summary.id)}
      onPointerLeave={() => popover.current?.leave()}
      data-owned={owner !== null || undefined}
      className="group/row relative grid grid-cols-[auto_minmax(0,1fr)_auto_auto_0%] rounded-md data-owned:hover:bg-sidebar-accent/60 data-owned:has-data-selected:bg-sidebar-accent"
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
        title={muted ? "The last state the runner gave" : undefined}
        className={cn(
          "col-span-full row-start-1 grid min-w-0 grid-cols-subgrid rounded-md text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-muted:opacity-70",
          child ? "py-1" : "py-1.5",
          owner === null
            ? "group-hover/row:not-data-holds:not-data-selected:bg-sidebar-accent/60 data-holds:bg-sidebar-accent/40 data-selected:bg-sidebar-accent"
            : "pb-1",
        )}
      >
        <span
          data-slot="row-lead"
          className={cn(
            "col-start-1 row-start-1 flex min-h-5 items-center self-start",
            indented ? "pl-6.5" : "pl-2.5",
            tall && !inProject ? "row-span-2 pr-2.5" : "pr-2",
          )}
        >
          <RowLead
            thread={thread}
            needs={needs}
            seenSeq={seenSeq}
            kidsMark={kidsMark}
            inProject={inProject}
            tall={tall}
            quiet={quiet && !selected}
          />
        </span>
        <span className="col-start-2 row-start-1 flex h-5 min-w-0 items-center gap-1.5">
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
        {/* The row actions take the place of the small fields. */}
        <span
          data-slot="row-tail"
          className={cn(
            "col-start-4 row-start-1 flex h-5 min-w-13 items-center justify-end gap-1.75 pr-2.5 pl-1.75",
            actions !== null &&
              !full &&
              "group-hover/row:opacity-0 group-has-focus-visible/row:opacity-0 group-has-[[data-slot=row-actions]_[aria-expanded=true]]/row:opacity-0",
          )}
        >
          {child ? (
            <RowAge thread={thread} openCard={openCard} needs={needs} />
          ) : (
            <FirstLine {...field} places={places} computers={computers} />
          )}
        </span>
        {tall && (
          <span
            data-slot="row-second"
            className="col-start-2 col-end-5 row-start-2 flex h-4 min-w-0 items-center gap-2.25 pr-2.5"
          >
            <SecondLine {...field} fields={second} />
          </span>
        )}
        {owner !== null && (
          <OwnerLine
            owner={owner}
            className="col-start-2 col-end-5 row-start-2 pr-2.5"
          />
        )}
        {band !== null && (
          <span
            className={cn(
              "col-start-1 col-end-5 row-start-3 min-w-0",
              indented ? "pl-6.5" : "pl-2.5",
            )}
          >
            <BandLead openCard={openCard} band={band} />
          </span>
        )}
      </Link>
      {kids > 0 && fold !== undefined && (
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
            child ? "mt-1" : "mt-1.5",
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
            child ? "top-0.5" : "top-1",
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
    </div>
  )
})

/** The id of the box of the children of a row, for `aria-controls`. */
function childrenIdOf(id: string): string {
  return `thread-children-${id}`
}

export type RowFold = React.ComponentProps<typeof ThinRow>["fold"]

/**
 * A row and, under it, its children, one step in (thread tools spec 5.7).
 * With `folded` null (the filter), the rows have no fold.
 */
export function TreeRows({
  node,
  folded,
  depth = 0,
  indented = false,
  isTall,
  renderRow,
}: {
  node: TreeNode
  /** The parents that hide their children. */
  folded: ReadonlySet<string> | null
  depth?: number
  /** The top row is one step in, so its children start further in. */
  indented?: boolean
  /** The top row has two lines and a large icon: its children start further in. */
  isTall: (thread: ListThread) => boolean
  renderRow: (node: TreeNode, fold: RowFold, depth: number) => React.ReactNode
}) {
  const id = node.thread.summary.id
  const open = folded !== null && !folded.has(id)
  const fold: RowFold =
    folded === null || node.children.length === 0
      ? undefined
      : open
        ? "open"
        : "closed"
  return (
    <>
      {renderRow(node, fold, depth)}
      {open && node.children.length > 0 && (
        <div
          id={childrenIdOf(id)}
          role="group"
          aria-label={`Child threads of ${titleOf(node.thread.summary)}`}
          data-slot="thread-children"
          className={cn(
            "flex flex-col gap-px",
            indented
              ? "pl-10"
              : depth === 0 && isTall(node.thread)
                ? "pl-9"
                : "pl-6",
          )}
        >
          {node.children.map((child) => (
            <TreeRows
              key={`${child.thread.source}:${child.thread.summary.id}`}
              node={child}
              folded={folded}
              depth={depth + 1}
              isTall={isTall}
              renderRow={renderRow}
            />
          ))}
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
