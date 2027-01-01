// The popover of the thin sidebar: a rest on a thread row shows what the row
// cuts or leaves out: the whole title, the latest activity, the repository,
// the machine, the branch, the worktree, the changes, the model, the time and
// the pull requests. It shows facts only, with no button and no link.
//
// One popover serves the whole list. Each row tells it about the pointer
// through one handle, and it holds its own state, so a pointer that moves
// down the list draws no row again.
import { PreviewCard } from "@base-ui/react/preview-card"
import {
  latestLineOf,
  repositoryLabel,
  rowAgeOf,
  rowChangesOf,
  titleOf,
  type ListThread,
  type PullRequestView,
} from "@jrnxf/tiller/chat/client"
import {
  ClockIcon,
  FileIcon,
  FolderGit2Icon,
  GitBranchIcon,
} from "lucide-react"
import * as React from "react"

import { useThreadModel } from "@/api/thread-model"
import { useThreadListSnapshot } from "@/app/thread-list"
import { AgentMark } from "@/components/agent-mark"
import { PlaceLabel } from "@/components/place-chip"
import { PullRequestIcon } from "@/components/pull-request-icon"
import { PlaceMark } from "@/components/repo-mark"
import { Changes } from "@/components/row-fields"
import { useClockValue } from "@/lib/clock"
import { cn } from "@/lib/utils"

/** The rest on a row before the first popover opens. */
const OPEN_MS = 450
/** The wait after the pointer leaves the list or the popover. */
const CLOSE_MS = 150
/** The most pull requests that show: the newest ones. */
const PULL_REQUESTS_MAX = 5

const line = "flex h-5.5 min-w-0 items-center gap-2 [&>svg]:size-3.5"

/** The last part of a path: the folder name of a worktree. */
function folderName(path: string): string {
  return path.split(/[\\/]/).findLast((part) => part !== "") ?? path
}

/** The short name of a repository that is not the one of the thread. */
function otherRepository(pr: PullRequestView, own: string | undefined): string {
  if (pr.repository === undefined || own === undefined) return ""
  if (pr.repository.toLowerCase() === own.toLowerCase()) return ""
  return pr.repository.split("/").at(-1) ?? ""
}

function Facts({ thread }: { thread: ListThread }) {
  const { summary } = thread
  const { place } = summary
  const repository = repositoryLabel(place)
  // The runner sends them in the order of their link to the thread.
  const pullRequests = (summary.pullRequests ?? []).toReversed()
  const more = pullRequests.length - PULL_REQUESTS_MAX
  const latest = useClockValue((now) => latestLineOf(summary, now)).trim()
  const age = useClockValue((now) => rowAgeOf(summary, now))
  const model = useThreadModel(thread)
  return (
    <div className="p-3">
      <div className="mb-1.5 leading-snug font-medium text-pretty wrap-anywhere">
        {titleOf(summary)}
      </div>
      {latest !== "" && (
        <div
          data-slot="popover-latest"
          className="mb-1.5 line-clamp-2 text-ui leading-4.5 wrap-anywhere text-muted-foreground"
        >
          {latest}
        </div>
      )}
      <div className="flex flex-col text-ui leading-5 text-soft-foreground [&_svg]:shrink-0">
        <div className={line}>
          <PlaceMark
            place={place}
            machine={thread.source}
            className="-mx-px size-4!"
          />
          <span className="truncate">{repository ?? "No project"}</span>
        </div>
        <div className={line}>
          {/* The label of the row, at the size of these lines and with its
              whole width: the row cuts a long machine name. */}
          <span className="contents *:max-w-full *:shrink *:gap-2 *:text-ui *:leading-5 *:text-soft-foreground">
            <PlaceLabel thread={thread} />
          </span>
        </div>
        {place.branch !== undefined && (
          <div className={cn(line, "text-muted-foreground")}>
            <GitBranchIcon aria-hidden />
            <span className="truncate">{place.branch}</span>
          </div>
        )}
        {place.worktree !== undefined && place.folder !== undefined && (
          <div className={cn(line, "text-muted-foreground")}>
            <FolderGit2Icon aria-hidden />
            <span className="truncate">{folderName(place.folder)}</span>
          </div>
        )}
        {rowChangesOf(summary) !== null && (
          <div className={line}>
            <FileIcon aria-hidden className="text-muted-foreground" />
            <Changes thread={thread} />
          </div>
        )}
        <div className={line}>
          <AgentMark provider={summary.provider} className="size-3.5" />
          <span className="truncate">{model}</span>
        </div>
        <div className={cn(line, "text-muted-foreground")}>
          <ClockIcon aria-hidden />
          <span className="num">{age}</span>
        </div>
        {pullRequests.length > 0 && (
          <div className="mt-2 flex flex-col border-t pt-2">
            {pullRequests.slice(0, PULL_REQUESTS_MAX).map((pr) => (
              <div key={`${pr.repository}#${pr.number}`} className={line}>
                <PullRequestIcon pr={pr} />
                <span className="shrink-0 font-mono text-xs text-muted-foreground num">
                  {otherRepository(pr, place.repository)}#{pr.number}
                </span>
                <span className="truncate">{pr.title}</span>
              </div>
            ))}
            {more > 0 && (
              <div className={cn(line, "pl-5.5 text-muted-foreground")}>
                {more} more
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

type Shown = {
  open: boolean
  /** The row and its thread. They stay while the popover closes. */
  anchor: Anchor | null
  id: string | null
  /** The popover moves from one row to the next. */
  glide: boolean
}

type Anchor = { contextElement: HTMLElement; getBoundingClientRect(): DOMRect }

/**
 * A row as the anchor. A row that left the page measures 0 by 0 at the
 * corner of the window, so the anchor keeps the last place of the row.
 */
function anchorOf(row: HTMLElement): Anchor {
  let rect = row.getBoundingClientRect()
  return {
    contextElement: row,
    getBoundingClientRect() {
      if (row.checkVisibility()) rect = row.getBoundingClientRect()
      return rect
    },
  }
}

/** What a row tells the popover. */
export type ThreadPopoverHandle = {
  /** The pointer moves on the row of the thread `id`. */
  over(event: React.PointerEvent<HTMLElement>, id: string): void
  /** The pointer leaves its row. */
  leave(): void
}

export function ThreadPopover({
  ref,
  listRef,
  enabled,
}: {
  ref: React.Ref<ThreadPopoverHandle>
  listRef: React.RefObject<HTMLElement | null>
  /** False in the narrow sheet and in the full list. */
  enabled: boolean
}) {
  const [shown, setShown] = React.useState<Shown>({
    open: false,
    anchor: null,
    id: null,
    glide: false,
  })
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  /** The row under the pointer. It keeps a press or Esc from a new popover. */
  const overRow = React.useRef<HTMLElement | null>(null)
  const openRow = React.useRef<HTMLElement | null>(null)
  /** Sees the open row leave the page, or the sidebar hide. */
  const watch = React.useRef<ResizeObserver | null>(null)

  const hide = React.useCallback(() => {
    clearTimeout(timer.current)
    watch.current?.disconnect()
    openRow.current = null
    setShown((last) =>
      last.open ? { ...last, open: false, glide: false } : last,
    )
  }, [])
  const hideSoon = React.useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(hide, CLOSE_MS)
  }, [hide])

  React.useImperativeHandle(ref, () => {
    const show = (row: HTMLElement, id: string, glide: boolean) => {
      if (!row.checkVisibility()) return
      openRow.current = row
      watch.current?.disconnect()
      watch.current = new ResizeObserver(() => {
        if (!row.checkVisibility()) hide()
      })
      watch.current.observe(row)
      setShown({ open: true, anchor: anchorOf(row), id, glide })
    }
    return {
      over(event, id) {
        if (!enabled || event.pointerType === "touch" || event.buttons !== 0) {
          return
        }
        const row = event.currentTarget
        // The menu and the dialogs of a row are its children in React, and
        // not in the page.
        if (!(event.target instanceof Node) || !row.contains(event.target)) {
          return
        }
        if (row === overRow.current) return
        overRow.current = row
        clearTimeout(timer.current)
        if (openRow.current !== null) show(row, id, openRow.current !== row)
        else timer.current = setTimeout(() => show(row, id, false), OPEN_MS)
      },
      leave() {
        overRow.current = null
        hideSoon()
      },
    }
  }, [enabled, hide, hideSoon])

  React.useEffect(() => {
    const list = listRef.current
    if (list === null || !enabled) return
    // The list moves under a still pointer: the next move finds its row.
    const onScroll = () => {
      overRow.current = null
      hide()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide()
    }
    // A press or a key in the list opens a thread or a menu.
    list.addEventListener("pointerdown", hide)
    list.addEventListener("contextmenu", hide)
    list.addEventListener("keydown", hide)
    list.addEventListener("scroll", onScroll, { passive: true })
    document.addEventListener("keydown", onKey)
    return () => {
      hide()
      list.removeEventListener("pointerdown", hide)
      list.removeEventListener("contextmenu", hide)
      list.removeEventListener("keydown", hide)
      list.removeEventListener("scroll", onScroll)
      document.removeEventListener("keydown", onKey)
    }
  }, [listRef, enabled, hide])

  const { all } = useThreadListSnapshot()
  const live =
    shown.id === null
      ? undefined
      : all.find((row) => row.summary.id === shown.id)
  // The facts of a deleted thread stay while the popover closes.
  const [last, setLast] = React.useState(live)
  if (live !== undefined && live !== last) setLast(live)
  const thread = live ?? last
  return (
    <PreviewCard.Root open={shown.open && live !== undefined}>
      <PreviewCard.Portal>
        <PreviewCard.Positioner
          anchor={shown.anchor}
          side="right"
          align="start"
          sideOffset={12}
          collisionPadding={8}
          collisionAvoidance={{ side: "none", align: "shift" }}
          data-glide={shown.glide || undefined}
          className="isolate z-50 motion-safe:data-glide:transition-all motion-safe:data-glide:duration-150 motion-safe:data-glide:ease-out-strong"
        >
          <PreviewCard.Popup
            data-slot="thread-popover"
            onPointerEnter={() => clearTimeout(timer.current)}
            onPointerLeave={hideSoon}
            className="w-80 origin-top-left rounded-lg bg-popover text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10 outline-hidden transition duration-150 ease-out-strong data-ending-style:scale-97 data-ending-style:opacity-0 data-starting-style:scale-97 data-starting-style:opacity-0 motion-reduce:transition-none"
          >
            {thread !== undefined && <Facts thread={thread} />}
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  )
}
