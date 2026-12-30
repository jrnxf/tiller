// The review of the changes of a thread (review screen spec 3.2, layout 1):
// a header, a rail with the files as a tree, and each file in one scroll.
// This file puts the parts together and holds what they share. The parts:
//
// - `header.tsx`: the header.
// - `rail.tsx` and `rail-filter.tsx`: the tree of the files, and its filter.
// - `file-box.tsx` and `file-states.tsx`: a file, and what stands for a diff.
// - `use-review-reads.ts` and `read-queue.ts`: the diffs, and their order.
// - `use-renames.ts`: the two rows of a renamed file as one.
// - `use-live-reads.ts`: what makes the diffs read again.
// - `use-updated.ts`: how long the "Updated" mark of a file stays.
// - `use-review-scroll.ts`: the file at the top, and the place that stays.
// - `keep-line.tsx`: the line at the top stays when the files change.
// - `use-folds.ts`: which files are open.
// - `use-viewed.ts`: which files the owner saw.
// - `skeleton.tsx`: the shape before the data.
// - `waiting-note.tsx`: the words of a note whose field has no place.
// - `dock.tsx`: the notes and the message, as the last part of the column.
import { knownAnchor } from "@jrnxf/tiller/chat/protocol"
import * as React from "react"
import { flushSync } from "react-dom"

import { ReviewDock, ReviewFoot } from "./dock"
import { FileBox } from "./file-box"
import { ReviewHeader } from "./header"
import { KeepLine } from "./keep-line"
import { RailTree } from "./rail"
import { RailFilter } from "./rail-filter"
import { FilesSkeleton, RailSkeleton } from "./skeleton"
import { holdPlace, type Press, useFolds } from "./use-folds"
import { type Turns, useLiveReads } from "./use-live-reads"
import { useRenames } from "./use-renames"
import { useReviewReads } from "./use-review-reads"
import { useReviewScroll } from "./use-review-scroll"
import { useUpdatedMarks } from "./use-updated"
import { takesMark, useViewed } from "./use-viewed"
import { WaitingNote } from "./waiting-note"
import {
  fileContent,
  hasRows,
  keepFiles,
  maybeRenamed,
  type ReviewFile,
  reviewOrder,
  reviewTree,
  shownFiles,
  stepFile,
} from "@/api/review"
import { useDiffLayout } from "@/components/notes/diff-layout"
import { reviewPlaceOf } from "@/components/notes/note-list"
import { openNotesOf } from "@/components/notes/open-note"
import { useComposerDock } from "@/components/thread/composer-dock"
import { useThreadView } from "@/components/thread/thread-context"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { WidthEdge } from "@/components/width-edge"
import { useIsPhone } from "@/hooks/use-media-query"
import { OpenPathContext } from "@/lib/editor"
import { isKey } from "@/lib/keys"
import { setReviewFocus } from "@/lib/review-entry"
import { shortcutKey } from "@/lib/shortcut"
import { clampWidth, readWidth, type Side, writeWidth } from "@/lib/side-width"
import { cn } from "@/lib/utils"

import type { ChangedFile, ChangesPanel } from "@jrnxf/tiller/chat/client"
import type { DiffAnchor, Note } from "@jrnxf/tiller/chat/protocol"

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

/** The room of the header beside the paths, and of one letter of a path. */
const PATHS_BESIDE = 330
const PATH_LETTER = 7.3

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)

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
  /** The toast that takes the last mark of this view off. */
  const undo = `review-viewed ${scope}`
  const listed = panel.reading ? NO_FILES : panel.list.files
  const [files, setFiles] = React.useState(listed)
  const kept = keepFiles(files, listed)
  if (kept !== files) setFiles(kept)
  const {
    reads: answers,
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
    files: kept,
    scroller,
  })
  const listedMore = panel.reading ? 0 : panel.list.more
  const paired = useRenames(kept, listedMore, answers)
  const { at, moved, reads, claims } = paired
  const maybe = React.useMemo(
    () => maybeRenamed({ files: kept, more: listedMore }),
    [kept, listedMore],
  )
  const all = React.useMemo(
    () => reviewOrder(reviewTree(paired.files)),
    [paired.files],
  )
  const empty = !panel.reading && all.length === 0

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

  // --- The marks and the folds ------------------------------------------------
  const [said, setSaid] = React.useState("")
  const { viewed, checks, mark } = useViewed({
    scope,
    threadId,
    view,
    files: all,
    list: panel.reading || failure !== null ? null : panel.list,
    reads,
    onLost: (paths) => {
      toast.close(undo)
      const [path = ""] = paths
      setSaid(
        paths.length === 1
          ? `${nameOf(path)} is not viewed: its diff did not load`
          : `${paths.length} files are not viewed: their diffs did not load`,
      )
    },
  })
  const folds = useFolds(scope, all, reads, viewed)
  const { offers, isOpen } = folds
  const shut = new Set(
    all.filter((one) => !isOpen(one)).map(({ path }) => path),
  )
  React.useEffect(() =>
    update((path) => shut.has(path), checks, { maybe, claims }),
  )
  useLiveReads({ scope, files: kept, turns, changed })

  // --- The files that show ----------------------------------------------------
  const [filter, setFilter] = React.useState("")
  const [hides, setHides] = React.useState(false)
  // The field takes each letter at once, and the files follow. A clear shows
  // each file at once, so a jump to one of them finds its box.
  const late = React.useDeferredValue(filter)
  const words = filter === "" ? "" : late
  const hidden = hides ? viewed : undefined
  const order = React.useMemo(
    () => shownFiles(all, { filter: words, hidden }),
    [all, words, hidden],
  )
  const tree = React.useMemo(() => reviewTree(order), [order])
  const none = empty || order.length > 0 ? null : noneOf(all, words, viewed)

  // --- The scroll -------------------------------------------------------------
  const held = openNotesOf(threadId)
  const openNote = React.useCallback(() => {
    const note = held.read()
    return note === null || note.parked ? null : note.file
  }, [held])
  const {
    current,
    jump,
    toStart,
    hold,
    place: placeBox,
    boxOf,
  } = useReviewScroll({
    scroller,
    order,
    moved,
    noted: openNote,
    filtered: words.trim() !== "",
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
  const goal = file === undefined ? undefined : at(file)
  const lists = all.some(({ path }) => path === goal)
  const shows = order.some(({ path }) => path === goal)
  React.useLayoutEffect(() => {
    // A page that opens again shows its kept list, then reads, then has the
    // new list. The reading takes the place away, so the next list answers.
    if (panel.reading) asked.current = null
    if (file === undefined || panel.reading || scroller === null) return
    if (asked.current === `${view} ${file}`) return
    // The filter hides it, or just found it: its box comes later.
    if (lists && !shows) return
    // The first list answers it. A file that comes into the list later must
    // not move the page under the owner.
    asked.current = `${view} ${file}`
    jump(at(file))
  }, [file, view, jump, at, panel.reading, scroller, lists, shows])
  const toDiffs = React.useCallback(
    () => scroller?.focus({ preventScroll: true }),
    [scroller],
  )
  // The rail over the files takes the focus with it when it closes, so the
  // diffs get it: the arrow keys scroll them at once.
  const closeDrawer = React.useCallback(() => {
    setRailPick(false)
    toDiffs()
  }, [toDiffs])
  const goTo = React.useCallback(
    (path: string) => {
      // A file that the filter just found has no box yet: the effect above
      // goes to it when it has.
      asked.current = jump(path) ? `${view} ${path}` : null
      onMove({ changes: view, file: path })
    },
    [view, jump, onMove],
  )
  const go = React.useCallback(
    (path: string) => {
      goTo(path)
      if (!beside) closeDrawer()
    },
    [goTo, beside, closeDrawer],
  )

  // --- A fold and a mark ------------------------------------------------------
  // The last press of the pointer. A key, an answer and a change of the agent
  // move nothing, so the press holds only for the state that it made.
  const [pressed, setPressed] = React.useState<{
    path: string
    viewed: boolean
    press: Press
  } | null>(null)
  const foldFile = (path: string, open: boolean, press: Press) =>
    holdPlace(scroller, boxOf(path), () => {
      setPressed({ path, viewed: viewed.has(path), press })
      folds.fold(path, open)
    })
  const phone = useIsPhone()
  // On a phone the sheet of a note has the place of the toast.
  const onSheet = React.useCallback(() => {
    if (phone) toast.close(undo)
  }, [phone, undo])
  const markFile = (path: string, on: boolean, press: Press) => {
    // The box leaves with its control, so the focus goes to the diffs.
    if (on && hides && boxOf(path)?.contains(document.activeElement)) toDiffs()
    holdPlace(scroller, boxOf(path), () => {
      setPressed({ path, viewed: on, press })
      folds.mark(path, on)
      mark(path, on)
      setSaid(`${nameOf(path)} ${on ? "" : "not "}viewed`)
    })
    // The file is off the page now, and with it the way to take a wrong mark
    // off. The next mark takes the same toast, so a row of them makes no pile.
    const writing = held.read()
    const sheet =
      phone && writing !== null && !writing.parked && writing.file !== path
    if (on && hides && !sheet)
      toast.add({
        id: undo,
        title: "Viewed",
        description: nameOf(path),
        timeout: 5_000,
        actionProps: {
          children: "Undo",
          onClick: () => {
            toast.close(undo)
            latest.current.markFile(path, false, null)
            latest.current.goTo(path)
            toDiffs()
          },
        },
      })
    else toast.close(undo)
  }
  React.useEffect(() => () => toast.close(undo), [undo])
  // The box of a file draws only when its own values change, so these two
  // stay the same functions.
  const latest = React.useRef({ foldFile, markFile, goTo })
  React.useLayoutEffect(() => {
    latest.current = { foldFile, markFile, goTo }
  })
  const onFold = React.useCallback(
    (path: string, open: boolean, press: Press) =>
      latest.current.foldFile(path, open, press),
    [],
  )
  const onMark = React.useCallback(
    (path: string, on: boolean, press: Press) =>
      latest.current.markFile(path, on, press),
    [],
  )

  // --- The notes --------------------------------------------------------------
  const composer = useComposerDock()
  const changes = useThreadView()?.log.state?.changes
  const [dockOpen, setDockOpen] = React.useState(false)
  const onNoted = React.useCallback(
    (send: boolean) => {
      if (send) composer?.submit()
    },
    [composer],
  )
  /** Takes off what hides a file: the filter, or "Hide viewed". */
  const reveal = (path: string) => {
    if (order.some((one) => one.path === path)) return
    flushSync(() => {
      if (!shownFiles(all, { filter: words }).some((one) => one.path === path))
        setFilter("")
      if (viewed.has(path)) setHides(false)
    })
  }
  // The lines of a pressed note, until their file shows them.
  const [target, setTarget] = React.useState<DiffAnchor | null>(null)
  const onTargetDone = React.useCallback(() => setTarget(null), [])
  const showNote = (note: Note) => {
    // The editor of the pressed note is the open field now.
    held.park()
    const on = knownAnchor(note.on)
    if (on?.kind !== "diff" || !("commit" in on.source)) return
    const shows = at(on.file)
    if (all.some(({ path }) => path === shows)) {
      reveal(shows)
      go(shows)
    } else {
      // The other view can list it: it then opens at the file.
      const place = reviewPlaceOf(on, changes)
      if (place === null) return
      onMove(place)
    }
    setTarget(on)
  }
  React.useEffect(() => composer?.onShow(showNote))

  // --- The open field ---------------------------------------------------------
  // `held` has the words of a new note above the files: each file can go.
  const note = React.useSyncExternalStore(held.subscribe, held.read)
  const noted = note && all.find(({ path }) => path === at(note.file))
  /** The filter and "Hide viewed" leave its file on the page. */
  const notedShows = Boolean(noted && order.includes(noted))
  const notedRead = noted && reads.get(noted.path)
  const notedRows = React.useMemo(
    () => Boolean(noted && hasRows(fileContent(noted, notedRead))),
    [noted, notedRead],
  )
  /** Opens the field at its lines again. False before its box is here. */
  const bringBack = () => {
    if (note === null || !notedRows) return false
    const path = at(note.file)
    if (!jump(path)) return false
    // The box opens in one step: a slide of the last press would move the
    // lines while the scroll measures them.
    setPressed(null)
    folds.fold(path, true)
    held.set({ ...note, file: path, parked: false })
    setTarget(note.on)
    return true
  }
  // The file of the lines is a renamed one now: the field goes with it. When
  // the rename ends, the field goes back to the file that has the lines.
  React.useLayoutEffect(() => {
    if (note === null) return
    const path = at(note.on.file)
    if (path !== note.file) held.move(path)
  }, [note, at, held])
  // The list that the field was placed in: a new one, or the review that
  // opens again, brings it back, unless the owner asked for another file.
  const placedIn = React.useRef<string | null>(null)
  React.useLayoutEffect(() => {
    if (panel.reading || scroller === null) return
    const isNew = placedIn.current !== scope
    placedIn.current = scope
    if (note === null) return
    if (isNew) {
      const other = file !== undefined && at(file) !== at(note.file)
      if (held.words().trim() === "") held.set(null)
      // oxlint-disable-next-line react/set-state-in-effect -- the lines go to the file box once for each new list, after the boxes stand
      else if (other || !bringBack()) held.park()
      return
    }
    if (note.parked) return
    if (!notedRows || !notedShows || (noted && !isOpen(noted))) held.park()
  })

  // --- The keys (spec 3.8) ----------------------------------------------------
  const field = React.useRef<HTMLInputElement>(null)
  const intoTree = React.useRef<(() => void) | null>(null)
  const toggleRail = (pointer: boolean) => {
    root.current?.toggleAttribute("data-slides", pointer)
    // A closed rail takes no focus.
    if (
      railOpen &&
      field.current?.closest("nav")?.contains(document.activeElement)
    )
      toDiffs()
    setRailPick(!railOpen)
  }
  const step = (by: 1 | -1) => {
    if (current === null) return
    const next = stepFile({
      order: all,
      shown: order,
      folded: shut,
      from: current,
      by,
    })
    if (next !== null) goTo(next)
  }
  const drawer = railOpen && !beside
  /** Runs the command of a key. False for a key of another part. */
  const run = (key: string): boolean => {
    // The shell closes the review itself, after its own layers.
    if (isKey(key, "escape")) {
      if (drawer) closeDrawer()
      else if (dockOpen) setDockOpen(false)
      else return false
      return true
    }
    if (empty || panel.reading) return false
    const file = order.find(({ path }) => path === current)
    if (isKey(key, "review-next-file")) step(1)
    else if (isKey(key, "review-previous-file")) step(-1)
    else if (isKey(key, "review-rail")) toggleRail(false)
    else if (isKey(key, "review-filter")) {
      root.current?.removeAttribute("data-slides")
      // A closed rail is inert, so it opens before it takes the focus.
      if (!railOpen) flushSync(() => setRailPick(true))
      field.current?.focus({ preventScroll: true })
      field.current?.select()
    } else if (isKey(key, "review-viewed")) {
      if (file === undefined) return true
      const on = !viewed.has(file.path)
      if (!on || takesMark(file.path, reads.get(file.path)))
        markFile(file.path, on, null)
    } else if (isKey(key, "review-fold")) {
      if (file !== undefined) foldFile(file.path, !isOpen(file), null)
    } else return false
    return true
  }
  const onKey = React.useEffectEvent((event: KeyboardEvent) => {
    const key = shortcutKey(event)
    if (key !== null && run(key)) event.preventDefault()
  })
  React.useEffect(() => {
    // The shell listens on the window, so the review takes a key first.
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [])

  // --- The focus --------------------------------------------------------------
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
      // In the render: an effect of the rail runs before this box has its ref.
      style={{ "--rail-width": `${railWidth}px` } as React.CSSProperties}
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
                onToggle: toggleRail,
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
        sum={panel.reading || empty ? null : sumOf(panel, paired)}
        seen={
          panel.reading || empty
            ? null
            : { viewed: viewed.size, files: all.length + paired.more }
        }
        noSplit={fits ? undefined : `Side by side needs ${SPLIT_FROM}px`}
        wrap={wrap}
        onWrap={setWrapPick}
        onRefresh={refresh}
        pullRequest={pullRequest}
      />
      <Announce scope={scope} files={kept} count={all.length} />
      <span role="status" className="sr-only">
        {said}
      </span>
      <div className="relative min-h-0 flex-1">
        <Rail
          open={railOpen}
          beside={beside}
          width={railWidth}
          room={width - 400}
          root={root}
          onWidth={setRailWidth}
        >
          {(!panel.reading || failure === null) && (
            <RailFilter
              field={field}
              filter={filter}
              onFilter={setFilter}
              hides={hides}
              onHide={setHides}
              onEnter={() => {
                // The files of the last letters can still be on their way.
                const [hit] = shownFiles(all, { filter, hidden })
                if (hit === undefined) return
                go(hit.path)
                toDiffs()
              }}
              onDown={() => intoTree.current?.()}
              onLeave={() => {
                setFilter("")
                if (drawer) closeDrawer()
                else toDiffs()
              }}
            />
          )}
          {panel.reading ? (
            failure === null && <RailSkeleton />
          ) : (
            <RailTree
              key={scope}
              tree={tree}
              more={paired.more}
              current={current}
              updated={updated}
              viewed={viewed}
              filtered={words.trim() !== ""}
              empty={none?.rail ?? null}
              entry={intoTree}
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
            <div className={empty || none !== null ? "h-full" : undefined}>
              {panel.reading ? (
                failure === null && <FilesSkeleton />
              ) : empty ? (
                <p className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
                  {panel.empty}
                </p>
              ) : none !== null ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
                  <p className="max-w-full wrap-anywhere">{none.page}</p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (none.act === "clear") setFilter("")
                      else setHides(false)
                      // The button goes away with its press.
                      toDiffs()
                    }}
                  >
                    {none.act === "clear"
                      ? "Clear the filter"
                      : "Show the viewed files"}
                  </Button>
                </div>
              ) : (
                <KeepLine all={all} order={order} reads={reads} hold={hold}>
                  {order.map((one, index) => (
                    <FileBox
                      key={`${view} ${one.path}`}
                      file={one}
                      bothPaths={hasRoom(one, paneWidth)}
                      read={reads.get(one.path)}
                      open={isOpen(one)}
                      offers={offers(one)}
                      updated={updated.has(one.path)}
                      viewed={viewed.has(one.path)}
                      press={
                        pressed?.path === one.path &&
                        pressed.viewed === viewed.has(one.path)
                          ? pressed.press
                          : null
                      }
                      last={index === order.length - 1}
                      layout={layout}
                      wrap={wrap}
                      scroller={scroller}
                      onBox={onBox}
                      onFold={onFold}
                      onMark={onMark}
                      onAgain={onAgain}
                      onOpen={onOpen}
                      onNoted={onNoted}
                      held={held}
                      target={
                        target !== null && at(target.file) === one.path
                          ? target
                          : null
                      }
                      onTargetDone={onTargetDone}
                      onSheet={onSheet}
                    />
                  ))}
                  <End left={all.length - viewed.size} more={paired.more} />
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
      <ReviewFoot>
        {note?.parked === true && (
          <WaitingNote
            threadId={threadId}
            note={note}
            words={held.words()}
            onShow={
              notedRows
                ? () => {
                    // The button goes. The field takes the focus when it can.
                    toDiffs()
                    reveal(at(note.file))
                    bringBack()
                  }
                : null
            }
            onDone={() => {
              held.set(null)
              toDiffs()
            }}
          />
        )}
        <ReviewDock
          threadId={threadId}
          open={dockOpen}
          onOpen={setDockOpen}
          width={width}
          phone={phone}
          rest={scroller}
          onThread={onClose}
        />
      </ReviewFoot>
    </div>
  )
}

/** The room after the last file: how much is left. */
function End({ left, more }: { left: number; more: number }) {
  const unlisted =
    more === 0
      ? ""
      : `${more} more ${more === 1 ? "file is" : "files are"} not listed`
  return (
    <p className="flex h-24 flex-col items-center justify-center gap-1 px-4 text-center text-xs text-muted-foreground num">
      <span>
        {left > 0
          ? `${left} ${left === 1 ? "file" : "files"} left to view`
          : more > 0
            ? "Every listed file is viewed"
            : "Every file is viewed"}
      </span>
      {unlisted !== "" && <span>{unlisted}</span>}
    </p>
  )
}

/** Why no file shows, and the way back. */
function noneOf(
  files: readonly ChangedFile[],
  filter: string,
  viewed: ReadonlySet<string>,
): { rail: string; page: string; act: "clear" | "show" } {
  if (filter.trim() === "")
    return {
      rail: "Every file is viewed.",
      page: "Every file is viewed.",
      act: "show",
    }
  if (shownFiles(files, { filter }).some(({ path }) => viewed.has(path)))
    return {
      rail: "Each match is viewed.",
      page: `Each file that matches “${filter.trim()}” is viewed.`,
      act: "show",
    }
  return {
    rail: "No file matches.",
    page: `No file matches “${filter.trim()}”.`,
    act: "clear",
  }
}

/** Whether both paths of a renamed file fit in its header. */
function hasRoom({ path, from }: ReviewFile, width: number): boolean {
  const letters = path.length + (from?.length ?? 0) + 4
  return width >= PATHS_BESIDE + letters * PATH_LETTER
}

function sumOf(
  panel: Extract<ChangesPanel, { reading: false }>,
  { files, more }: { files: readonly ReviewFile[]; more: number },
) {
  let added = 0
  let removed = 0
  for (const file of files) {
    added += file.added
    removed += file.removed
  }
  return {
    files: files.length,
    more,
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
  count,
}: {
  scope: string
  /** The list. Each new one says its count. */
  files: readonly ChangedFile[]
  /** The files that show: a renamed file is one. */
  count: number
}) {
  const [last, setLast] = React.useState({ scope, files, text: "" })
  if (last.scope !== scope || last.files !== files) {
    setLast({
      scope,
      files,
      text:
        last.scope !== scope || last.files.length === 0
          ? ""
          : `${count} ${count === 1 ? "file" : "files"} changed`,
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
  }, [width])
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
