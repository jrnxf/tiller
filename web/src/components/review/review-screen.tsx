// The review of the changes of a thread (review screen spec 3.2, layout 1):
// a header, a rail with the files as a tree, and each file in one scroll.
// This file puts the parts together and holds what they share. The parts:
//
// - `header.tsx`: the header.
// - `rail.tsx`: the tree of the files.
// - `file-box.tsx` and `file-states.tsx`: a file, and what stands for a diff.
// - `use-review-reads.ts` and `read-queue.ts`: the diffs, and their order.
// - `use-live-reads.ts`: what makes the diffs read again.
// - `use-updated.ts`: how long the "Updated" mark of a file stays.
// - `use-review-scroll.ts`: the file at the top, and the place that stays.
// - `keep-line.tsx`: the line at the top stays when the files change.
// - `use-folds.ts`: which files are open.
// - `skeleton.tsx`: the shape before the data.
//
// The note dock (issue 05) goes after the row of the rail and the files, as
// the last part of the column.
import * as React from "react"

import { FileBox } from "./file-box"
import { ReviewHeader } from "./header"
import { KeepLine } from "./keep-line"
import { RailTree } from "./rail"
import { FilesSkeleton, RailSkeleton } from "./skeleton"
import { useFolds } from "./use-folds"
import { type Turns, useLiveReads } from "./use-live-reads"
import { useReviewReads } from "./use-review-reads"
import { useReviewScroll } from "./use-review-scroll"
import { useUpdatedMarks } from "./use-updated"
import { keepFiles, reviewOrder, reviewTree } from "@/api/review"
import { useDiffLayout } from "@/components/notes/diff-layout"
import { WidthEdge } from "@/components/width-edge"
import { OpenPathContext } from "@/lib/editor"
import { isKey } from "@/lib/keys"
import { setReviewFocus } from "@/lib/review-entry"
import { shortcutKey } from "@/lib/shortcut"
import { clampWidth, readWidth, type Side, writeWidth } from "@/lib/side-width"
import { cn } from "@/lib/utils"

import type { ChangedFile, ChangesPanel } from "@jrnxf/tiller/chat/client"

import type { ProtocolClient } from "@/api/protocol-client"
import type { ReviewSearch } from "@/lib/review-route"

const RAIL: Side = {
  key: "tiller:review-rail-width",
  initial: 260,
  min: 200,
  max: 440,
}

/** The rail starts closed in a review that is narrower than this. */
const RAIL_FROM = 900
/** Under this width the rail lies over the files. */
const RAIL_BESIDE = 640
/** The least width of the files for the split layout. */
const SPLIT_FROM = 700

const NO_FILES: readonly ChangedFile[] = []

export type ReviewScreenProps = {
  /** The client of the source. Null before the thread is here. */
  client: ProtocolClient | null
  machine: string
  threadId: string
  title: string
  panel: ChangesPanel
  /** The turns of the thread: their steps change files. */
  turns: Turns | undefined
  /** The list failed to read: the reason, as the panel shows it. */
  failure: React.ReactNode
  pullRequest: string | null
  search: ReviewSearch
  onMove: (search: ReviewSearch) => void
  onClose: () => void
}

export function ReviewScreen({
  client,
  machine,
  threadId,
  title,
  panel,
  turns,
  failure,
  pullRequest,
  search,
  onMove,
  onClose,
}: ReviewScreenProps) {
  const root = React.useRef<HTMLDivElement>(null)
  const [width, measure] = useWidth(root)
  const [scroller, setScroller] = React.useState<HTMLElement | null>(null)

  // --- The list ---------------------------------------------------------------
  const view = panel.reading ? "branch" : panel.view
  const scope = `${machine} ${threadId} ${view}`
  const listed = panel.reading ? NO_FILES : panel.list.files
  const [files, setFiles] = React.useState(listed)
  const kept = keepFiles(files, listed)
  if (kept !== files) setFiles(kept)
  const tree = React.useMemo(() => reviewTree(kept), [kept])
  const order = React.useMemo(() => reviewOrder(tree), [tree])
  const empty = !panel.reading && order.length === 0

  // --- The rail ---------------------------------------------------------------
  const [railPick, setRailPick] = React.useState<boolean | null>(null)
  const beside = width >= RAIL_BESIDE
  const railOpen = !empty && (railPick ?? width >= RAIL_FROM)
  const [railWidth, setRailWidth] = React.useState(() => readWidth(RAIL))
  const paneWidth = width - (railOpen && beside ? railWidth : 0)

  // --- The rows ---------------------------------------------------------------
  const [chosen] = useDiffLayout()
  const fits = paneWidth >= SPLIT_FROM
  const layout = chosen === "split" && fits ? "split" : "unified"
  const [wrapPick, setWrapPick] = React.useState<boolean | null>(null)
  const wrap = wrapPick ?? layout === "split"

  // --- The diffs, the folds and the scroll ------------------------------------
  const {
    reads,
    updated,
    onSeen,
    update,
    changed,
    watch,
    readAgain,
    refresh,
    land,
  } = useReviewReads({
    client,
    machine,
    threadId,
    view,
    files: order,
    scroller,
  })
  const { offers, isOpen, fold } = useFolds(scope, order, reads)
  const shut = new Set(
    order.filter((one) => !isOpen(one)).map(({ path }) => path),
  )
  React.useEffect(() => update((path) => shut.has(path)))
  useLiveReads({ scope, files: kept, turns, changed })
  const {
    current,
    jump,
    toStart,
    hold,
    place: placeBox,
  } = useReviewScroll({
    scroller,
    order,
    layout: `${layout} ${wrap} ${paneWidth}`,
    landed: land,
  })
  useUpdatedMarks({ updated, current, onSeen })
  const onBox = React.useCallback(
    (path: string, box: HTMLElement | null) => {
      placeBox(path, box)
      watch(path, box)
    },
    [placeBox, watch],
  )
  const onAgain = React.useCallback(
    (path: string) => readAgain([path]),
    [readAgain],
  )

  // --- The place in the address -----------------------------------------------
  const asked = React.useRef<string | null>(null)
  const { file } = search
  React.useLayoutEffect(() => {
    if (file === undefined || panel.reading || scroller === null) return
    if (asked.current === `${view} ${file}`) return
    // The first list answers it. A file that comes into the list later must
    // not move the page under the owner.
    asked.current = `${view} ${file}`
    jump(file)
  }, [file, view, jump, panel.reading, scroller])
  // The rail over the files takes the focus with it when it closes, so the
  // diffs get it: the arrow keys scroll them at once.
  const closeDrawer = React.useCallback(() => {
    setRailPick(false)
    scroller?.focus({ preventScroll: true })
  }, [scroller])
  const go = React.useCallback(
    (path: string) => {
      asked.current = `${view} ${path}`
      jump(path)
      onMove({ changes: view, file: path })
      if (!beside) closeDrawer()
    },
    [view, jump, onMove, beside, closeDrawer],
  )

  // --- The focus and Escape ---------------------------------------------------
  React.useEffect(() => {
    if (scroller === null) return
    // The focus that comes with the screen shows no ring. A Tab does.
    const onFocus = (event: FocusEvent) => {
      const from = event.relatedTarget as Node | null
      scroller.toggleAttribute(
        "data-ring",
        from !== null && root.current?.contains(from) === true,
      )
    }
    scroller.addEventListener("focus", onFocus)
    setReviewFocus(scroller)
    scroller.focus({ preventScroll: true })
    return () => {
      scroller.removeEventListener("focus", onFocus)
      setReviewFocus(null)
    }
  }, [scroller])
  const drawer = railOpen && !beside
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isKey(shortcutKey(event), "escape")) return
      event.preventDefault()
      if (drawer) closeDrawer()
      else onClose()
    }
    // The shell listens on the window, so the review takes the key first.
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onClose, drawer, closeDrawer])

  const openPath = React.useContext(OpenPathContext)
  const onOpen = React.useMemo(
    () =>
      openPath === null
        ? null
        : (path: string) => openPath({ path, base: "top" }),
    [openPath],
  )

  return (
    <div
      ref={measure}
      role="region"
      aria-label="Review of the changes"
      data-panel="review"
      data-slot="review"
      className="absolute inset-0 z-10 flex flex-col overflow-hidden bg-background"
    >
      <ReviewHeader
        title={title}
        onClose={onClose}
        rail={
          empty
            ? null
            : {
                open: railOpen,
                onToggle: (pointer) => {
                  root.current?.toggleAttribute("data-slides", pointer)
                  setRailPick(!railOpen)
                },
              }
        }
        views={
          panel.reading || panel.views.length < 2
            ? null
            : {
                view: panel.view,
                base: panel.base ?? "",
                onPick: (next) => {
                  asked.current = null
                  toStart()
                  onMove({ changes: next })
                },
              }
        }
        sum={panel.reading || empty ? null : sumOf(panel)}
        noSplit={fits ? undefined : `Side by side needs ${SPLIT_FROM}px`}
        wrap={wrap}
        onWrap={setWrapPick}
        onRefresh={refresh}
        pullRequest={pullRequest}
      />
      <Announce scope={scope} files={kept} />
      <div className="relative min-h-0 flex-1">
        <Rail
          open={railOpen}
          beside={beside}
          width={railWidth}
          room={width - 400}
          root={root}
          onWidth={setRailWidth}
        >
          {panel.reading ? (
            failure === null && <RailSkeleton />
          ) : (
            <RailTree
              key={scope}
              tree={tree}
              more={panel.list.more}
              current={current}
              updated={updated}
              onPick={go}
            />
          )}
        </Rail>
        <div
          className={cn(
            "relative flex h-full flex-col",
            railOpen && beside && "ml-(--rail-width)",
          )}
        >
          {failure}
          <div
            ref={setScroller}
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the scroll box takes the focus when the review opens, so the arrow keys scroll it
            tabIndex={0}
            role="group"
            aria-label="Diffs"
            aria-busy={panel.reading || undefined}
            data-slot="review-files"
            className={cn(
              "peer relative min-h-0 flex-1 scrollbar-thin overflow-y-auto outline-none",
              panel.reading && "overflow-y-hidden",
            )}
          >
            {/* One box for each state: the scroll watches its size. */}
            <div className={empty ? "h-full" : undefined}>
              {panel.reading ? (
                failure === null && <FilesSkeleton />
              ) : empty ? (
                <p className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
                  {panel.empty}
                </p>
              ) : (
                <KeepLine order={order} reads={reads} hold={hold}>
                  {order.map((one, at) => (
                    <FileBox
                      key={`${view} ${one.path}`}
                      file={one}
                      read={reads.get(one.path)}
                      open={isOpen(one)}
                      offers={offers(one)}
                      updated={updated.has(one.path)}
                      last={at === order.length - 1}
                      layout={layout}
                      wrap={wrap}
                      scroller={scroller}
                      onBox={onBox}
                      onFold={fold}
                      onAgain={onAgain}
                      onOpen={onOpen}
                    />
                  ))}
                  <End more={panel.list.more} />
                </KeepLine>
              )}
            </div>
          </div>
          {/* Over the sticky headers, which cover a ring of the box. */}
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 z-20 hidden ring-2 ring-ring/50 ring-inset peer-data-ring:peer-focus-visible:block"
          />
        </div>
      </div>
    </div>
  )
}

/** The room after the last file. "n files left to view" is issue 06. */
function End({ more }: { more: number }) {
  return (
    <p className="flex h-24 items-center justify-center px-4 text-center text-xs text-muted-foreground num">
      {more > 0
        ? `${more} more ${more === 1 ? "file is" : "files are"} not listed`
        : ""}
    </p>
  )
}

function sumOf(panel: Extract<ChangesPanel, { reading: false }>) {
  let added = 0
  let removed = 0
  for (const file of panel.list.files) {
    added += file.added
    removed += file.removed
  }
  return {
    files: panel.list.files.length,
    more: panel.list.more,
    added,
    removed,
    title:
      panel.view === "branch" && panel.base !== null
        ? `Against ${panel.base}`
        : "Against the last commit",
  }
}

/** Says a new list to a screen reader, and nothing for a change of view. */
function Announce({
  scope,
  files,
}: {
  scope: string
  files: readonly ChangedFile[]
}) {
  const [last, setLast] = React.useState({ scope, files, text: "" })
  if (last.scope !== scope || last.files !== files) {
    setLast({
      scope,
      files,
      text:
        last.scope !== scope || last.files.length === 0
          ? ""
          : `${files.length} ${files.length === 1 ? "file" : "files"} changed`,
    })
  }
  return (
    <span role="status" className="sr-only">
      {last.text}
    </span>
  )
}

/** The width of the review, before the first paint and at each change. */
function useWidth(rootRef: React.RefObject<HTMLDivElement | null>) {
  const [width, setWidth] = React.useState(0)
  const measure = React.useCallback(
    (box: HTMLDivElement | null) => {
      rootRef.current = box
      if (box === null) return
      setWidth(box.clientWidth)
      const sizes = new ResizeObserver(() => setWidth(box.clientWidth))
      sizes.observe(box)
      return () => sizes.disconnect()
    },
    [rootRef],
  )
  return [width, measure] as const
}

/**
 * The box of the rail. It slides in and out on a press of its button, and
 * the files take their new width in one step.
 */
function Rail({
  open,
  beside,
  width,
  room,
  root,
  onWidth,
  children,
}: {
  open: boolean
  beside: boolean
  width: number
  /** The room that the review leaves for it. */
  room: number
  root: React.RefObject<HTMLElement | null>
  onWidth: (width: number) => void
  children: React.ReactNode
}) {
  const live = React.useRef(width)
  // A drag moves the box and the files with no render.
  const show = (next: number) => {
    live.current = next
    root.current?.style.setProperty("--rail-width", `${next}px`)
  }
  React.useLayoutEffect(() => {
    live.current = width
    root.current?.style.setProperty("--rail-width", `${width}px`)
  }, [width, root])
  const keep = (next: number) => {
    show(next)
    onWidth(next)
    writeWidth(RAIL, next)
  }
  return (
    <nav
      aria-label="Files of the review"
      data-slot="review-rail"
      inert={!open}
      className={cn(
        "absolute inset-y-0 left-0 z-20 flex w-(--rail-width) max-w-[calc(100%-3rem)] flex-col border-r bg-sidebar",
        !open && "-translate-x-full opacity-0 motion-reduce:translate-x-0",
        open && !beside && "shadow-lg",
      )}
    >
      {children}
      {beside && (
        <WidthEdge
          slot="review-rail-edge"
          label="Width of the file list"
          side="left"
          width={open ? width : 0}
          min={RAIL.min}
          measure={() => live.current}
          onDrag={(next) => show(clampWidth(RAIL, next, room))}
          onDone={() => {
            if (live.current !== width) keep(live.current)
          }}
          onReset={() => keep(RAIL.initial)}
          className="-right-1 z-20"
        />
      )}
    </nav>
  )
}
