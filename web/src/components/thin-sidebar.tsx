// The thin sidebar (desktop shell spec 5.7): the top row, the search row, the
// threads in the groups that the owner picked (thread sections spec 4.11), and
// the foot with "Needs you", the other screens and the quota. It reads the shared thread list (`@/app/thread-list`).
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
  finishedButtonsOf,
  groupStartOf,
  isSnoozed,
  capOrder,
  moveGroup,
  orderGroups,
  type ListPart,
  type OpenCard,
  type ThreadMark,
  byTreeTime,
  needsRowsOf,
  partsByDay,
  partsByState,
  splitPins,
  threadMarkOf,
  urgentMark,
  placeKey,
  placeLabel,
  sectionsOf,
  seenSeqOf,
  shortNames,
  thinStatusOf,
  threadsOfTree,
  threadTree,
  treeRowOf,
  rowIdsOf,
  rowThatHides,
  type TreeRow,
  type ListThread,
  type ThinStatus,
  type ThreadGroup,
  type TreeNode,
} from "@jrnxf/tiller/chat/client"
import { Link, useNavigate } from "@tanstack/react-router"
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual"
import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  EllipsisIcon,
  FolderOpenIcon,
  GripVerticalIcon,
  InboxIcon,
  KanbanIcon,
  PlusIcon,
  Settings2Icon,
  SquarePenIcon,
} from "lucide-react"
import * as React from "react"
import { flushSync } from "react-dom"

import { HOME, useOtherMachines } from "@/api/other-machines"
import { useHasUnsentThreads } from "@/api/unsent-threads"
import { useReportShown, useThreadListSnapshot } from "@/app/thread-list"
import {
  bandsOpenMs,
  CountLine,
  KeyHint,
  useFullListKeys,
  type FullList,
} from "@/components/full-list"
import { LostCommands } from "@/components/lost-commands"
import { newThreadIn, newThreadTo, screens } from "@/components/nav"
import { PlaceMark } from "@/components/repo-mark"
import {
  ProjectName,
  rowHeightOf,
  rowShapeOf,
  StateMark,
  type RowShape,
} from "@/components/row-fields"
import { TOUCH_ROWS, useRowActions } from "@/components/row-menu"
import { useSettings } from "@/components/settings/use-settings"
import { SidebarFilter } from "@/components/sidebar-filter"
import {
  NeedCard,
  ThinRow,
  treeLineOf,
  TreeRows,
} from "@/components/sidebar-row"
import {
  ThreadPopover,
  type ThreadPopoverHandle,
} from "@/components/thread-popover"
import { WaitingThreads } from "@/components/thread/waiting-threads"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { UnsentRows } from "@/components/unsent-rows"
import { SearchRow, SidebarTop } from "@/components/window-bar"
import { GROUP_FLASH_MS, useGroupFlasher } from "@/components/workspace/parts"
import { quietAnnouncements, useDragEscape } from "@/hooks/use-drag"
import { isPhoneNow, reducedMotion } from "@/hooks/use-media-query"
import { useClockValue } from "@/lib/clock"
import { showProjectFolder } from "@/lib/editor"
import { keyAria, keyLabel, keyRow, type KeyId } from "@/lib/keys"
import { shell } from "@/lib/shell"
import {
  filterLayout,
  indents,
  layoutOf,
  readKeys,
  ROW_START,
  usePins,
  useSidebarRows,
  writeKeys,
} from "@/lib/sidebar-rows"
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
 * The key of the open parents of this device (thread tools spec 5.7). A
 * parent is closed by default, so the list holds the open ones.
 */
const OPEN_CHILDREN_KEY = "tiller:sidebar-open-children"

/** The key of the project that the list of this device shows. */
const PROJECT_KEY = "tiller:sidebar-project"

/**
 * The key of the fold of the Working part on this device: "closed", or
 * nothing while it is open.
 */
const WORKING_KEY = "tiller:sidebar-working"

/** The most open parents the device keeps: the oldest one goes first. */
const OPEN_CHILDREN_MAX = 200

/** The most cards before "N more". */
const CARDS_MAX = 3

/** The most settled rows before "Show more". */
const SETTLED_MAX = 10
/** What "Show more" adds. */
const SETTLED_STEP = 25

/**
 * The parts that open at the end of the list, from the strip over the foot,
 * each with its stable id.
 */
const lowParts = [
  { id: "section-snoozed", section: "snoozed", label: "Snoozed" },
  { id: "section-settled", section: "settled", label: "Settled" },
] as const

type LowPart = (typeof lowParts)[number]["id"]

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
        writeKeys(ORDER_KEY, next)
        return next
      })
    },
    [],
  )
  return { order, move }
}

/**
 * The keys kept on this device under `storageKey`, each on or off: the folded
 * groups (spec 5.7, issue 05 item 6) or the open parents (thread tools issue
 * 09).
 */
function useFolds(storageKey: string, max = Number.POSITIVE_INFINITY) {
  const [folds, setFolds] = React.useState<ReadonlySet<string>>(
    () => new Set(readKeys(storageKey)),
  )
  const toggle = React.useCallback(
    (key: string) => {
      setFolds((before) => {
        const next = new Set(before)
        if (!next.delete(key)) next.add(key)
        writeKeys(storageKey, [...next].slice(-max))
        return next
      })
    },
    [storageKey, max],
  )
  return { folds, toggle }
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

/** The commands of the menu of a group header, with their stable ids. */
const groupMoves = [
  { id: "group-move-up", label: "Move up", by: -1, Icon: ArrowUpIcon },
  { id: "group-move-down", label: "Move down", by: 1, Icon: ArrowDownIcon },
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

/**
 * The face of a group header: the mark, the name and the fold. A closed group
 * has its count and its most urgent mark too.
 */
function GroupFace({
  group,
  name,
  folded,
  mark,
}: {
  group: ThreadGroup
  /** The short name of the project. */
  name: string
  folded: boolean
  mark: ThreadMark | null
}) {
  return (
    <>
      <PlaceMark
        place={group.place}
        machine={group.threads[0]?.source}
        className="opacity-65 group-hover/header:opacity-100"
      />
      <ProjectName name={name} />
      <span
        data-slot="group-meta"
        className="ml-auto flex items-center gap-1 not-pointer-coarse:group-hover/header:invisible not-pointer-coarse:group-has-focus-visible/header:invisible not-pointer-coarse:group-has-[[data-slot=group-menu-trigger][data-popup-open]]/header:invisible"
      >
        {folded && mark !== null && <StateMark mark={mark} />}
        {folded && (
          <span className="text-xs font-normal text-muted-foreground num">
            {group.count}
          </span>
        )}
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
  "flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-ui font-medium text-sidebar-title-new outline-none"

const partHeadingClass =
  "flex h-7 w-full items-center gap-1.5 px-2.5 text-xs font-medium text-muted-foreground"

/**
 * The heading of a part of the list: its name and its count. With `onToggle`,
 * it is the button that folds the part.
 */
function PartHeading({
  id,
  label,
  count,
  folded,
  onToggle,
}: {
  id: string
  label: string
  count: number
  folded: boolean
  onToggle: (() => void) | null
}) {
  const face = (
    <>
      <span className="truncate">{label}</span>
      <span className="font-normal num">{count}</span>
    </>
  )
  if (onToggle === null) {
    return (
      <h3 data-slot="part-heading" data-part={id} className={partHeadingClass}>
        {face}
      </h3>
    )
  }
  return (
    <h3 data-slot="part-heading" data-part={id}>
      <button
        type="button"
        data-command={`section-${id}`}
        aria-expanded={!folded}
        onClick={onToggle}
        className={cn(
          partHeadingClass,
          "rounded-md text-left outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
        )}
      >
        {face}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "ml-auto size-3 shrink-0 text-sidebar-icon transition-transform duration-120 ease-out motion-reduce:transition-none",
            folded && "-rotate-90",
          )}
        />
      </button>
    </h3>
  )
}

/** The header under the pointer while the owner drags it (app shape 06). */
function LiftedHeader({
  group,
  name,
  folded,
  mark,
}: {
  group: ThreadGroup
  name: string
  folded: boolean
  mark: ThreadMark | null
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
      <GroupFace group={group} name={name} folded={folded} mark={mark} />
    </div>
  )
}

const headerButton =
  "inline-flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-4"

/**
 * A touch area of 44px for the menu trigger. It goes to the edge of the list
 * and over the free room above the header, so it takes 2px of the row under it
 * at most.
 */
const menuTouchArea =
  "relative pointer-coarse:after:absolute pointer-coarse:after:-top-3.25 pointer-coarse:after:-right-3 pointer-coarse:after:-bottom-1.75 pointer-coarse:after:-left-2"

/**
 * The thread that names the folder of the project for the door to Finder,
 * which opens a folder of this Mac only. A thread in the checkout comes
 * first. For a thread in a worktree, the door opens the main checkout.
 */
function folderThreadOf({ threads }: ThreadGroup): string | null {
  if (shell === undefined) return null
  const here = threads.filter(
    ({ source, summary: { place } }) =>
      source === HOME && place.folder !== undefined,
  )
  const thread =
    here.find(({ summary }) => summary.place.worktree === undefined) ?? here[0]
  return thread?.summary.id ?? null
}

function GroupHeader({
  group,
  name,
  folded,
  mark,
  index,
  total,
  onToggle,
  onMove,
  onNewThread,
  folderThread,
}: {
  group: ThreadGroup
  name: string
  folded: boolean
  /** The most urgent mark of its threads. */
  mark: ThreadMark | null
  /** The place of the group among the groups that show. */
  index: number
  total: number
  onToggle: () => void
  /** Moves the group by one place: -1 up, 1 down. */
  onMove: (by: -1 | 1) => void
  /** Null: no machine that can start a thread has a known folder of it. */
  onNewThread: (() => void) | null
  /** The thread whose folder is the folder of the project, on this Mac. */
  folderThread: string | null
}) {
  const label = placeLabel(group.place)
  const newThread =
    group.key === "" ? "New thread with no project" : `New thread in ${name}`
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
        title={label}
        onClick={onToggle}
        {...listeners}
        className={cn(
          headerClass,
          // A touch screen has no hover, so the menu trigger shows at all
          // times, in its own room at the right of the count and the fold.
          "hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:pr-8",
        )}
      >
        <GroupFace group={group} name={name} folded={folded} mark={mark} />
      </button>
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setPoint(null)
        }}
      >
        {/* The buttons cover the end of a long name, so nothing moves. */}
        <div className="pointer-events-none absolute top-1 right-1 flex rounded-md bg-sidebar opacity-0 group-hover/header:pointer-events-auto group-hover/header:opacity-100 group-has-focus-visible/header:pointer-events-auto group-has-focus-visible/header:opacity-100 has-data-popup-open:pointer-events-auto has-data-popup-open:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
          <DropdownMenuTrigger
            data-slot="group-menu-trigger"
            render={
              <button
                type="button"
                aria-label={`Actions for ${label}`}
                className={cn(
                  headerButton,
                  "data-popup-open:bg-sidebar-accent data-popup-open:text-foreground",
                  menuTouchArea,
                )}
              />
            }
          >
            <EllipsisIcon aria-hidden />
          </DropdownMenuTrigger>
          {onNewThread !== null && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-slot="group-new-thread"
                    data-command="group-new-thread"
                    aria-label={newThread}
                    // With no hover, the item of the menu does it.
                    className={cn(headerButton, "pointer-coarse:hidden")}
                    onClick={onNewThread}
                  />
                }
              >
                <PlusIcon aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{newThread}</TooltipContent>
            </Tooltip>
          )}
        </div>
        <DropdownMenuContent
          data-slot="group-menu"
          align="end"
          {...(point === null ? {} : { anchor: point, align: "start" })}
          className={cn("w-auto max-w-72 min-w-52", TOUCH_ROWS)}
        >
          {onNewThread !== null && (
            <DropdownMenuItem
              data-command="group-new-thread"
              onClick={onNewThread}
            >
              <SquarePenIcon aria-hidden />
              <span className="truncate">{newThread}</span>
            </DropdownMenuItem>
          )}
          {folderThread !== null && (
            <DropdownMenuItem
              data-command="group-open-folder"
              onClick={() => void showProjectFolder(folderThread)}
            >
              <FolderOpenIcon aria-hidden />
              Open folder
            </DropdownMenuItem>
          )}
          {(onNewThread !== null || folderThread !== null) && (
            <DropdownMenuSeparator />
          )}
          {groupMoves.map((move) => (
            <DropdownMenuItem
              key={move.id}
              data-command={move.id}
              disabled={index + move.by < 0 || index + move.by >= total}
              onClick={() => onMove(move.by)}
            >
              <move.Icon aria-hidden />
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
      className="flex flex-col gap-px pt-px"
    >
      {["w-40", "w-32", "w-36", "w-28", "w-40", "w-32"].map((width, n) => (
        <div key={n} className="flex h-8 items-center gap-2 px-2.5">
          <Skeleton shape="mark" className="size-4" />
          <div className={width}>
            <Skeleton className="h-3.5 w-full" />
          </div>
          <Skeleton className="ml-auto h-3 w-5" />
        </div>
      ))}
    </div>
  )
}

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
 * An item of the virtual list: a header, a card, or a top-level row with its
 * open children under it. A `low` item is of a part that the strip opens. An
 * `end` item is of such a part or of Working: with free space in the list, it
 * sits at the end.
 */
type ListItem = { key: string; low: boolean; end: boolean } & (
  | {
      kind: "group"
      group: ThreadGroup
      folded: boolean
      /** The index of the last item of the group. */
      last: number
    }
  | { kind: "heading"; id: string; label: string; count: number }
  | { kind: "card"; thread: ListThread }
  /** The button that shows each card or each settled row. */
  | { kind: "more"; id: "more-cards" | "more-settled"; hidden: number }
  | {
      kind: "node"
      node: TreeNode
      /** The node with only its rows in view. */
      tree: TreeRow
      /** A header over the row names its project. */
      inProject: boolean
      /** The ids of the rows of the item in view: the row and its open children. */
      rows: readonly string[]
    }
)

type NodeItem = Extract<ListItem, { kind: "node" }>

/**
 * The height of an item before the list measures it. Each item has the gap
 * over it, the first one too, so an item that moves to the top keeps the
 * height that the list measured.
 */
function estimateOf(
  item: ListItem | undefined,
  shapeOf: (item: NodeItem) => RowShape,
): number {
  switch (item?.kind) {
    case undefined:
      return 33
    case "group":
      return 40
    case "heading":
      return 36
    case "card":
      return item.thread.summary.state === "waiting" ? 98 : 57
    case "more":
      return 27
    case "node":
      // An item draws its row and each child row under an open fold: an
      // estimate of one row puts the end of the list short until the user
      // scrolls by it.
      return (
        rowHeightOf(shapeOf(item)) +
        1 +
        (item.rows.length - 1 + finishedButtonsOf(item.tree)) * 29
      )
  }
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

/** A button that is only a text: "3 more", "1 snoozed". */
const textButton =
  "flex h-6.5 items-center self-start rounded-md px-2.5 text-xs text-muted-foreground outline-none num hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:text-foreground"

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
  const hasDrafts = useHasUnsentThreads()
  const { folds, toggle } = useFolds(FOLDS_KEY)
  const openChildren = useFolds(OPEN_CHILDREN_KEY, OPEN_CHILDREN_MAX)
  /** The parents whose finished children show. A reload closes them. */
  const [openFinished, setOpenFinished] = React.useState<ReadonlySet<string>>(
    new Set(),
  )
  const toggleFinished = React.useCallback(
    (id: string) =>
      setOpenFinished((before) => {
        const next = new Set(before)
        if (!next.delete(id)) next.add(id)
        return next
      }),
    [],
  )
  const groupOrder = useGroupOrder()
  const [rows, setRows] = useSidebarRows()
  const pins = usePins()
  const [openLow, setOpenLow] = React.useState<ReadonlySet<LowPart>>(new Set())
  const [workingFold, keepWorkingFold] = useKept(WORKING_KEY)
  const workingFolded = workingFold === "closed"
  const [allCards, setAllCards] = React.useState(false)
  const [settledMax, setSettledMax] = React.useState(SETTLED_MAX)
  // A project with no thread left filters nothing: its button could not say
  // why the list is empty.
  const [keptProject, keepProject] = useKept(PROJECT_KEY)
  const project =
    snapshot.groups.find((group) => group.key === keptProject) ?? null
  const projectKey = project?.key ?? null
  const { needsYou, marks, now } = snapshot
  const banded = fullList?.mounted ?? false
  const full = fullList?.full ?? false
  const byProject = rows.groupBy === "project" && !needsOnly
  const layout = React.useMemo(
    () => (needsOnly ? filterLayout : layoutOf(rows)),
    [needsOnly, rows],
  )
  const shapeOf = React.useCallback(
    ({ node, inProject }: NodeItem) =>
      rowShapeOf(node.thread, layout, {
        inProject,
        child: false,
        // The time to the wake changes no height.
        snoozed: false,
      }),
    [layout],
  )
  const groupStart =
    indents.find(({ value }) => value === rows.indent)?.px ?? ROW_START
  const startOf = (item: NodeItem) => (item.inProject ? groupStart : ROW_START)
  const names = React.useMemo(
    () => shortNames(snapshot.groups),
    [snapshot.groups],
  )
  const nameOf = (place: ThreadGroup["place"]) =>
    names.get(placeKey(place)) ?? placeLabel(place)
  // The start of the day of the owner, for the groups by day.
  const today = useClockValue((time) => new Date(time).setHours(0, 0, 0, 0))
  // The filter shows the threads of the one count (spec 5.10), so the
  // project never hides one of them.
  const threads = React.useMemo(
    () =>
      needsOnly || projectKey === null
        ? snapshot.threads
        : snapshot.threads.filter(
            (thread) => placeKey(thread.summary.place) === projectKey,
          ),
    [needsOnly, projectKey, snapshot.threads],
  )
  // A card takes the place of the row of its thread.
  const cards = React.useMemo(
    () =>
      needsOnly || rows.needsYou !== "cards"
        ? []
        : needsRowsOf(threads, needsYou, now),
    [needsOnly, rows.needsYou, threads, needsYou],
  )
  const sections = React.useMemo(() => {
    const carded = new Set(cards.map((thread) => thread.summary.id))
    return sectionsOf(
      threads.filter((thread) => !carded.has(thread.summary.id)),
      { needsYou, now },
    )
  }, [threads, cards, needsYou, now])
  const { pinned, rest } = React.useMemo(
    () =>
      splitPins(
        byTreeTime([...sections.active, ...sections.working], needsYou, now),
        pins,
      ),
    [sections, needsYou, pins],
  )
  // The groups by project, in the order of this device (app shape issue 06).
  const groups = React.useMemo(() => {
    if (!byProject) return []
    const under = new Set(
      rest.flatMap(threadsOfTree).map((thread) => thread.summary.id),
    )
    return orderGroups(
      snapshot.groups
        .map((group) =>
          groupWith(group, (thread) => under.has(thread.summary.id)),
        )
        .filter((group) => group.count > 0),
      groupOrder.order,
    )
  }, [byProject, rest, snapshot.groups, groupOrder.order])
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
      return names.get(key) ?? key
    },
    [names],
  )
  // What a screen reader says about a move of a group (app shape issue 06).
  // The words live in a small part of their own, so a word draws only it.
  const sayToRef = React.useRef<(text: string) => void>(() => {})
  const say = React.useCallback((text: string) => sayToRef.current(text), [])
  // The one count of spec 5.10.
  const needsCount = snapshot.counts.needYou
  const navigate = useNavigate()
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
  const childView = React.useMemo(
    () => ({
      children: rows.children,
      open: openChildren.folds,
      openFinished,
      needsYou,
      selected: selectedThread,
    }),
    [rows.children, openChildren.folds, openFinished, needsYou, selectedThread],
  )
  // The parts of the list under the cards and the pins, each as trees of
  // parents and children (thread tools spec 5.7).
  const parts = React.useMemo((): ListPart[] => {
    switch (rows.groupBy) {
      case "project":
        return []
      case "none":
        return [
          {
            id: "recent",
            label: pinned.length > 0 ? "Recent" : null,
            nodes: rest,
          },
        ].filter((part) => part.nodes.length > 0)
      case "state": {
        const ids = new Set(pinned)
        return partsByState({
          active: byTreeTime(sections.active, needsYou, now).filter(
            (node) => !ids.has(node),
          ),
          working: byTreeTime(sections.working, needsYou, now).filter(
            (node) => !ids.has(node),
          ),
          pinned: pinned.length > 0,
        })
      }
      case "day":
        return partsByDay(rest, { needsYou, now, today })
    }
  }, [rows.groupBy, pinned, rest, sections, needsYou, today])
  // The list as flat items, for the virtual list: only the items in view
  // are in the page.
  const { items, indexOfKey, itemOfRow, rowIds } = React.useMemo(() => {
    const items: ListItem[] = []
    const addNodes = (
      nodes: readonly TreeNode[],
      {
        inProject = false,
        low = false,
        end = low,
      }: { inProject?: boolean; low?: boolean; end?: boolean } = {},
    ) => {
      for (const node of nodes) {
        const tree = treeRowOf(node, childView)
        items.push({
          kind: "node",
          key: `${node.thread.source}:${node.thread.summary.id}`,
          low,
          end,
          node,
          tree,
          inProject,
          rows: rowIdsOf(tree),
        })
      }
    }
    const addHeading = (
      id: string,
      label: string,
      count: number,
      { low = false, end = low }: { low?: boolean; end?: boolean } = {},
    ) => {
      const key = `part:${id}`
      items.push({ kind: "heading", key, id, label, count, low, end })
    }
    // The filter is a flat list: each thread that needs the owner is its own
    // row, and no fold can hide one.
    if (needsOnly) addNodes(flat(needsRowsOf(threads, needsYou, now)))
    else {
      if (cards.length > 0) addHeading("needs-cards", "Needs you", cards.length)
      // A row of the wide list has the buttons of a card in its band.
      if (banded) addNodes(flat(cards))
      else {
        const hidden = cards.length - CARDS_MAX
        for (const thread of allCards ? cards : cards.slice(0, CARDS_MAX)) {
          items.push({
            kind: "card",
            key: `${thread.source}:${thread.summary.id}`,
            low: false,
            end: false,
            thread,
          })
        }
        if (hidden > 0) {
          items.push({
            kind: "more",
            key: "more-cards",
            id: "more-cards",
            low: false,
            end: false,
            hidden,
          })
        }
      }
      if (pinned.length > 0) addHeading("pinned", "Pinned", pinned.length)
      addNodes(pinned)
      for (const group of groups) {
        const closed = folds.has(group.key)
        const nodes = closed
          ? []
          : byTreeTime(threadTree(group.threads), needsYou, now)
        items.push({
          kind: "group",
          key: `group:${group.key}`,
          low: false,
          end: false,
          group,
          folded: closed,
          last: items.length + nodes.length,
        })
        addNodes(nodes, { inProject: true })
      }
      for (const { id, label, nodes } of parts) {
        // As in T3 Code, Working sits at the end of the free space, and its
        // fold still shows the open thread.
        const end = id === "working"
        if (label !== null) addHeading(id, label, nodes.length, { end })
        addNodes(
          end && workingFolded
            ? nodes.filter((node) =>
                threadsOfTree(node).some(
                  ({ summary }) => summary.id === selectedThread,
                ),
              )
            : nodes,
          { end },
        )
      }
      for (const { id, section, label } of lowParts) {
        const nodes = sections[section]
        if (!openLow.has(id) || nodes.length === 0) continue
        addHeading(id, label, nodes.length, { low: true })
        const hidden = section === "settled" ? nodes.length - settledMax : 0
        addNodes(hidden > 0 ? nodes.slice(0, settledMax) : nodes, {
          low: true,
        })
        if (hidden > 0) {
          items.push({
            kind: "more",
            key: "more-settled",
            id: "more-settled",
            low: true,
            end: true,
            hidden,
          })
        }
      }
    }
    const indexOfKey = new Map<string, number>()
    const itemOfRow = new Map<string, number>()
    const rowIds: string[] = []
    for (const [index, item] of items.entries()) {
      indexOfKey.set(item.key, index)
      const shown =
        item.kind === "node"
          ? item.rows
          : item.kind === "card"
            ? [item.thread.summary.id]
            : []
      for (const id of shown) {
        itemOfRow.set(id, index)
        rowIds.push(id)
      }
    }
    return { items, indexOfKey, itemOfRow, rowIds }
  }, [
    needsOnly,
    banded,
    threads,
    needsYou,
    cards,
    allCards,
    settledMax,
    pinned,
    groups,
    parts,
    sections,
    folds,
    childView,
    openLow,
    workingFolded,
    selectedThread,
  ])
  // The open parts of the list, for the rows that only a parent hides.
  const openTrees = React.useMemo(
    () => items.flatMap((item) => (item.kind === "node" ? [item.tree] : [])),
    [items],
  )
  // The keys never act on a row that is not in view. A fold that hides the
  // marked row moves the mark to the folded parent. A row that left the list,
  // as at a settle, gives the mark to the row that took its place.
  const [markRows, setMarkRows] = React.useState(rowIds)
  const markMoves = React.useMemo(() => {
    if (mark === null || rowIds.includes(mark)) return null
    const parent = rowThatHides(openTrees, mark)
    if (parent !== null) return parent
    const at = markRows.indexOf(mark)
    return at === -1 ? null : (rowIds[at] ?? rowIds.at(-1) ?? null)
  }, [mark, markRows, rowIds, openTrees])
  if (markRows !== rowIds) setMarkRows(rowIds)
  if (markMoves !== null) setMark(markMoves)
  // The folded parent that holds the open thread gets a quiet mark.
  const holdsSelected = React.useMemo(
    () =>
      selectedThread === undefined
        ? null
        : rowThatHides(openTrees, selectedThread),
    [selectedThread, openTrees],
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
  const otherMachines = useOtherMachines()
  const replacedMachines = new Set(
    otherMachines.flatMap(({ key, replaced }) => (replaced ? [key] : [])),
  )
  /** The group with its snoozed and settled threads too. */
  const wholeOf = (group: ThreadGroup) =>
    snapshot.groups.find(({ key }) => key === group.key) ?? group
  const newThreadOf = (group: ThreadGroup) => {
    const startIn = groupStartOf(wholeOf(group), replacedMachines)
    if (startIn === null) return null
    return () => {
      onRowNavigate()
      void navigate({
        to: newThreadTo(isPhoneNow()),
        state: newThreadIn(startIn),
      })
    }
  }
  const close = React.useCallback(() => shrink?.(), [shrink])
  const rowActions = useRowActions()
  /** The keys that act on the row with the mark. */
  const markKeys = React.useMemo(() => {
    const on = (act: (thread: ListThread) => Promise<void>) => (id: string) => {
      const thread = snapshot.all.find((row) => row.summary.id === id)
      if (thread !== undefined) void act(thread)
    }
    return {
      snooze: on(rowActions.toggleSnoozed),
      settle: on(rowActions.toggleSettled),
    }
  }, [snapshot.all, rowActions])
  useFullListKeys({
    ...markKeys,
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
  const focused = React.useRef<string | null>(null)
  // The group header that the owner drags stays in the page too, until its
  // drop ends: the drop animation flies to it.
  const dragged = React.useRef<string | null>(null)
  const rangeExtractor = React.useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      const indexes = defaultRangeExtractor(range)
      const extra = [focused.current, dragged.current]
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
  // The groups over the list come, go and change their height.
  const aboveRef = React.useCallback((node: HTMLDivElement | null) => {
    if (node === null) return
    const observer = new ResizeObserver(() => {
      if (listNode.current !== null) setListTop(listNode.current.offsetTop)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  // "Needs you" takes the groups away, and the observer with them.
  React.useLayoutEffect(() => {
    if (listNode.current !== null) setListTop(listNode.current.offsetTop)
  }, [needsOnly])
  const estimateSize = React.useCallback(
    (index: number) => estimateOf(items[index], shapeOf),
    [items, shapeOf],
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
          `[data-slot="thread-list"] [data-thread="${CSS.escape(id)}"]`,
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
  // and the shell would turn the filter off (its Esc, spec 5.16).
  useDragEscape(dragging)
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
      // Under the last group: an open part of the strip can follow it.
      const last = items.findLast((item) => item.kind === "group")
      const end =
        last?.kind === "group"
          ? virtualizer.measurementsCache[last.last]?.end
          : undefined
      return end === undefined ? null : end - listTop + 3
    }
    const index = indexOfKey.get(`group:${key}`)
    const measured =
      index === undefined ? undefined : virtualizer.measurementsCache[index]
    return measured === undefined
      ? null
      : // The middle of the gap over the group.
        measured.start - listTop + 3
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
      if (item?.kind === "card") shown.push(item.thread.summary.id)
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
        // Another grouping has no group, and a filter can hide it: the list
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
  const listKey = `${needsOnly}:${rows.groupBy}:${projectKey}`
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
          const top = first.start + 8
          return { top: top - listTop, height: last.end - top }
        })()

  // Another list starts at its top, and a part that the strip opens comes
  // into view.
  const toggleLow = (id: LowPart) => {
    const opens = !openLow.has(id)
    flushSync(() =>
      setOpenLow((before) => {
        const next = new Set(before)
        if (!next.delete(id)) next.add(id)
        return next
      }),
    )
    if (!opens) return
    const index = lowIndex.current.get(`part:${id}`)
    if (index !== undefined)
      virtualizer.scrollToIndex(index, { align: "start" })
  }
  const lowIndex = React.useRef(indexOfKey)
  React.useLayoutEffect(() => {
    lowIndex.current = indexOfKey
  }, [indexOfKey])

  /** The most urgent mark of threads that a closed parent or group hides. */
  const markOf = (hidden: readonly ListThread[]) =>
    urgentMark(
      hidden.map(({ summary }) =>
        threadMarkOf(summary, {
          needs: needsYou.has(summary.id),
          seenSeq: seenSeqOf(summary, marks),
          now,
        }),
      ),
    )
  const renderRow = (
    row: TreeRow,
    depth: number,
    start: number,
    item: NodeItem,
  ) => {
    const { thread } = row
    const { id } = thread.summary
    return (
      <ThinRow
        thread={thread}
        openCard={snapshot.openCards.get(id) ?? null}
        seenSeq={seenSeqOf(thread.summary, marks)}
        selected={id === selectedThread}
        marked={full && id === mark}
        banded={banded}
        filtered={needsOnly}
        full={full}
        holds={id === holdsSelected}
        onOpen={openRow}
        kids={row.count}
        kidsMark={
          rows.children === "never" && row.count > 0 ? markOf(row.hidden) : null
        }
        fold={row.fold}
        joined={row.rows.length > 0}
        onToggleFold={openChildren.toggle}
        rowActions={slots.rowActions}
        muted={slots.muted?.(thread) ?? false}
        needs={needsYou.has(id)}
        quiet={item.low}
        inProject={item.inProject || depth > 0}
        project={nameOf(thread.summary.place)}
        start={start}
        child={depth > 0}
        layout={layout}
        pinned={depth > 0 || item.low || needsOnly ? null : pins.includes(id)}
        wakesAt={
          isSnoozed(thread, now) ? (thread.summary.snooze?.until ?? null) : null
        }
        onNavigate={onRowNavigate}
        popover={popoverRef}
      />
    )
  }
  const strip = needsOnly
    ? []
    : lowParts.filter(({ section }) => sections[section].length > 0)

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
      <SidebarTop>
        {banded && <CountLine threads={threads} snapshot={snapshot} />}
      </SidebarTop>
      <SearchRow
        onSearch={onSearch}
        onNavigate={onNavigate}
        filter={
          <SidebarFilter
            groups={snapshot.groups}
            names={names}
            project={project}
            onProject={keepProject}
            rows={rows}
            onRows={setRows}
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
          className="relative mt-1 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2 outline-none"
        >
          {!needsOnly && (
            <div
              ref={aboveRef}
              className="group/above flex shrink-0 flex-col gap-2 empty:hidden"
            >
              <WaitingThreads
                selected={selectedThread}
                onNavigate={onRowNavigate}
              />
              <LostCommands />
              <UnsentRows onNavigate={onRowNavigate} />
            </div>
          )}
          {!snapshot.loaded ? (
            <SkeletonRows />
          ) : items.length === 0 ? (
            slots.quiet !== true &&
            // The drafts are in the list, so it is not empty.
            (needsOnly ? (
              <div
                data-slot="sidebar-empty"
                className="flex flex-col items-center gap-2.5 py-7"
              >
                <p className="text-xs text-muted-foreground">
                  Nothing needs you
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  data-command="show-all-threads"
                  onClick={() => {
                    // The button goes with the filter, so the list takes the
                    // focus first.
                    navRef.current?.focus({ preventScroll: true })
                    onNeedsOnly(false)
                    keepProject(null)
                  }}
                >
                  Show all threads
                </Button>
              </div>
            ) : (
              (strip.length > 0 || !hasDrafts) && (
                <p
                  data-slot="sidebar-empty"
                  className="px-2.5 py-1 text-xs text-muted-foreground"
                >
                  {strip.length > 0 ? "No open threads." : "No threads yet."}
                </p>
              )
            ))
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
                const { end } = item
                return (
                  <div
                    key={virtual.key}
                    data-index={virtual.index}
                    data-item={item.key}
                    ref={virtualizer.measureElement}
                    onFocus={() => {
                      focused.current = item.key
                    }}
                    onBlur={(event) => {
                      // A blur to nowhere (the window) keeps the item, so the
                      // focus is still there when the window comes back.
                      if (event.relatedTarget === null) return
                      if (focused.current === item.key) focused.current = null
                    }}
                    className={cn(
                      "absolute left-0 flex w-full translate-y-(--item-y) flex-col gap-px",
                      // A header has 8px over it, a card 6px and a row 1px.
                      item.kind === "group" || item.kind === "heading"
                        ? "pt-2"
                        : item.kind === "card" && virtual.index > 1
                          ? "pt-1.5"
                          : "pt-px",
                      // The touch area of its menu ends over the next row.
                      item.kind === "group" && "pointer-coarse:z-1",
                      // Counted from the end of the list, so the sections sit
                      // at the end of the free space.
                      end ? "top-full" : "top-0",
                    )}
                    style={
                      {
                        "--item-y": `${virtual.start - listTop - (end ? virtualizer.getTotalSize() : 0)}px`,
                      } as React.CSSProperties
                    }
                  >
                    {item.kind === "group" ? (
                      <GroupHeader
                        group={item.group}
                        name={nameOf(item.group.place)}
                        folded={item.folded}
                        mark={markOf(item.group.threads)}
                        index={shownKeys.indexOf(item.group.key)}
                        total={shownKeys.length}
                        onToggle={() => toggle(item.group.key)}
                        onMove={(by) => {
                          const from = shownKeys.indexOf(item.group.key)
                          moveGroupTo(item.group.key, from + by, false)
                        }}
                        onNewThread={newThreadOf(item.group)}
                        folderThread={folderThreadOf(wholeOf(item.group))}
                      />
                    ) : item.kind === "heading" ? (
                      <PartHeading
                        id={item.id}
                        label={item.label}
                        count={item.count}
                        folded={workingFolded}
                        onToggle={
                          item.id === "working"
                            ? () =>
                                keepWorkingFold(workingFolded ? null : "closed")
                            : null
                        }
                      />
                    ) : item.kind === "card" ? (
                      <NeedCard
                        thread={item.thread}
                        openCard={
                          snapshot.openCards.get(item.thread.summary.id) ?? null
                        }
                        seenSeq={seenSeqOf(item.thread.summary, marks)}
                        selected={item.thread.summary.id === selectedThread}
                        onNavigate={onRowNavigate}
                        onOpen={openRow}
                      />
                    ) : item.kind === "more" ? (
                      <button
                        type="button"
                        data-command={item.id}
                        aria-expanded={
                          item.id === "more-cards" ? allCards : undefined
                        }
                        onClick={() =>
                          item.id === "more-cards"
                            ? setAllCards((all) => !all)
                            : setSettledMax((max) => max + SETTLED_STEP)
                        }
                        className={textButton}
                      >
                        {item.id === "more-settled"
                          ? "Show more"
                          : allCards
                            ? "Show less"
                            : `${item.hidden} more`}
                      </button>
                    ) : (
                      <TreeRows
                        row={item.tree}
                        onToggleFinished={toggleFinished}
                        start={startOf(item)}
                        line={treeLineOf(startOf(item))}
                        renderRow={(row, depth, start) =>
                          renderRow(row, depth, start, item)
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
              name={nameOf(liftedGroup.place)}
              folded={folds.has(liftedGroup.key)}
              mark={markOf(liftedGroup.threads)}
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
        className="@container/sidebar-foot flex shrink-0 flex-col gap-0.5 px-1.5 pt-1 pb-2"
      >
        {strip.length > 0 && (
          <div data-slot="sidebar-strip" className="flex items-center">
            {strip.map(({ id, section, label }) => (
              <button
                key={id}
                type="button"
                data-command={id}
                aria-expanded={openLow.has(id)}
                onClick={() => toggleLow(id)}
                className={textButton}
              >
                {sections[section].length} {label.toLowerCase()}
              </button>
            ))}
          </div>
        )}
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
          {/* The room that the icons leave, and at least that of "100% used". */}
          <div className="flex min-w-19 flex-1 items-center justify-end">
            {slots.quota}
          </div>
        </div>
      </div>
    </div>
  )
}
