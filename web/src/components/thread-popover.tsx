// The popover of the thin sidebar: a rest on a thread row shows what the row
// cuts or leaves out: the whole title, the repository, the machine, the
// branch, the worktree, the model and the pull requests. It shows facts only,
// with no button and no link.
//
// One popover serves the whole list. It listens on the list, not on each
// row, and holds its own state, so a pointer that moves down the list draws
// no row again.
import { PreviewCard } from "@base-ui/react/preview-card"
import {
  modelLabelOf,
  pullRequestStatus,
  repositoryLabel,
  titleOf,
  type ListThread,
  type PullRequestView,
} from "@jrnxf/tiller/chat/client"
import {
  CircleXIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
} from "lucide-react"
import * as React from "react"

import { useThreadListSnapshot } from "@/app/thread-list"
import { AgentMark } from "@/components/agent-mark"
import { PlaceLabel } from "@/components/place-chip"
import { PlaceMark } from "@/components/repo-mark"
import { cn } from "@/lib/utils"

/** The rest on a row before the first popover opens. */
const OPEN_MS = 450
/** The wait after the pointer leaves the list or the popover. */
const CLOSE_MS = 150
/** The most pull requests that show: the newest ones. */
const PULL_REQUESTS_MAX = 5

const line = "flex h-5.5 min-w-0 items-center gap-2 [&>svg]:size-3.5"

function PullRequestIcon({ pr }: { pr: PullRequestView }) {
  if (pr.state === "merged") return <GitMergeIcon className="text-merged" />
  if (pr.state === "closed") {
    return <GitPullRequestClosedIcon className="text-muted-foreground" />
  }
  const status = pullRequestStatus(pr)
  if (status === "failed") return <CircleXIcon className="text-fail" />
  // A draft is not ready, and an unknown state is no good news: no green.
  if (pr.draft === true) {
    return <GitPullRequestDraftIcon className="text-muted-foreground" />
  }
  if (pr.state === "unknown") {
    return <GitPullRequestIcon className="text-muted-foreground" />
  }
  return (
    <GitPullRequestIcon
      className={status === "running" ? "text-live" : "text-pass"}
    />
  )
}

/** The last part of a path: the folder name of a worktree. */
function folderName(path: string): string {
  return path.split(/[\\/]/).findLast((part) => part !== "") ?? path
}

function Facts({ thread }: { thread: ListThread }) {
  const { summary } = thread
  const { place } = summary
  const repository = repositoryLabel(place)
  const pullRequests = (summary.pullRequests ?? []).toSorted(
    (a, b) => b.number - a.number,
  )
  const more = pullRequests.length - PULL_REQUESTS_MAX
  return (
    <div className="p-3">
      <div className="mb-1.5 leading-snug font-medium text-pretty wrap-anywhere">
        {titleOf(summary)}
      </div>
      <div className="flex flex-col text-ui leading-5 text-soft-foreground [&_svg]:shrink-0">
        <div className={line}>
          <PlaceMark place={place} className="-mx-px size-4!" />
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
        <div className={line}>
          <AgentMark provider={summary.provider} className="size-3.5" />
          <span className="truncate">{modelLabelOf(summary.model)}</span>
        </div>
        {pullRequests.length > 0 && (
          <div className="mt-2 flex flex-col border-t pt-2">
            {pullRequests.slice(0, PULL_REQUESTS_MAX).map((pr) => (
              <div key={`${pr.repository}#${pr.number}`} className={line}>
                <PullRequestIcon pr={pr} />
                <span className="shrink-0 font-mono text-xs text-muted-foreground num">
                  #{pr.number}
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
  row: HTMLElement | null
  id: string | null
  /** The popover moves from one row to the next. */
  glide: boolean
}

export function ThreadPopover({
  listRef,
  enabled,
}: {
  listRef: React.RefObject<HTMLElement | null>
  /** False in the narrow sheet and in the full list. */
  enabled: boolean
}) {
  const [shown, setShown] = React.useState<Shown>({
    open: false,
    row: null,
    id: null,
    glide: false,
  })
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  const openRow = React.useRef<HTMLElement | null>(null)

  const hide = React.useCallback(() => {
    clearTimeout(timer.current)
    openRow.current = null
    setShown((last) =>
      last.open ? { ...last, open: false, glide: false } : last,
    )
  }, [])
  const hideSoon = React.useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(hide, CLOSE_MS)
  }, [hide])

  React.useEffect(() => {
    const list = listRef.current
    if (list === null || !enabled) return
    // The row under the pointer, or the row that the owner pressed: a press
    // opens the thread, so its popover waits for another row.
    let over: HTMLElement | null = null
    const show = (row: HTMLElement, glide: boolean) => {
      const id = row.querySelector<HTMLElement>("[data-thread]")?.dataset.thread
      if (id === undefined || !row.isConnected) return
      openRow.current = row
      setShown({ open: true, row, id, glide })
    }
    const onOver = (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.buttons !== 0) return
      if (!(event.target instanceof Element)) return
      const row = event.target.closest<HTMLElement>('[data-slot="thread-row"]')
      if (row === over && row !== null) {
        if (openRow.current === row) clearTimeout(timer.current)
        return
      }
      over = row
      clearTimeout(timer.current)
      if (row === null) {
        if (openRow.current !== null) hideSoon()
        return
      }
      // A menu of the list is open: it has the place of the popover.
      if (list.querySelector('[aria-haspopup="menu"][aria-expanded="true"]')) {
        return
      }
      if (openRow.current !== null) show(row, true)
      else timer.current = setTimeout(() => show(row, false), OPEN_MS)
    }
    const onLeave = () => {
      over = null
      hideSoon()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide()
    }
    list.addEventListener("pointerover", onOver)
    list.addEventListener("pointerleave", onLeave)
    list.addEventListener("pointerdown", hide)
    list.addEventListener("contextmenu", hide)
    list.addEventListener("scroll", hide, { passive: true })
    document.addEventListener("keydown", onKey)
    return () => {
      hide()
      list.removeEventListener("pointerover", onOver)
      list.removeEventListener("pointerleave", onLeave)
      list.removeEventListener("pointerdown", hide)
      list.removeEventListener("contextmenu", hide)
      list.removeEventListener("scroll", hide)
      document.removeEventListener("keydown", onKey)
    }
  }, [listRef, enabled, hide, hideSoon])

  // A row can leave the list while its popover is open: the thread is
  // archived, or its state moves it. The popover then has no place.
  React.useLayoutEffect(() => {
    if (openRow.current?.isConnected === false) hide()
  })

  const { all } = useThreadListSnapshot()
  const thread =
    shown.id === null
      ? undefined
      : all.find((row) => row.summary.id === shown.id)
  return (
    <PreviewCard.Root open={shown.open && thread !== undefined}>
      <PreviewCard.Portal>
        <PreviewCard.Positioner
          anchor={shown.row}
          side="right"
          align="start"
          sideOffset={12}
          collisionPadding={8}
          collisionAvoidance={{ side: "none", align: "shift" }}
          data-glide={shown.glide || undefined}
          className="isolate z-50 data-glide:transition-all data-glide:duration-150 data-glide:ease-out-strong motion-reduce:transition-none"
        >
          <PreviewCard.Popup
            data-slot="thread-popover"
            // Over, not enter: React gives its enter before the list gets its
            // native leave, whose timer would then close the popover.
            onPointerOver={() => clearTimeout(timer.current)}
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
