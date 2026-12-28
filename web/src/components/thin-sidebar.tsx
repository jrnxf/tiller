// The thin sidebar (desktop shell spec 5.7): the top row, the search row, the
// threads by section or by repository (thread sections spec 4.10), and the
// foot with "Needs you", the other screens and the quota. It reads the shared thread list (`@/app/thread-list`).
//
// The slots: later tasks fill them and change nothing else here.
// - `banner`: a line or a banner under the search row, over the list (the
//   runner states, spec 5.5).
// - `rowActions`: the actions at the right of a row (the row menu, 5.17).
// - `foot`: rows over the foot bar (the update row, 5.21).
// - `quota`: the quota at the right of the foot bar, which opens Usage
//   (settings dialog spec 5.2).
// - `muted`: a row keeps its last state with a muted mark (the runner
//   states, 5.5).
// - `quiet`: the banner says why the list is empty, so "No threads yet."
//   does not show (5.5).
import {
  defaultDropAnimationSideEffects,
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useSensor,
  useSensors,
  type DragStartEvent,
  type DropAnimation,
} from "@dnd-kit/core"
import { restrictToVerticalAxis } from "@dnd-kit/modifiers"
import { getEventCoordinates } from "@dnd-kit/utilities"
import {
  foldedAncestor,
  hasNews,
  isSnoozed,
  modelLabel,
  capOrder,
  moveGroup,
  orderGroups,
  providerLabelOf,
  needsYouGroups,
  type OpenCard,
  type OwnerLabel,
  placeKey,
  placeLabel,
  sectionsOf,
  seenSeqOf,
  shortAge,
  thinStatusOf,
  threadsOfTree,
  threadTree,
  titleOf,
  treeRowIds,
  type ListThread,
  type ThinStatus,
  type ThreadGroup,
  type TreeNode,
} from "@jrnxf/tiller/chat/client"
import { Link, useNavigate } from "@tanstack/react-router"
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual"
import {
  ArchiveIcon,
  ChevronDownIcon,
  EllipsisIcon,
  GitForkIcon,
  GripVerticalIcon,
  InboxIcon,
  KanbanIcon,
  Settings2Icon,
} from "lucide-react"
import * as React from "react"
import { flushSync } from "react-dom"

import { useReportShown, useThreadListSnapshot } from "@/app/thread-list"
import { AgentMark } from "@/components/agent-mark"
import { AutomationMark } from "@/components/automation-mark"
import {
  BandLead,
  bandsOpenMs,
  BandSide,
  CountLine,
  KeyHint,
  OwnerButtons,
  useFullListKeys,
  useRowBand,
  useRowCommands,
  type FullList,
} from "@/components/full-list"
import { LostCommands } from "@/components/lost-commands"
import { screens } from "@/components/nav"
import { PlaceLabel } from "@/components/place-chip"
import { PullRequestBadge } from "@/components/pull-request-icon"
import { PlaceMark } from "@/components/repo-mark"
import { useRowActions } from "@/components/row-menu"
import { useSettings } from "@/components/settings/use-settings"
import { ShownText } from "@/components/shown-text"
import { SidebarFilter, type SidebarView } from "@/components/sidebar-filter"
import { TaskMark } from "@/components/task-mark"
import {
  ThreadPopover,
  type ThreadPopoverHandle,
} from "@/components/thread-popover"
import { WaitingThreads } from "@/components/thread/waiting-threads"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { SearchRow, SidebarTop } from "@/components/window-bar"
import { GROUP_FLASH_MS, useGroupFlasher } from "@/components/workspace/parts"
import { reducedMotion } from "@/hooks/use-media-query"
import { useClockValue } from "@/lib/clock"
import { keyAria, keyLabel, keyRow, type KeyId } from "@/lib/keys"
import { cn } from "@/lib/utils"

export type SidebarSlots = {
  banner?: React.ReactNode
  rowActions?: (thread: ListThread) => React.ReactNode
  foot?: React.ReactNode
  quota?: React.ReactNode
  /** Opens the Archived view: the icon of the foot shows only with it. */
  openArchived?: () => void
  muted?: (thread: ListThread) => boolean
  quiet?: boolean
}

/** The key of the folded groups of this device. */
const FOLDS_KEY = "tiller:sidebar-folds"

/**
 * The key of the order of the groups of this device (app shape issue 06),
 * next to their folds. It holds the group keys, first group first.
 */
const ORDER_KEY = "tiller:sidebar-order"

/**
 * The most group keys the order keeps: a key with no group goes first, then
 * a key at the end.
 */
const ORDER_MAX = 200

/**
 * The key of the folded parents of this device (thread tools spec 5.7). A
 * parent is open by default, so the list holds the folded ones.
 */
const CHILD_FOLDS_KEY = "tiller:sidebar-child-folds"

/** The key of the folded sections of this device. */
const SECTION_FOLDS_KEY = "tiller:sidebar-section-folds"

/** The key of the form of the list of this device. */
const VIEW_KEY = "tiller:sidebar-list"

/** The key of the project that the list of this device shows. */
const PROJECT_KEY = "tiller:sidebar-project"

/** The sections with a name, in their order, each with its stable id. */
const namedSections = [
  { id: "section-working", section: "working", label: "Working", slim: false },
  { id: "section-snoozed", section: "snoozed", label: "Snoozed", slim: true },
] as const

type NamedSection = (typeof namedSections)[number]

/** The sections that start folded: the list opens on what matters now. */
const FOLDED_SECTIONS: readonly string[] = ["section-snoozed"]

/** The most folded parents the device keeps: the oldest fold goes first. */
const CHILD_FOLDS_MAX = 200

/** The keys kept on this device under `key`, each once, in their order. */
function readKeys(
  key: string,
  initial: readonly string[] = [],
): readonly string[] {
  try {
    const text = localStorage.getItem(key)
    if (text === null) return initial
    const kept: unknown = JSON.parse(text)
    return Array.isArray(kept)
      ? [
          ...new Set(
            kept.filter((key): key is string => typeof key === "string"),
          ),
        ]
      : initial
  } catch {
    return initial
  }
}

/** A choice kept on this device under `key`, or null for the default. */
function useKept(key: string) {
  const [value, setValue] = React.useState(() => {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  })
  const keep = React.useCallback(
    (next: string | null) => {
      setValue(next)
      try {
        if (next === null) localStorage.removeItem(key)
        else localStorage.setItem(key, next)
      } catch {
        // No storage: the choice lasts until a reload.
      }
    },
    [key],
  )
  return [value, keep] as const
}

/**
 * The order of the groups that the owner set on this device (app shape
 * issue 06): a drag of a group header, or "Move up" and "Move down" in its
 * menu. A group that the order does not name goes first.
 */
function useGroupOrder() {
  const [order, setOrder] = React.useState(() => readKeys(ORDER_KEY))
  /**
   * Moves the group `key` to the index `to` of the groups that show. `all`
   * holds every group, shown or not.
   */
  const move = React.useCallback(
    (
      all: readonly string[],
      shown: readonly string[],
      key: string,
      to: number,
    ) => {
      setOrder((before) => {
        const next = capOrder(
          moveGroup(before, all, shown, key, to),
          new Set(all),
          ORDER_MAX,
        )
        try {
          localStorage.setItem(ORDER_KEY, JSON.stringify(next))
        } catch {
          // No storage: the order lasts until a reload.
        }
        return next
      })
    },
    [],
  )
  return { order, move }
}

/**
 * The folds kept on this device under `storageKey`: the folded groups (spec
 * 5.7, issue 05 item 6), the folded parents (thread tools issue 09) or the
 * folded sections. `initial` holds the folds of a device that kept none.
 */
function useFolds(
  storageKey: string,
  {
    max = Number.POSITIVE_INFINITY,
    initial,
  }: { max?: number; initial?: readonly string[] } = {},
) {
  const [folds, setFolds] = React.useState<ReadonlySet<string>>(
    () => new Set(readKeys(storageKey, initial)),
  )
  const toggle = React.useCallback(
    (key: string) => {
      setFolds((before) => {
        const next = new Set(before)
        if (!next.delete(key)) next.add(key)
        try {
          localStorage.setItem(
            storageKey,
            JSON.stringify([...next].slice(-max)),
          )
        } catch {
          // No storage: the fold lasts until a reload.
        }
        return next
      })
    },
    [storageKey, max],
  )
  return { folds, toggle }
}

/**
 * The provider and the model, whole: "Claude · Opus 5.5". It is the hover
 * title and the name of the agent mark of a row. A summary can name no
 * model, and then it is the provider alone.
 */
function engineOf(thread: ListThread): string {
  const { provider, model } = thread.summary
  return model === ""
    ? providerLabelOf(provider)
    : `${providerLabelOf(provider)} · ${modelLabel(model)}`
}

/** The color of the status of a row, by `status.state`: waiting reads in the attention color. */
const statusTone: Record<string, string> = {
  running: "text-live",
  waiting: "text-attn",
  failed: "text-muted-foreground",
  idle: "text-muted-foreground",
}

/**
 * The status of a row as one string, so the clock draws the row status
 * again only when its text changes ("18m" once a minute).
 */
function statusKey(status: ThinStatus | null): string {
  return status === null ? "" : JSON.stringify(status)
}

function statusOfKey(key: string): ThinStatus | null {
  return key === "" ? null : (JSON.parse(key) as ThinStatus)
}

/** The state of a row at its end: live with its ring and age, or failed. */
export function RowStatus({
  thread,
  openCard,
}: {
  thread: ListThread
  /** The open card of the thread (`ThreadListSnapshot.openCards`), or null. */
  openCard: OpenCard | null
}) {
  const key = useClockValue((now) =>
    statusKey(thinStatusOf(thread.summary, openCard, now)),
  )
  const status = statusOfKey(key)
  if (status === null) return null
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs num">
      <span
        data-slot="row-status"
        data-state={status.state}
        className={cn("flex items-center gap-1", statusTone[status.state])}
      >
        {status.ring && (
          <span
            aria-hidden
            className="size-2.5 shrink-0 animate-spin-slow status-ring motion-reduce:animate-none"
          />
        )}
        {status.text}
      </span>
    </span>
  )
}

/** The time until a snoozed row wakes, in place of its age. */
function WakeTime({ until }: { until: number }) {
  const left = useClockValue((now) => shortAge(until - now))
  return (
    <span
      data-slot="row-wake"
      title={`Wakes in ${left}`}
      className="ml-auto shrink-0 text-xs text-muted-foreground num"
    >
      {left}
    </span>
  )
}

/** The text of part 3 in a thin row of the filter: what the owner does. */
function OwnerLine({ owner }: { owner: OwnerLabel }) {
  return (
    <span
      data-slot="owner-line"
      data-who={owner.who}
      data-case={owner.case}
      title={owner.text}
      className="mt-1 truncate text-xs leading-4 text-soft-foreground"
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
      className="col-start-1 row-start-2 flex min-w-0 flex-col items-start gap-1 px-2.5 pb-1.5"
    >
      <OwnerButtons commands={commands} wrap />
    </div>
  )
}

/** "2 child threads". */
function kidsLabel(kids: number): string {
  return `${kids} child ${kids === 1 ? "thread" : "threads"}`
}

/** The child count of a row: a chip at the start of its last line. */
const kidsChip =
  "inline-flex h-4 shrink-0 items-center gap-0.75 rounded-xs bg-fg7 px-1 meta-size font-medium text-muted-foreground num"

function KidsCount({ kids }: { kids: number }) {
  return (
    <>
      <GitForkIcon aria-hidden data-slot="kids-icon" className="size-[11px]" />
      {kids}
    </>
  )
}

/**
 * A row of the list. It gets only its own data, never the whole snapshot,
 * and it is memoized: a change to one thread draws one row again, not
 * each row of the list.
 */
const ThinRow = React.memo(function ThinRow({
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
  fold,
  onToggleFold,
  rowActions,
  muted,
  quiet,
  slim,
  wakesAt,
  onNavigate,
  onOpen,
  popover,
}: {
  thread: ListThread
  /** The open card of the thread (`ThreadListSnapshot.openCards`), or null. */
  openCard: OpenCard | null
  /** The seen mark of the thread (`seenSeqOf`). */
  seenSeq: number
  selected: boolean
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
  /**
   * The fold of the children under the row (thread tools spec 5.7). With
   * it, the child count is the button that opens and closes the fold.
   * Without it (the "Needs you" filter), the rows are flat and no count shows.
   */
  fold?: "open" | "closed"
  /** Opens or closes the fold of the row with this id. */
  onToggleFold?: (id: string) => void
  /** The actions at the right of the row (`SidebarSlots.rowActions`). */
  rowActions?: (thread: ListThread) => React.ReactNode
  muted: boolean
  /** The row is in a section that waits on nothing of the owner. */
  quiet: boolean
  /** The row is one line: its mark, its title and its time. */
  slim: boolean
  /** When the snooze of the thread ends, or null: it has none. */
  wakesAt: number | null
  onNavigate?: () => void
  /** Opens a thread from the full list: the list shrinks first. */
  onOpen: (id: string) => void
  /** The popover of the list: the row tells it about the pointer. */
  popover: React.RefObject<ThreadPopoverHandle | null>
}) {
  const { summary } = thread
  const rowBand = useRowBand(thread, seenSeq, openCard, banded || filtered)
  const band = banded ? rowBand : null
  // The filter of a thin list: the row shows part 3 under its lines.
  const owner = !banded && filtered ? (rowBand?.owner ?? null) : null
  const actions = rowActions?.(thread)
  const news = hasNews(summary, seenSeq)
  const place = (
    <PlaceMark
      place={summary.place}
      machine={thread.source}
      className={quiet && !selected ? "opacity-65" : undefined}
    />
  )
  const title = (
    <>
      <AutomationMark thread={thread} />
      <span
        data-slot="row-title"
        className={cn(
          "truncate text-sm",
          selected
            ? "font-medium text-sidebar-title-open"
            : news && !quiet
              ? "font-medium text-sidebar-title-new"
              : "text-sidebar-title",
        )}
      >
        {titleOf(summary)}
      </span>
    </>
  )
  // The row actions take the place of the status.
  const status = (
    <span
      className={cn(
        "ml-auto flex shrink-0 items-center",
        actions !== null &&
          actions !== undefined &&
          "group-hover/row:opacity-0 group-has-focus-visible/row:opacity-0 group-has-[[data-slot=row-actions]_[aria-expanded=true]]/row:opacity-0",
      )}
    >
      {wakesAt === null ? (
        <RowStatus thread={thread} openCard={openCard} />
      ) : (
        <WakeTime until={wakesAt} />
      )}
    </span>
  )
  // The room of the fold button, which sits over it: a button cannot live
  // inside a link.
  const kidsRoom = kids > 0 && (
    <span aria-hidden className={cn(kidsChip, "invisible")}>
      <KidsCount kids={kids} />
    </span>
  )
  return (
    <div
      data-slot="thread-row"
      data-slim={slim || undefined}
      onPointerMove={(event) => popover.current?.over(event, summary.id)}
      onPointerLeave={() => popover.current?.leave()}
      data-owned={owner !== null || undefined}
      className="group/row relative grid rounded-md data-owned:hover:bg-sidebar-accent/60 data-owned:has-data-selected:bg-sidebar-accent"
    >
      <Link
        to="/threads/$threadId"
        params={{ threadId: summary.id }}
        onClick={(event) => {
          // A plain click on a card opens the thread after the shrink. A
          // click with a modifier keeps its own meaning (a new window).
          const plain =
            event.button === 0 &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey
          if (full && plain) {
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
          "col-start-1 row-start-1 flex min-w-0 flex-col rounded-md px-2.5 py-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-muted:opacity-70",
          owner === null
            ? "group-hover/row:not-data-holds:not-data-selected:bg-sidebar-accent/60 data-holds:bg-sidebar-accent/40 data-selected:bg-sidebar-accent"
            : "pb-1",
        )}
      >
        {slim ? (
          <span className="flex h-5 min-w-0 items-center gap-2.5">
            {kidsRoom}
            {place}
            {title}
            {status}
          </span>
        ) : (
          <>
            <span className="flex h-5 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              {place}
              <span data-slot="row-project" className="min-w-0 truncate">
                {placeLabel(summary.place)}
              </span>
              {status}
            </span>
            <span className="mt-1 flex h-5 min-w-0 items-center gap-1.5">
              {title}
            </span>
            <span className="mt-0.5 flex h-4 min-w-0 items-center gap-1.5">
              {kidsRoom}
              <PlaceLabel thread={thread} />
              <span className="ml-auto flex shrink-0 items-center gap-1.5">
                <TaskMark tasks={summary.tasks} />
                <PullRequestBadge pullRequests={summary.pullRequests} />
                <AgentMark
                  provider={summary.provider}
                  title={engineOf(thread)}
                  className="opacity-60 group-hover/row:opacity-100"
                />
              </span>
            </span>
          </>
        )}
        {owner !== null && <OwnerLine owner={owner} />}
        {band !== null && <BandLead openCard={openCard} band={band} />}
      </Link>
      {kids > 0 && fold !== undefined && (
        <button
          type="button"
          data-slot="row-kids"
          aria-expanded={fold === "open"}
          aria-controls={fold === "open" ? childrenIdOf(summary.id) : undefined}
          aria-label={kidsLabel(kids)}
          title={`${fold === "open" ? "Hide" : "Show"} ${kidsLabel(kids)}`}
          onClick={() => onToggleFold?.(summary.id)}
          className={cn(
            kidsChip,
            slim ? "top-2.5" : "top-13.5",
            "absolute left-2.5 outline-none group-has-data-muted/row:opacity-70 before:absolute before:-inset-1 hover:bg-fg10 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
          )}
        >
          <KidsCount kids={kids} />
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
      {actions !== null && actions !== undefined && (
        <div
          data-slot="row-actions"
          className="absolute top-1.5 right-1.5 opacity-0 group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 has-aria-expanded:opacity-100"
        >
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

type RowFold = React.ComponentProps<typeof ThinRow>["fold"]

/**
 * A row and, under it, its children with the tree lines (thread tools spec
 * 5.7): one vertical line down the left edge of the children, at the center
 * of the fork icon of the parent, and an elbow to each child. The line ends
 * at the elbow of the last child. With `folds` null (the filter), the rows
 * have no fold.
 */
function TreeRows({
  node,
  folds,
  slim,
  renderRow,
}: {
  node: TreeNode
  /** The rows are one line, with 1px between them. */
  slim: boolean
  folds: { folds: ReadonlySet<string>; toggle: (key: string) => void } | null
  renderRow: (
    thread: ListThread,
    fold: RowFold,
    kids: number,
  ) => React.ReactNode
}) {
  const id = node.thread.summary.id
  const childrenId = childrenIdOf(id)
  const open = folds !== null && !folds.folds.has(id)
  const fold: RowFold =
    folds === null || node.children.length === 0
      ? undefined
      : open
        ? "open"
        : "closed"
  return (
    <>
      {renderRow(node.thread, fold, node.children.length)}
      {open && node.children.length > 0 && (
        <div
          id={childrenId}
          role="group"
          aria-label={`Child threads of ${titleOf(node.thread.summary)}`}
          data-slot="thread-children"
          className={cn("flex flex-col", slim ? "gap-px" : "gap-1.25")}
        >
          {node.children.map((child, index) => {
            const last = index === node.children.length - 1
            return (
              <div
                key={`${child.thread.source}:${child.thread.summary.id}`}
                data-slot="tree-child"
                className={cn(
                  "relative flex flex-col pl-7",
                  slim ? "gap-px" : "gap-1.25",
                )}
              >
                {/* The center of the fork icon: 10px of row, 4px of chip, half of 11px. */}
                <span
                  aria-hidden
                  data-slot="tree-line"
                  className={cn(
                    "absolute left-[19px] w-px bg-border-strong",
                    slim ? "-top-px" : "-top-1.25",
                    last ? (slim ? "h-5" : "h-6") : "bottom-0",
                  )}
                />
                {/* The center of line 1 of the child: 8px of row, half of 20px. */}
                <span
                  aria-hidden
                  data-slot="tree-elbow"
                  className="absolute top-[18px] left-[19px] h-px w-[9px] bg-border-strong"
                />
                <TreeRows
                  node={child}
                  folds={folds}
                  slim={slim}
                  renderRow={renderRow}
                />
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}

/**
 * dnd-kit says nothing: its words name the raw key of a group. The sidebar
 * speaks the moves itself, with the name that the header shows.
 */
const quietAnnouncements = {
  onDragStart: () => undefined,
  onDragOver: () => undefined,
  onDragEnd: () => undefined,
  onDragCancel: () => undefined,
}

/** The commands of the menu of a group header, with their stable ids. */
const groupMoves = [
  { id: "group-move-up", label: "Move up", by: -1 },
  { id: "group-move-down", label: "Move down", by: 1 },
] as const

/**
 * The time and the curve of a group drop: the lifted header and the rows
 * that make room for it move together.
 */
const DROP_MS = 200
const DROP_EASE = "cubic-bezier(0.25, 1, 0.5, 1)"

const dropAnimation: DropAnimation = {
  duration: DROP_MS,
  easing: DROP_EASE,
  sideEffects: defaultDropAnimationSideEffects({
    styles: { active: { opacity: "0" } },
  }),
}

/** The point of a right-click, as the anchor of the menu. */
function pointAnchor(x: number, y: number) {
  return {
    getBoundingClientRect: () =>
      DOMRect.fromRect({ x, y, width: 0, height: 0 }),
  }
}

/** The face of a group header: the mark, the name, the count and the fold. */
function GroupFace({
  group,
  folded,
  count,
}: {
  group: ThreadGroup
  folded: boolean
  count: number
}) {
  const label = placeLabel(group.place)
  return (
    <>
      <PlaceMark
        place={group.place}
        machine={group.threads[0]?.source}
        className="opacity-65 group-hover/header:opacity-100"
      />
      <span className="truncate">{label}</span>
      <span
        data-slot="group-meta"
        className="ml-auto flex items-center gap-0.5 not-pointer-coarse:group-hover/header:invisible not-pointer-coarse:group-has-[[data-slot=group-menu-trigger]:focus-visible]/header:invisible not-pointer-coarse:group-has-[[data-slot=group-menu-trigger][data-popup-open]]/header:invisible"
      >
        <span className="text-xs font-normal text-muted-foreground num">
          {count}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-icon transition-transform duration-120 ease-out motion-reduce:transition-none",
            folded && "-rotate-90",
          )}
        />
      </span>
    </>
  )
}

const headerClass =
  "flex h-8 w-full items-center gap-1.5 rounded-md px-2.5 text-left text-ui font-medium text-muted-foreground outline-none"

/** The header of a section: its name, its count and its fold. */
function SectionHeader({
  section,
  folded,
  count,
  onToggle,
}: {
  section: NamedSection
  folded: boolean
  count: number
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      data-slot="section-header"
      data-section={section.id}
      aria-expanded={!folded}
      onClick={onToggle}
      className={cn(
        headerClass,
        "text-xs hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
      )}
    >
      <span className="truncate">{section.label}</span>
      <span className="ml-auto flex items-center gap-2 font-normal num">
        {count}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-icon transition-transform duration-120 ease-out motion-reduce:transition-none",
            folded && "-rotate-90",
          )}
        />
      </span>
    </button>
  )
}

/** The header under the pointer while the owner drags it (app shape 06). */
function LiftedHeader({
  group,
  folded,
  count,
}: {
  group: ThreadGroup
  folded: boolean
  count: number
}) {
  return (
    <div
      data-slot="group-lifted"
      className={cn(
        headerClass,
        // The room of the menu trigger on a touch screen, as in the row.
        "relative cursor-grabbing bg-sidebar-accent shadow-lg pointer-coarse:pr-8",
      )}
    >
      <GripVerticalIcon
        aria-hidden
        className="absolute -left-0.5 size-3 text-muted-foreground"
      />
      <GroupFace group={group} folded={folded} count={count} />
    </div>
  )
}

function GroupHeader({
  group,
  folded,
  count,
  index,
  total,
  onToggle,
  onMove,
}: {
  group: ThreadGroup
  folded: boolean
  count: number
  /** The place of the group among the groups that show. */
  index: number
  total: number
  onToggle: () => void
  /** Moves the group by one place: -1 up, 1 down. */
  onMove: (by: -1 | 1) => void
}) {
  const label = placeLabel(group.place)
  const { setNodeRef, listeners, isDragging, active } = useDraggable({
    id: group.key,
  })
  const [open, setOpen] = React.useState(false)
  const [point, setPoint] = React.useState<ReturnType<
    typeof pointAnchor
  > | null>(null)
  return (
    <div
      ref={setNodeRef}
      data-slot="group-row"
      data-group={group.key}
      onContextMenu={(event) => {
        event.preventDefault()
        // A right-click or a long-press during a drag opens no menu over
        // the lifted header.
        if (active !== null) return
        setPoint(pointAnchor(event.clientX, event.clientY))
        setOpen(true)
      }}
      className={cn("group/header relative", isDragging && "opacity-40")}
    >
      <button
        type="button"
        data-slot="group-header"
        aria-expanded={!folded}
        onClick={onToggle}
        {...listeners}
        className={cn(
          headerClass,
          // A touch screen has no hover, so the menu trigger shows at all
          // times, in its own room at the right of the count and the fold.
          "hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:pr-8",
        )}
      >
        <GroupFace group={group} folded={folded} count={count} />
      </button>
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setPoint(null)
        }}
      >
        <DropdownMenuTrigger
          data-slot="group-menu-trigger"
          render={
            <button
              type="button"
              aria-label={`Actions for ${label}`}
              className="pointer-events-none absolute top-0.5 right-1 inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none group-hover/header:pointer-events-auto group-hover/header:opacity-100 hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:pointer-events-auto data-popup-open:bg-sidebar-accent data-popup-open:text-foreground data-popup-open:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [&_svg]:size-4"
            />
          }
        >
          <EllipsisIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          data-slot="group-menu"
          align="end"
          {...(point === null ? {} : { anchor: point, align: "start" })}
          className="w-auto min-w-40"
        >
          {groupMoves.map((move) => (
            <DropdownMenuItem
              key={move.id}
              data-command={move.id}
              disabled={index + move.by < 0 || index + move.by >= total}
              onClick={() => onMove(move.by)}
            >
              {move.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/**
 * The words of a screen reader about a move of a group (app shape issue
 * 06). The count makes the same words twice read as new.
 */
function MoveStatus({
  sayToRef,
}: {
  sayToRef: React.RefObject<(text: string) => void>
}) {
  const [spoken, setSpoken] = React.useState({ text: "", n: 0 })
  React.useLayoutEffect(() => {
    sayToRef.current = (text) =>
      setSpoken((before) => ({ text, n: before.n + 1 }))
  }, [sayToRef])
  return (
    <div
      data-slot="group-move-status"
      role="status"
      aria-live="assertive"
      aria-atomic="true"
      className="sr-only"
    >
      <span key={spoken.n}>{spoken.text}</span>
    </div>
  )
}

/** Rows in the shape of thin rows, while the list loads (issue 05 item 10). */
function SkeletonRows() {
  return (
    <div
      data-slot="sidebar-skeleton"
      aria-hidden
      className="flex flex-col gap-1.25 pt-0.5"
    >
      {[0, 1, 2, 3].map((n) => (
        <div key={n} className="flex flex-col px-2.5 py-2">
          <div className="flex h-5 items-center gap-1.5">
            <Skeleton shape="mark" className="size-4" />
            <Skeleton className="h-3 w-14" />
            <Skeleton className="ml-auto h-3 w-6" />
          </div>
          <div className="mt-1 flex h-5 items-center">
            <Skeleton className={cn("h-3.5", n % 2 === 0 ? "w-40" : "w-32")} />
          </div>
          <div className="mt-0.5 flex h-4 items-center gap-1.5">
            <Skeleton className="size-3.5" />
            <Skeleton className="mr-auto h-3 w-8" />
            <Skeleton shape="mark" className="size-3" />
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * A part of the list: the rows with no header, the group of a repository, or
 * a section with a name.
 */
type Block = { nodes: readonly TreeNode[]; folded: boolean } & (
  | { kind: "rows" }
  | { kind: "group"; group: ThreadGroup }
  | { kind: "section"; section: NamedSection }
)

/** Each thread as a row of its own, with no fold that can hide it. */
function flat(threads: readonly ListThread[]): TreeNode[] {
  return threads.map((thread) => ({ thread, children: [] }))
}

/** The group with only the threads that `keep` takes. */
function groupWith(
  group: ThreadGroup,
  keep: (thread: ListThread) => boolean,
): ThreadGroup {
  const threads = group.threads.filter(keep)
  return { ...group, threads, count: threads.length }
}

/**
 * An item of the virtual list: a header, or a top-level row with its open
 * children under it (one item, so the tree lines stay in one box). A `low`
 * item is of a section with a name: with free space in the list, the sections
 * sit at its end.
 */
type ListItem =
  | {
      kind: "group"
      key: string
      group: ThreadGroup
      folded: boolean
      /** The index of the last item of the group. */
      last: number
    }
  | {
      kind: "section"
      key: string
      section: NamedSection
      folded: boolean
      count: number
      low: true
    }
  | {
      kind: "node"
      key: string
      low: boolean
      slim: boolean
      node: TreeNode
      /** The ids of the rows of the item in view: the row and its open children. */
      rows: readonly string[]
    }

/**
 * The height of an item before the list measures it. Each item has the gap
 * over it, the first one too, so an item that moves to the top keeps the
 * height that the list measured.
 */
function estimateOf(item: ListItem | undefined): number {
  if (item === undefined) return 83
  // A node draws its row and each child row under an open fold: an estimate
  // of one row puts the end of the list short until the user scrolls by it.
  if (item.kind === "node") {
    return (item.slim ? 37 : 83) * Math.max(1, item.rows.length)
  }
  return 33
}

/**
 * An icon of the foot bar: a square button with its name and key in a
 * tooltip. `render` is the button or the link it draws as.
 */
const footIcon =
  "relative flex size-8 shrink-0 items-center justify-center rounded-md text-sidebar-icon outline-none hover:bg-sidebar-accent/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[status=active]:bg-sidebar-accent data-[status=active]:text-foreground aria-pressed:bg-sidebar-accent aria-pressed:text-foreground [&>svg]:size-4"

function FootButton({
  label,
  keyId,
  render,
  children,
}: {
  label: string
  keyId?: KeyId
  render: React.ReactElement
  children: React.ReactNode
}) {
  const chord = keyId === undefined ? undefined : keyRow(keyId).chord
  return (
    <Tooltip>
      <TooltipTrigger
        render={render}
        aria-keyshortcuts={chord === undefined ? undefined : keyAria(chord)}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>
        <span className="flex items-center gap-2">
          {label}
          {chord !== undefined && <Kbd>{keyLabel(chord)}</Kbd>}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

/** A row of the foot slot, over the foot bar. */
export const navRow =
  "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-foreground outline-none hover:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:bg-sidebar-accent data-active:bg-sidebar-accent [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"

export function ThinSidebar({
  selectedThread,
  needsOnly,
  onNeedsOnly,
  slots = {},
  onSearch,
  onNavigate,
  fullList,
  className,
}: {
  /** The id of the open thread, for the selected row. */
  selectedThread: string | undefined
  /** The "Needs you" filter is on. The shell holds it, so the palette sets it. */
  needsOnly: boolean
  onNeedsOnly: (on: boolean) => void
  slots?: SidebarSlots
  onSearch: () => void
  /** Runs after a click on a link: the sheet closes. */
  onNavigate?: () => void
  /**
   * The full list (spec 5.8): the sidebar of a wide window grows into it.
   * The narrow sheet has none.
   */
  fullList?: FullList
  className?: string
}) {
  const snapshot = useThreadListSnapshot()
  const settings = useSettings()
  const { folds, toggle } = useFolds(FOLDS_KEY)
  const childFolds = useFolds(CHILD_FOLDS_KEY, { max: CHILD_FOLDS_MAX })
  const sectionFolds = useFolds(SECTION_FOLDS_KEY, { initial: FOLDED_SECTIONS })
  const groupOrder = useGroupOrder()
  const [keptView, keepView] = useKept(VIEW_KEY)
  const view: SidebarView =
    keptView === "repository" ? "repository" : "sections"
  // A project with no thread left filters nothing: its button could not say
  // why the list is empty.
  const [keptProject, keepProject] = useKept(PROJECT_KEY)
  const project =
    snapshot.groups.find((group) => group.key === keptProject) ?? null
  const projectKey = project?.key ?? null
  const { needsYou, marks, now } = snapshot
  const sections = React.useMemo(() => {
    const inProject = (thread: ListThread) =>
      projectKey === null || placeKey(thread.summary.place) === projectKey
    // The filter shows the threads of the one count (spec 5.10), so the
    // project never hides one of them.
    return sectionsOf(
      needsOnly ? snapshot.threads : snapshot.threads.filter(inProject),
      { needsYou, marks, now },
    )
  }, [needsOnly, projectKey, snapshot.threads, needsYou, marks, now])
  // The groups of the view by repository, in the order of this device (app
  // shape issue 06), with the threads that are in no section under them.
  const groups = React.useMemo(() => {
    if (view === "sections") return []
    if (needsOnly) {
      return orderGroups(
        needsYouGroups(snapshot.groups, needsYou),
        groupOrder.order,
      )
    }
    const under = new Set(
      sections.snoozed.flatMap(threadsOfTree).map((row) => row.summary.id),
    )
    return orderGroups(
      snapshot.groups
        .filter((group) => projectKey === null || group.key === projectKey)
        .map((group) =>
          groupWith(group, (thread) => !under.has(thread.summary.id)),
        )
        .filter((group) => group.count > 0),
      groupOrder.order,
    )
  }, [
    view,
    needsOnly,
    projectKey,
    sections,
    snapshot.groups,
    needsYou,
    groupOrder.order,
  ])
  const shownKeys = React.useMemo(
    () => groups.map((group) => group.key),
    [groups],
  )
  const allKeys = React.useMemo(
    () => snapshot.groups.map((group) => group.key),
    [snapshot.groups],
  )
  /** The name of a group as the header shows it, for a screen reader. */
  const labelOf = React.useCallback(
    (key: string) => {
      const group = snapshot.groups.find((other) => other.key === key)
      return group === undefined ? key : placeLabel(group.place)
    },
    [snapshot.groups],
  )
  // What a screen reader says about a move of a group (app shape issue 06).
  // The words live in a small part of their own, so a word draws only it.
  const sayToRef = React.useRef<(text: string) => void>(() => {})
  const say = React.useCallback((text: string) => sayToRef.current(text), [])
  // The one count of spec 5.10.
  const needsCount = snapshot.counts.needYou
  const navigate = useNavigate()
  const banded = fullList?.mounted ?? false
  const full = fullList?.full ?? false
  const shrink = fullList?.shrink

  // The keyboard mark of the full list starts on the open thread.
  const [mark, setMark] = React.useState<string | null>(null)
  const [markedFull, setMarkedFull] = React.useState(full)
  if (markedFull !== full) {
    setMarkedFull(full)
    if (full) setMark(selectedThread ?? null)
  }
  // The marked card stays in view. At the grow, the scroll waits for the
  // bands to open, because the cards below the first one move down.
  const navRef = React.useRef<HTMLElement>(null)
  const popoverRef = React.useRef<ThreadPopoverHandle>(null)
  const scrolledFull = React.useRef(false)
  // Brings a row into view. A row out of view is not in the page: the list
  // scrolls to its item first. The virtual list below sets it.
  const scrollToRow = React.useRef<(id: string) => void>(() => undefined)
  React.useEffect(() => {
    if (!full) {
      scrolledFull.current = false
      return
    }
    if (mark === null) return
    const scroll = () => scrollToRow.current(mark)
    if (scrolledFull.current) {
      scroll()
      return
    }
    scrolledFull.current = true
    const nav = navRef.current
    if (nav === null || bandsOpenMs() === 0) {
      scroll()
      return
    }
    // The bands open on the next frame, so a timer of their time ends a
    // frame early. The end of their transition is the true end; the timer
    // is for a transition that does not run.
    const onEnd = (event: TransitionEvent) => {
      if (event.propertyName !== "grid-template-rows") return
      done()
    }
    const timer = setTimeout(() => done(), bandsOpenMs() + 100)
    const done = () => {
      clearTimeout(timer)
      nav.removeEventListener("transitionend", onEnd)
      scroll()
    }
    nav.addEventListener("transitionend", onEnd)
    return () => {
      clearTimeout(timer)
      nav.removeEventListener("transitionend", onEnd)
    }
  }, [full, mark])
  // The parts of the list, each as trees of parents and children (thread
  // tools spec 5.7). The filter is a flat list: each thread that needs the
  // owner is its own row, and no fold can hide one.
  const blocks = React.useMemo(() => {
    const blocks: Block[] = []
    if (view === "repository") {
      for (const group of groups) {
        blocks.push({
          kind: "group",
          group,
          nodes: needsOnly ? flat(group.threads) : threadTree(group.threads),
          folded: folds.has(group.key),
        })
      }
    } else {
      const nodes = needsOnly
        ? flat(
            sections.active
              .flatMap(threadsOfTree)
              .filter((thread) => needsYou.has(thread.summary.id)),
          )
        : sections.active
      blocks.push({ kind: "rows", nodes, folded: false })
    }
    if (needsOnly) return blocks
    for (const section of namedSections) {
      // A group holds the threads that work.
      if (view === "repository" && section.section === "working") continue
      const nodes = sections[section.section]
      if (nodes.length === 0) continue
      blocks.push({
        kind: "section",
        section,
        nodes,
        folded: sectionFolds.folds.has(section.id),
      })
    }
    return blocks
  }, [view, needsOnly, groups, sections, needsYou, folds, sectionFolds.folds])
  // The list as flat items, for the virtual list: only the items in view
  // are in the page.
  const { items, indexOfKey, itemOfRow, rowIds } = React.useMemo(() => {
    const items: ListItem[] = []
    for (const block of blocks) {
      const { folded } = block
      const nodes = folded
        ? []
        : block.nodes.map((node): ListItem => ({
            kind: "node",
            key: `${node.thread.source}:${node.thread.summary.id}`,
            low: block.kind === "section",
            slim: block.kind === "section" && block.section.slim,
            node,
            rows: treeRowIds([node], childFolds.folds),
          }))
      if (block.kind === "group") {
        items.push({
          kind: "group",
          key: `group:${block.group.key}`,
          group: block.group,
          folded,
          last: items.length + nodes.length,
        })
      } else if (block.kind === "section") {
        items.push({
          kind: "section",
          key: block.section.id,
          section: block.section,
          folded,
          count: block.nodes.length,
          low: true,
        })
      }
      items.push(...nodes)
    }
    const indexOfKey = new Map<string, number>()
    const itemOfRow = new Map<string, number>()
    const rowIds: string[] = []
    for (const [index, item] of items.entries()) {
      indexOfKey.set(item.key, index)
      if (item.kind !== "node") continue
      for (const id of item.rows) {
        itemOfRow.set(id, index)
        rowIds.push(id)
      }
    }
    return { items, indexOfKey, itemOfRow, rowIds }
  }, [blocks, childFolds.folds])
  // The open parts of the list, for the rows that only a parent hides.
  const openNodes = React.useMemo(
    () => blocks.flatMap((block) => (block.folded ? [] : block.nodes)),
    [blocks],
  )
  // A fold that hides the marked row moves the mark to the folded parent, so
  // the keys never act on a row that is not in view.
  const markHidden = React.useMemo(() => {
    if (mark === null || rowIds.includes(mark)) return null
    return foldedAncestor(openNodes, childFolds.folds, mark)
  }, [mark, rowIds, openNodes, childFolds.folds])
  if (markHidden !== null) setMark(markHidden)
  // The folded parent that holds the open thread gets a quiet mark.
  const holdsSelected = React.useMemo(
    () =>
      selectedThread === undefined
        ? null
        : foldedAncestor(openNodes, childFolds.folds, selectedThread),
    [selectedThread, openNodes, childFolds.folds],
  )
  // A link of the sidebar shrinks the list, and its page opens under it.
  const onRowNavigate = React.useCallback(() => {
    shrink?.()
    onNavigate?.()
  }, [shrink, onNavigate])
  // A card first shrinks the list, then opens its thread (spec 5.8). With
  // reduced motion the shrink takes one frame, so the thread opens at once.
  const openRow = React.useCallback(
    (id: string) => {
      onNavigate?.()
      const go = () =>
        void navigate({ to: "/threads/$threadId", params: { threadId: id } })
      if (full && shrink !== undefined && !reducedMotion()) {
        shrink(go)
        return
      }
      shrink?.()
      go()
    },
    [full, navigate, onNavigate, shrink],
  )
  const close = React.useCallback(() => shrink?.(), [shrink])
  const rowActions = useRowActions()
  const snoozeRow = React.useCallback(
    (id: string) => {
      const thread = snapshot.all.find((row) => row.summary.id === id)
      if (thread !== undefined) void rowActions.snooze(thread)
    },
    [snapshot.all, rowActions],
  )
  useFullListKeys({
    snooze: snoozeRow,
    active: full,
    rows: rowIds,
    mark,
    setMark,
    open: openRow,
    shrink: close,
  })
  // The keys of the list go to the list: at the grow the focus moves to it
  // from the page, which turns inert. At the shrink `useFullList` gives it
  // back.
  React.useEffect(() => {
    if (full) navRef.current?.focus({ preventScroll: true })
  }, [full])

  // The list in the page: the items in view and a few more. The item that
  // holds the focus stays in the page, so the focus and an open row menu
  // do not drop when the list scrolls or changes. A ref, not state: a
  // render at the focus of a press would swap the plain ⋯ button of the row
  // menu before the release, and the click would go nowhere. The list reads
  // the ref at its next scroll or change, the first time that the item can
  // leave the view.
  const pinned = React.useRef<string | null>(null)
  // The group header that the owner drags stays in the page too, until its
  // drop ends: the drop animation flies to it.
  const dragged = React.useRef<string | null>(null)
  const rangeExtractor = React.useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      const indexes = defaultRangeExtractor(range)
      const extra = [pinned.current, dragged.current]
        .map((key) => (key === null ? -1 : (indexOfKey.get(key) ?? -1)))
        .filter((index) => index >= 0 && !indexes.includes(index))
      if (extra.length === 0) return indexes
      return [...new Set([...indexes, ...extra])].toSorted((a, b) => a - b)
    },
    [indexOfKey],
  )
  // The top of the list in the nav.
  const [listTop, setListTop] = React.useState(0)
  const listNode = React.useRef<HTMLDivElement | null>(null)
  const listRef = React.useCallback((node: HTMLDivElement | null) => {
    listNode.current = node
    if (node !== null) setListTop(node.offsetTop)
  }, [])
  const estimateSize = React.useCallback(
    (index: number) => estimateOf(items[index]),
    [items],
  )
  const getItemKey = React.useCallback(
    (index: number) => items[index]?.key ?? index,
    [items],
  )
  // oxlint-disable-next-line react/incompatible-library -- the app has no React Compiler, and the list draws again on each scroll by design
  const virtualizer = useVirtualizer({
    count: snapshot.loaded ? items.length : 0,
    getScrollElement: () => navRef.current,
    estimateSize,
    getItemKey,
    overscan: 6,
    scrollMargin: listTop,
    rangeExtractor,
  })
  const virtualItems = virtualizer.getVirtualItems()
  React.useLayoutEffect(() => {
    scrollToRow.current = (id) => {
      const find = () =>
        navRef.current?.querySelector(
          `[data-slot="thin-row"][data-thread="${CSS.escape(id)}"]`,
        )
      const row = find()
      if (row !== null && row !== undefined) {
        row.scrollIntoView({ block: "nearest" })
        return
      }
      const index = itemOfRow.get(id)
      if (index === undefined) return
      virtualizer.scrollToIndex(index, { align: "auto" })
      // A child row sits below the top of its item.
      requestAnimationFrame(() => find()?.scrollIntoView({ block: "nearest" }))
    }
  })
  // The order of the groups (app shape issue 06). A move keeps the place of
  // each item before it, so the items that change place slide from there
  // (FLIP). The header that the owner dropped is left out: the drop
  // animation of its lifted copy brings it in.
  const flipFrom = React.useRef<Map<string, number> | null>(null)
  const moveGroupTo = React.useCallback(
    (key: string, to: number, dropped: boolean) => {
      const cache = virtualizer.measurementsCache
      const skip = dropped ? `group:${key}` : null
      flipFrom.current = new Map(
        items.flatMap((item, index): [string, number][] => {
          const start = cache[index]?.start
          return item.key === skip || start === undefined
            ? []
            : [[item.key, start]]
        }),
      )
      groupOrder.move(allKeys, shownKeys, key, to)
      const total = shownKeys.length
      const place = Math.max(0, Math.min(to, total - 1)) + 1
      say(`Moved ${labelOf(key)} to place ${place} of ${total}.`)
    },
    [virtualizer, items, groupOrder, allKeys, shownKeys, labelOf, say],
  )
  React.useLayoutEffect(() => {
    const from = flipFrom.current
    if (from === null) return
    flipFrom.current = null
    const list = listNode.current
    if (list === null || reducedMotion()) return
    for (const virtual of virtualizer.getVirtualItems()) {
      const key = items[virtual.index]?.key
      const before = key === undefined ? undefined : from.get(key)
      if (key === undefined || before === undefined) continue
      const dy = before - virtual.start
      if (dy === 0) continue
      list
        .querySelector(`[data-item="${CSS.escape(key)}"]`)
        ?.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: "none" }],
          { duration: DROP_MS, easing: DROP_EASE },
        )
    }
  })

  // The drag of a group header. A press that moves 4px starts it with a
  // mouse, a hold of 250ms with a finger. Escape puts the header back.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 5 },
    }),
  )
  /** The group that the owner drags, and the gap that it would drop in. */
  const [drag, setDrag] = React.useState<{
    key: string
    slot: number | null
  } | null>(null)
  /**
   * The pointer of the drag, as a client y. It comes from the pointer
   * itself: the delta of dnd-kit adds the scroll of the list, which the
   * rect of the list already holds.
   */
  const dragY = React.useRef<number | null>(null)
  /** The gap under the pointer: 0 is over the first group. */
  const slotAt = React.useCallback(
    (clientY: number) => {
      const list = listNode.current
      if (list === null) return null
      const y = clientY - list.getBoundingClientRect().top + listTop
      const cache = virtualizer.measurementsCache
      let slot = 0
      for (const [index, item] of items.entries()) {
        if (item.kind !== "group") continue
        const top = cache[index]?.start ?? 0
        const bottom = cache[item.last]?.end ?? top
        if (y < (top + bottom) / 2) return slot
        slot += 1
      }
      return slot
    },
    [items, listTop, virtualizer],
  )
  /** The gap that `drag` holds, so an aim at the same gap does no work. */
  const aimed = React.useRef<number | null>(null)
  const aim = React.useCallback(
    (now = false) => {
      const slot = dragY.current === null ? null : slotAt(dragY.current)
      if (slot === aimed.current) return
      aimed.current = slot
      const set = () =>
        setDrag((before) =>
          before === null || before.slot === slot
            ? before
            : { ...before, slot },
        )
      // The rows move with a scroll in this frame, so the line moves in the
      // same frame: a render after the paint would leave it a group off.
      if (now) flushSync(set)
      else set()
    },
    [slotAt],
  )
  // The pointer moves, the list scrolls under a still pointer near its
  // edge, or the groups change (a new repository, a group that leaves the
  // Needs you set, a row that gets its real height): aim again, so the line
  // stays under the pointer. Each render of a drag aims: the sizes of the
  // rows reach the virtualizer after the groups change.
  const dragging = drag !== null
  React.useLayoutEffect(() => {
    if (dragging) aim()
  })
  React.useEffect(() => {
    const nav = navRef.current
    if (!dragging || nav === null) return
    const aimNow = () => aim(true)
    const onPointer = (event: PointerEvent) => {
      dragY.current = event.clientY
      aimNow()
    }
    const onTouch = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (touch === undefined) return
      dragY.current = touch.clientY
      aimNow()
    }
    nav.addEventListener("scroll", aimNow, { passive: true })
    window.addEventListener("pointermove", onPointer, { passive: true })
    window.addEventListener("touchmove", onTouch, { passive: true })
    return () => {
      nav.removeEventListener("scroll", aimNow)
      window.removeEventListener("pointermove", onPointer)
      window.removeEventListener("touchmove", onTouch)
    }
  }, [dragging, aim])
  // Escape during a drag only puts the header back. The sheet would close
  // and the shell would turn the filter off (its Esc, spec 5.16), so the
  // sidebar takes the key first. The drag stops on the `code` of a key, and
  // Base UI and the shell read its `key`: a key with the code alone reaches
  // the drag only.
  React.useEffect(() => {
    if (!dragging) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      document.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape" }))
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [dragging])
  const dragFrom = drag === null ? -1 : shownKeys.indexOf(drag.key)
  /** The gap of a drop, or null where the drop moves nothing. */
  const dropOf = (slot: number | null) =>
    slot === null || dragFrom < 0 || slot === dragFrom || slot === dragFrom + 1
      ? null
      : slot
  const dropSlot = dropOf(drag?.slot ?? null)
  /** The place among the groups that show where a drop puts the group. */
  const placeOf = (slot: number | null) => {
    const drop = dropOf(slot)
    if (drop === null) return dragFrom
    return drop > dragFrom ? drop - 1 : drop
  }
  const lineTop = (() => {
    if (dropSlot === null) return null
    const key = shownKeys[dropSlot]
    if (key === undefined) {
      // Under the last group: a section can follow it.
      const last = items.findLast((item) => item.kind === "group")
      const end =
        last?.kind === "group"
          ? virtualizer.measurementsCache[last.last]?.end
          : undefined
      return end === undefined ? null : end - listTop - 1.5
    }
    const index = indexOfKey.get(`group:${key}`)
    const measured =
      index === undefined ? undefined : virtualizer.measurementsCache[index]
    return measured === undefined
      ? null
      : // The first group has no room over it.
        Math.max(1, measured.start - listTop - 1.5)
  })()
  // The place under the pointer, for a screen reader.
  const dragPlace = drag === null || dragFrom < 0 ? null : placeOf(drag.slot)
  const dragKey = drag?.key ?? null
  const spokenPlace = React.useRef<number | null>(null)
  React.useEffect(() => {
    if (dragKey === null || dragPlace === null) {
      spokenPlace.current = null
      return
    }
    if (spokenPlace.current === null) {
      spokenPlace.current = dragPlace
      return
    }
    if (spokenPlace.current === dragPlace) return
    spokenPlace.current = dragPlace
    say(
      `${labelOf(dragKey)} is over place ${dragPlace + 1} of ${shownKeys.length}.`,
    )
  }, [dragKey, dragPlace, shownKeys.length, labelOf, say])
  /** The timer that lets the dropped header leave the page. */
  const unpin = React.useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  )
  React.useEffect(() => () => clearTimeout(unpin.current), [])
  const endDrag = () => {
    setDrag(null)
    dragY.current = null
    // The header stays in the page until its drop animation ends.
    clearTimeout(unpin.current)
    unpin.current = setTimeout(() => {
      dragged.current = null
    }, DROP_MS + 50)
  }
  const onDragStart = (event: DragStartEvent) => {
    const key = String(event.active.id)
    clearTimeout(unpin.current)
    dragged.current = `group:${key}`
    dragY.current = getEventCoordinates(event.activatorEvent)?.y ?? null
    const slot = dragY.current === null ? null : slotAt(dragY.current)
    aimed.current = slot
    setDrag({ key, slot })
    const from = shownKeys.indexOf(key)
    say(
      `Picked up ${labelOf(key)}, place ${from + 1} of ${shownKeys.length}. Move the pointer up or down, then let go. Escape cancels.`,
    )
  }
  const onDragEnd = () => {
    if (drag !== null) {
      // The gap under the pointer now, with the groups of now: the drop
      // lands where the line shows.
      const slot = dropOf(dragY.current === null ? null : slotAt(dragY.current))
      if (slot === null) {
        say(
          `${labelOf(drag.key)} is back at place ${dragFrom + 1} of ${shownKeys.length}.`,
        )
      } else {
        moveGroupTo(drag.key, placeOf(slot), true)
      }
    }
    endDrag()
  }
  const onDragCancel = () => {
    if (drag !== null) {
      say(
        `Move cancelled. ${labelOf(drag.key)} stays at place ${dragFrom + 1} of ${shownKeys.length}.`,
      )
    }
    endDrag()
  }
  const liftedGroup =
    drag === null ? undefined : groups.find((group) => group.key === drag.key)

  // The rows in view get their tail streams first (spec 5.10).
  const shown: string[] = []
  const range = virtualizer.range
  if (range !== null) {
    for (let index = range.startIndex; index <= range.endIndex; index++) {
      const item = items[index]
      if (item?.kind === "node") shown.push(...item.rows)
    }
  }
  useReportShown(shown)

  // "Open" on a repository row (spec 5.13): the list that shows scrolls to
  // the group and flashes it.
  const [flash, setFlash] = React.useState<{ key: string; n: number } | null>(
    null,
  )
  const flashHere = React.useCallback(
    (key: string) => {
      const nav = navRef.current
      if (nav === null || !nav.checkVisibility()) return false
      const index = indexOfKey.get(`group:${key}`)
      const header = index === undefined ? undefined : items[index]
      if (index === undefined || header?.kind !== "group") {
        // The sections have no group, and the filter can hide it: the list
        // then shows only this project.
        if (needsOnly || !allKeys.includes(key)) return false
        keepProject(key)
        return true
      }
      const top = virtualizer.measurementsCache[index]?.start ?? 0
      const bottom = virtualizer.measurementsCache[header.last]?.end ?? top
      const offset = virtualizer.scrollOffset ?? nav.scrollTop
      if (top < offset || bottom > offset + nav.clientHeight) {
        virtualizer.scrollToIndex(index, { align: "start" })
      }
      setFlash((before) => ({ key, n: (before?.n ?? 0) + 1 }))
      return true
    },
    [indexOfKey, items, virtualizer, needsOnly, allKeys, keepProject],
  )
  useGroupFlasher(flashHere)
  React.useEffect(() => {
    if (flash === null) return
    const timer = setTimeout(() => setFlash(null), GROUP_FLASH_MS)
    return () => clearTimeout(timer)
  }, [flash])
  // Another list starts at its top: the scroll of the last one is no place in
  // it.
  const listKey = `${needsOnly}:${view}:${projectKey}`
  const shownList = React.useRef(listKey)
  React.useLayoutEffect(() => {
    if (shownList.current === listKey) return
    shownList.current = listKey
    navRef.current?.scrollTo({ top: 0 })
  }, [listKey])
  const flashIndex =
    flash === null ? undefined : indexOfKey.get(`group:${flash.key}`)
  const flashItem = flashIndex === undefined ? undefined : items[flashIndex]
  const flashBox =
    flashIndex === undefined || flashItem?.kind !== "group"
      ? null
      : (() => {
          const first = virtualizer.measurementsCache[flashIndex]
          const last = virtualizer.measurementsCache[flashItem.last]
          if (first === undefined || last === undefined) return null
          // The gap over a group header is not part of the group.
          const top = first.start + 1
          return { top: top - listTop, height: last.end - top }
        })()

  const renderRow = (
    thread: ListThread,
    fold: RowFold,
    kids: number,
    quiet: boolean,
    slim: boolean,
  ) => (
    <ThinRow
      thread={thread}
      openCard={snapshot.openCards.get(thread.summary.id) ?? null}
      seenSeq={seenSeqOf(thread.summary, snapshot.marks)}
      selected={thread.summary.id === selectedThread}
      marked={full && thread.summary.id === mark}
      banded={banded}
      filtered={needsOnly}
      full={full}
      holds={thread.summary.id === holdsSelected}
      onOpen={openRow}
      kids={kids}
      fold={fold}
      onToggleFold={childFolds.toggle}
      rowActions={slots.rowActions}
      muted={slots.muted?.(thread) ?? false}
      quiet={quiet}
      slim={slim}
      wakesAt={
        isSnoozed(thread, marks, now)
          ? (marks.snoozes[thread.summary.id]?.until ?? null)
          : null
      }
      onNavigate={onRowNavigate}
      popover={popoverRef}
    />
  )

  return (
    <div
      data-slot="sidebar"
      data-grows={fullList === undefined ? undefined : ""}
      data-banded={banded || undefined}
      data-full={full || undefined}
      onTransitionEnd={(event) => {
        if (
          event.target === event.currentTarget &&
          event.propertyName === "width"
        ) {
          fullList?.settle()
        }
      }}
      className={cn(
        "@container/sidebar flex min-h-0 flex-col bg-sidebar text-sm leading-5",
        className,
      )}
    >
      <SidebarTop>{banded && <CountLine snapshot={snapshot} />}</SidebarTop>
      <SearchRow
        onSearch={onSearch}
        onNavigate={onNavigate}
        filter={
          <SidebarFilter
            groups={snapshot.groups}
            project={project}
            onProject={keepProject}
            view={view}
            onView={keepView}
          />
        }
      >
        {banded && <KeyHint />}
      </SearchRow>
      {slots.banner}
      <DndContext
        sensors={sensors}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
        accessibility={{ announcements: quietAnnouncements }}
      >
        <nav
          ref={navRef}
          tabIndex={-1}
          aria-label="Threads"
          className="relative mt-1.75 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2 outline-none"
        >
          {!needsOnly && (
            <WaitingThreads
              selected={selectedThread}
              onNavigate={onRowNavigate}
            />
          )}
          {!needsOnly && <LostCommands />}
          {!snapshot.loaded ? (
            <SkeletonRows />
          ) : items.length === 0 ? (
            slots.quiet !== true && (
              <p
                data-slot="sidebar-empty"
                className="px-2.5 py-1 text-xs text-muted-foreground"
              >
                {needsOnly ? "Nothing needs you." : "No threads yet."}
              </p>
            )
          ) : (
            // No margin over the list: with a start over the top of the nav,
            // the first measure of the first row moves the scroll.
            <div
              ref={listRef}
              data-slot="thread-list"
              className="relative min-h-(--list-height) flex-1"
              style={
                {
                  "--list-height": `${virtualizer.getTotalSize()}px`,
                } as React.CSSProperties
              }
            >
              {flashBox !== null && flash !== null && (
                <div
                  key={flash.n}
                  aria-hidden
                  data-slot="group-flash"
                  className="pointer-events-none absolute inset-x-0 top-(--flash-top) h-(--flash-height)"
                  style={
                    {
                      "--flash-top": `${flashBox.top}px`,
                      "--flash-height": `${flashBox.height}px`,
                    } as React.CSSProperties
                  }
                />
              )}
              {virtualItems.map((virtual) => {
                const item = items[virtual.index]
                if (item === undefined) return null
                const low = item.kind !== "group" && item.low
                return (
                  <div
                    key={virtual.key}
                    data-index={virtual.index}
                    data-item={item.key}
                    ref={virtualizer.measureElement}
                    onFocus={() => {
                      pinned.current = item.key
                    }}
                    onBlur={(event) => {
                      // A blur to nowhere (the window) keeps the item, so the
                      // focus is still there when the window comes back.
                      if (event.relatedTarget === null) return
                      if (pinned.current === item.key) pinned.current = null
                    }}
                    className={cn(
                      "absolute left-0 flex w-full translate-y-(--item-y) flex-col",
                      // A row of three lines has 5px around it, and a header or
                      // a row of one line has 1px.
                      item.kind === "node" && !item.slim
                        ? "gap-1.25 pt-0.75 pb-0.5"
                        : "gap-px pt-px",
                      // Counted from the end of the list, so the sections sit
                      // at the end of the free space.
                      low ? "top-full" : "top-0",
                    )}
                    style={
                      {
                        "--item-y": `${virtual.start - listTop - (low ? virtualizer.getTotalSize() : 0)}px`,
                      } as React.CSSProperties
                    }
                  >
                    {item.kind === "group" ? (
                      <GroupHeader
                        group={item.group}
                        folded={item.folded}
                        count={item.group.count}
                        index={shownKeys.indexOf(item.group.key)}
                        total={shownKeys.length}
                        onToggle={() => toggle(item.group.key)}
                        onMove={(by) => {
                          const from = shownKeys.indexOf(item.group.key)
                          moveGroupTo(item.group.key, from + by, false)
                        }}
                      />
                    ) : item.kind === "section" ? (
                      <SectionHeader
                        section={item.section}
                        folded={item.folded}
                        count={item.count}
                        onToggle={() => sectionFolds.toggle(item.section.id)}
                      />
                    ) : (
                      <TreeRows
                        node={item.node}
                        folds={needsOnly ? null : childFolds}
                        slim={item.slim}
                        renderRow={(thread, fold, kids) =>
                          renderRow(thread, fold, kids, item.low, item.slim)
                        }
                      />
                    )}
                  </div>
                )
              })}
              {lineTop !== null && (
                <div
                  aria-hidden
                  data-slot="group-drop-line"
                  className="pointer-events-none absolute inset-x-2 top-(--line-top) h-0.5 rounded-full bg-foreground/70"
                  style={
                    { "--line-top": `${lineTop}px` } as React.CSSProperties
                  }
                />
              )}
            </div>
          )}
        </nav>
        <DragOverlay
          modifiers={[restrictToVerticalAxis]}
          dropAnimation={reducedMotion() ? null : dropAnimation}
        >
          {liftedGroup !== undefined && (
            <LiftedHeader
              group={liftedGroup}
              folded={folds.has(liftedGroup.key)}
              count={liftedGroup.count}
            />
          )}
        </DragOverlay>
      </DndContext>
      <ThreadPopover
        ref={popoverRef}
        listRef={navRef}
        enabled={fullList !== undefined && !banded}
      />
      <MoveStatus sayToRef={sayToRef} />
      <div
        data-slot="sidebar-foot"
        className="flex shrink-0 flex-col gap-0.5 px-1.5 pt-1 pb-2"
      >
        {slots.foot}
        <div className="flex flex-wrap items-center">
          <FootButton
            label="Needs you"
            keyId="needs-you"
            render={
              <button
                type="button"
                data-slot="needs-you-row"
                aria-label={
                  needsCount > 0 ? `Needs you, ${needsCount}` : "Needs you"
                }
                aria-pressed={needsOnly}
                className={footIcon}
                onClick={() => onNeedsOnly(!needsOnly)}
              />
            }
          >
            <InboxIcon aria-hidden />
            {needsCount > 0 && (
              <span
                aria-hidden
                data-slot="needs-you-count"
                className="absolute top-0.5 left-4.25 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-attn px-0.75 meta-size leading-none font-semibold text-sidebar num ring-2 ring-sidebar"
              >
                {needsCount > 99 ? "99+" : needsCount}
              </span>
            )}
          </FootButton>
          <FootButton
            label={screens.automations.label}
            keyId="automations"
            render={
              <Link
                to={screens.automations.to}
                data-slot="automations-row"
                data-command={screens.automations.id}
                aria-label={screens.automations.label}
                className={footIcon}
                onClick={onRowNavigate}
              />
            }
          >
            <screens.automations.icon aria-hidden />
          </FootButton>
          <FootButton
            label="Board"
            render={
              <Link
                to="/board"
                data-slot="board-row"
                aria-label="Board"
                className={footIcon}
                onClick={() => onNavigate?.()}
              />
            }
          >
            <KanbanIcon aria-hidden />
            {snapshot.counts.working > 0 && (
              <span
                aria-hidden
                className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-live-dot ring-2 ring-sidebar"
              />
            )}
          </FootButton>
          {slots.openArchived !== undefined && (
            <FootButton
              label="Archived threads"
              render={
                <button
                  type="button"
                  data-slot="archived-row"
                  aria-label="Archived threads"
                  className={footIcon}
                  onClick={slots.openArchived}
                />
              }
            >
              <ArchiveIcon aria-hidden />
            </FootButton>
          )}
          <FootButton
            label="Settings"
            keyId="settings"
            render={
              <button
                type="button"
                data-slot="settings-row"
                aria-label="Settings"
                className={footIcon}
                onClick={() => {
                  onNavigate?.()
                  settings.open()
                }}
              />
            }
          >
            <Settings2Icon aria-hidden />
          </FootButton>
          <div className="ml-auto flex min-w-0 items-center">{slots.quota}</div>
        </div>
      </div>
    </div>
  )
}
