// The review of the changes of a thread (review screen spec 3.2, layout 1):
// a header, a rail with the files as a tree, and each file in one scroll.
// This file puts the parts together and holds what they share. The parts:
//
// - `header.tsx`: the header.
// - `rail.tsx` and `rail-filter.tsx`: the tree of the files, and its filter.
// - `file-box.tsx` and `file-states.tsx`: a file, and what stands for a diff.
// - `use-review-reads.ts` and `read-queue.ts`: the diffs, and their order.
// - `use-renames.ts`: the two rows of a renamed file as one.
// - `use-noted-file.ts`: the file of the open field stays while the owner
//   writes, through a rename, a commit and a revert.
// - `use-live-reads.ts`: what makes the diffs read again.
// - `use-updated.ts`: how long the "Updated" mark of a file stays.
// - `use-review-scroll.ts`: the file at the top, and the place that stays.
// - `keep-line.tsx`: the line at the top stays when the files change.
// - `use-folds.ts`: which files are open.
// - `use-viewed.ts`: which files the owner saw.
// - `skeleton.tsx`: the shape before the data.
// - `waiting-note.tsx`: the words of a note whose field has no place.
// - `phone.tsx`: the list and the file screen of a phone, in place of the
//   header and the rail.
// - `dock.tsx`: the notes and the message, as the last part of the column.
import { knownAnchor } from "@jrnxf/tiller/chat/protocol"
import * as React from "react"
import { flushSync } from "react-dom"

import { ReviewDock, ReviewFoot, useSendKey } from "./dock"
import { FileBox } from "./file-box"
import { ReviewHeader } from "./header"
import { KeepLine } from "./keep-line"
import {
  FileBar,
  FileHeader,
  GoneFile,
  ListHeader,
  ListRows,
  ListSkeleton,
  ListTop,
  PhoneFileSkeleton,
  rowOf,
} from "./phone"
import { RailTree } from "./rail"
import { RailFilter } from "./rail-filter"
import { FilesSkeleton, RailSkeleton } from "./skeleton"
import { holdPlace, type Press, useFolds } from "./use-folds"
import { type Turns, useLiveReads } from "./use-live-reads"
import { useNotedFile } from "./use-noted-file"
import { useRenames } from "./use-renames"
import { useReviewReads } from "./use-review-reads"
import { useReviewScroll } from "./use-review-scroll"
import { useUpdatedMarks } from "./use-updated"
import { takesMark, useViewed } from "./use-viewed"
import { WaitingNote } from "./waiting-note"
import {
  keepFiles,
  maybeRenamed,
  type ReviewFile,
  reviewOrder,
  reviewTree,
  shownFiles,
  stepFile,
  keepBoxes,
  readsOfBoxes,
  type FileBoxes,
} from "@/api/review"
import { useDiffLayout } from "@/components/notes/diff-layout"
import { reviewPlaceOf } from "@/components/notes/note-list"
import { openNotesOf } from "@/components/notes/open-note"
import { useComposerDock } from "@/components/thread/composer-dock"
import { useThreadActions } from "@/components/thread/thread-actions"
import { useThreadView } from "@/components/thread/thread-context"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { WidthEdge } from "@/components/width-edge"
import { useIsPhone } from "@/hooks/use-media-query"
import { OpenPathContext } from "@/lib/editor"
import { isKey } from "@/lib/keys"
import {
  drawerNow,
  expandDrawer,
  focusBeforeFull,
  inDrawer,
  isPointer,
  keysGoTo,
  useDrawer,
} from "@/lib/review-drawer"
import { setReviewFocus } from "@/lib/review-entry"
import { shortcutKey } from "@/lib/shortcut"
import { clampWidth, readWidth, type Side, writeWidth } from "@/lib/side-width"
import { cn } from "@/lib/utils"

import type {
  ChangedFile,
  ChangesPanel,
  ChangesView,
} from "@jrnxf/tiller/chat/client"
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

/** The time after a file came to the screen in which "Viewed" waits. */
const FRESH_MS = 400

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)

const NO_FILES: readonly ChangedFile[] = []
const NO_BOXES: FileBoxes = new Map()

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
  /** Phone: opens a file over the list, and goes back to the list. */
  onEnter: (search: ReviewSearch) => void
  onLeave: () => void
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
  onEnter,
  onLeave,
  onClose,
}: ReviewScreenProps) {
  const root = React.useRef<HTMLDivElement>(null)
  const wide = useDrawer((drawer) => drawer.wide)
  const full = useDrawer((drawer) => drawer.full)
  const [width, measure] = useWidth(root, wide)
  const [scroller, setScroller] = React.useState<HTMLElement | null>(null)

  // --- The list ---------------------------------------------------------------
  const view = panel.reading ? "branch" : panel.view
  const scope = `${machine} ${threadId} ${view}`
  /** The toast that takes the last mark of this view off. */
  const undo = `review-viewed ${scope}`
  /** The toast that says which marks did not hold. */
  const lost = `review-lost ${scope}`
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
  const { at, reads, claims } = paired
  const maybe = React.useMemo(
    () => maybeRenamed({ files: kept, more: listedMore }),
    [kept, listedMore],
  )

  // --- The open field ---------------------------------------------------------
  // `held` has the words of a new note above the files: each file can go.
  const held = openNotesOf(threadId)
  const note = React.useSyncExternalStore(held.subscribe, held.read)
  // The agent can make a branch while the owner types, and the review then
  // goes to the other view by itself. The boxes stay, and the field with them.
  const thread = `${machine} ${threadId}`
  const [boxes, setBoxes] = React.useState({ scope, thread, era: 0 })
  let { era } = boxes
  if (boxes.scope !== scope) {
    const stays =
      note !== null && !note.parked && !panel.reading && boxes.thread === thread
    if (!stays) era += 1
    setBoxes({ scope, thread, era })
  }
  // A renamed file has its new path here before the diff of that path comes.
  const phone = useIsPhone()
  const { file } = search
  /** The file at the top of the view. */
  const [top, setTop] = React.useState<string | null>(null)
  const written = note === null || note.parked ? null : note.file
  const [shownIn, setShownIn] = React.useState({ era, boxes: NO_BOXES })
  const boxed = keepBoxes(shownIn.era === era ? shownIn.boxes : NO_BOXES, {
    files: paired.files,
    at,
    mine: written ?? (phone ? (file ?? null) : top),
    reads,
  })
  if (shownIn.era !== era || shownIn.boxes !== boxed)
    setShownIn({ era, boxes: boxed })
  const steady = React.useMemo(() => readsOfBoxes(reads, boxed), [reads, boxed])
  const {
    noted,
    notedAt,
    left: lingers,
    notedRead,
    notedRows,
    notedOver,
  } = useNotedFile({
    era,
    note,
    files: paired.files,
    at,
    reads: steady,
  })

  /** The reads as the page draws them: also the last rows under the field. */
  const drawn = React.useMemo(
    () =>
      noted === null || notedRead === steady.get(noted.path)
        ? steady
        : new Map(steady).set(noted.path, notedRead),
    [noted, notedRead, steady],
  )

  /** The files of the list. */
  const listing = React.useMemo(
    () => reviewOrder(reviewTree(paired.files)),
    [paired.files],
  )
  /** The files on the page: also the one that stays for the open field. */
  const all = React.useMemo(
    () =>
      lingers && noted
        ? reviewOrder(reviewTree([...paired.files, noted]))
        : listing,
    [lingers, noted, paired.files, listing],
  )
  const empty = !panel.reading && all.length === 0

  // --- The phone (spec 3.9) ---------------------------------------------------
  // With no file in the address it shows the list, and else that file alone.
  // The open field went to another file: the screen shows that one at once,
  // before the address has it.
  const [led, setLed] = React.useState<{ file: string; path: string }>()
  if (led !== undefined && led.file !== file) setLed(undefined)
  const goesTo = at(
    led !== undefined && led.file === file ? led.path : (file ?? ""),
  )
  const page =
    phone && file !== undefined
      ? lingers &&
        note !== null &&
        notedAt !== null &&
        (goesTo === at(note.on.file) || goesTo === at(note.file))
        ? notedAt
        : goesTo
      : null
  const onList = phone && page === null
  const alone = React.useMemo(
    () => all.filter(({ path }) => path === page),
    [all, page],
  )
  const [lister, setLister] = React.useState<HTMLElement | null>(null)
  /** The part that takes the keys. */
  const rest = onList ? lister : scroller

  // --- The rail ---------------------------------------------------------------
  const [railPick, setRailPick] = React.useState<boolean | null>(null)
  const beside = width >= RAIL_BESIDE
  /** No list came, and the last read failed: the rail has nothing to show. */
  const unread = panel.reading && failure !== null
  const railOpen =
    !phone && !empty && !unread && (railPick ?? width >= RAIL_FROM)
  const [railWidth, setRailWidth] = React.useState(() => readWidth(RAIL))
  const paneWidth = width - (railOpen && beside ? railWidth : 0)

  // --- The rows ---------------------------------------------------------------
  const [chosen] = useDiffLayout()
  const fits = paneWidth >= SPLIT_FROM
  const layout = chosen === "split" && fits && !phone ? "split" : "unified"
  const [wrapPick, setWrapPick] = React.useState<boolean | null>(null)
  const wrap = wrapPick ?? (phone || layout === "split")

  // --- The marks and the folds ------------------------------------------------
  const [said, setSaid] = React.useState("")
  const { viewed, checks, mark } = useViewed({
    scope,
    threadId,
    view,
    files: listing,
    list: panel.reading || failure !== null ? null : panel.list,
    reads,
    onLost: (paths) => {
      toast.close(undo)
      const [path = ""] = paths
      const one = paths.length === 1
      const title = one ? "Not viewed" : `${paths.length} files are not viewed`
      const description = one
        ? `The diff of ${nameOf(path)} did not load.`
        : "Their diffs did not load."
      // On a phone the sheet of a note has the place of the toast.
      const writing = held.read()
      if (phone && writing !== null && !writing.parked)
        setSaid(`${title}. ${description}`)
      else toast.add({ id: lost, title, description, timeout: 8_000 })
    },
  })
  const folds = useFolds(`${thread} ${era}`, listing, steady, viewed, boxed)
  const { offers } = folds
  // A press on a file of the phone asks for its diff, so nothing folds there.
  const isOpen = (one: ReviewFile) =>
    phone ? one.path === page : (lingers && one === noted) || folds.isOpen(one)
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

  /** The files in the scroll: on a phone, only the open one. */
  const pages = phone ? alone : order

  // --- The scroll -------------------------------------------------------------
  const openNote = React.useCallback(() => {
    const note = held.read()
    return note === null || note.parked ? null : note
  }, [held])
  const {
    current,
    jump,
    toStart,
    hold,
    holdShape,
    place: placeBox,
    boxOf,
  } = useReviewScroll({
    scroller,
    order: pages,
    at,
    noted: openNote,
    filtered: !phone && words.trim() !== "",
    sticks: !phone,
    landed: land,
    current: top,
    setCurrent: setTop,
  })
  useUpdatedMarks({ updated, current: phone ? page : current, onSeen })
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
  const asks = useDrawer((drawer) => drawer.asks)
  const answered = React.useRef(asks)
  const goal = file === undefined ? undefined : at(file)
  const lists = all.some(({ path }) => path === goal)
  const shows = pages.some(({ path }) => path === goal)
  React.useLayoutEffect(() => {
    // A page that opens again shows its kept list, then reads, then has the
    // new list. The reading takes the place away, so the next list answers.
    if (panel.reading || (phone && file === undefined)) asked.current = null
    if (answered.current !== asks) asked.current = null
    answered.current = asks
    if (file === undefined || panel.reading || scroller === null) return
    if (asked.current === `${view} ${file}`) return
    // The filter hides it, or just found it: its box comes later.
    if (lists && !shows) return
    // The first list answers it. A file that comes into the list later must
    // not move the page under the owner.
    asked.current = `${view} ${file}`
    jump(at(file))
  }, [file, view, jump, at, panel.reading, scroller, lists, shows, phone, asks])
  // The open file of the phone is a renamed one now. The address takes the
  // new path, so the screen stays on that file when the rename ends.
  React.useLayoutEffect(() => {
    if (page === null || file === undefined || page === file) return
    asked.current = `${view} ${page}`
    onMove({ changes: view, file: page })
    // A rename that ended is no news of a rename.
    if (led !== undefined) return
    // oxlint-disable-next-line react/set-state-in-effect -- the answer of the runner renames the open file, and a screen reader hears it once
    setSaid(`${nameOf(file)} is renamed to ${nameOf(page)}`)
  }, [page, file, led, view, onMove])
  const toDiffs = React.useCallback(
    () => rest?.focus({ preventScroll: true }),
    [rest],
  )
  // The rail over the files takes the focus with it when it closes, so the
  // diffs get it: the arrow keys scroll them at once.
  const closeRail = React.useCallback(() => {
    setRailPick(false)
    toDiffs()
  }, [toDiffs])
  /** The file of a waiting note that the phone opens, until its rows come. */
  const coming = React.useRef<string | null>(null)
  const goTo = React.useCallback(
    (path: string) => {
      if (phone) {
        coming.current = null
        const to = { changes: view, file: path }
        // The same file goes back to its start. Another one gets its box after
        // the address, and the effect above jumps to it.
        if (page === null) onEnter(to)
        else if (!jump(path)) onMove(to)
        const n = all.findIndex((one) => one.path === path) + 1
        setSaid(`${nameOf(path)}, ${n} of ${all.length}`)
        return
      }
      // A file that the filter just found has no box yet: the effect above
      // goes to it when it has.
      asked.current = jump(path) ? `${view} ${path}` : null
      onMove({ changes: view, file: path })
    },
    [phone, page, all, view, jump, onMove, onEnter],
  )
  const go = React.useCallback(
    (path: string) => {
      goTo(path)
      if (!beside && !phone) closeRail()
    },
    [goTo, beside, phone, closeRail],
  )

  // --- A fold and a mark ------------------------------------------------------
  // The last press of the pointer. A key, an answer and a change of the agent
  // move nothing, so the press holds only for the state that it made.
  const [pressed, setPressed] = React.useState<{
    path: string
    viewed: boolean
    press: Press
  } | null>(null)
  const foldFile = (path: string, open: boolean, press: Press) => {
    // It is on the page only for the field.
    if (lingers && path === notedAt) {
      held.park()
      return
    }
    holdPlace(scroller, boxOf(path), () => {
      setPressed({ path, viewed: viewed.has(path), press })
      folds.fold(path, open)
    })
  }
  // On a phone the sheet of a note has the place of the toast.
  const onSheet = React.useCallback(() => {
    if (!phone) return
    toast.close(undo)
    toast.close(lost)
  }, [phone, undo, lost])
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
        data: { undo: true },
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
  React.useEffect(
    () => () => {
      toast.close(undo)
      toast.close(lost)
    },
    [undo, lost],
  )
  // A press on "Viewed" gives the thumb another file, or the list. The second
  // press of a double tap was meant for the file before, so it does nothing.
  const fresh = React.useRef(-Infinity)
  const isFresh = () => performance.now() - fresh.current < FRESH_MS
  React.useLayoutEffect(() => {
    if (page === null) return
    const start = () => {
      fresh.current = performance.now()
    }
    start()
    // The rows of a long file take time. The owner sees them from here on.
    const frame = requestAnimationFrame(start)
    return () => cancelAnimationFrame(frame)
  }, [page])
  /**
   * "Viewed" on a phone goes on to the next file that is not viewed, from the
   * end to the start again, and to the list when none is left.
   */
  const markPage = (on: boolean) => {
    if (page === null || isFresh()) return
    markFile(page, on, null)
    if (!on) return
    const from = all.findIndex(({ path }) => path === page)
    const next = shownFiles([...all.slice(from + 1), ...all.slice(0, from)], {
      filter: words,
      hidden: viewed,
    }).at(0)
    if (next !== undefined) goTo(next.path)
    else {
      fresh.current = performance.now()
      onLeave()
    }
  }
  // The box of a file draws only when its own values change, so these two
  // stay the same functions.
  const latest = React.useRef({ foldFile, markFile, goTo, go, isFresh })
  React.useLayoutEffect(() => {
    latest.current = { foldFile, markFile, goTo, go, isFresh }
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

  const onRow = React.useCallback((path: string) => {
    if (!latest.current.isFresh()) latest.current.go(path)
  }, [])

  // --- The notes --------------------------------------------------------------
  const composer = useComposerDock()
  const changes = useThreadView()?.log.state?.changes
  const [dockOpen, setDockOpen] = React.useState(false)
  useSendKey(composer)
  // Beside the chat, the composer of the chat has the notes and the message.
  // The review has it while it covers the chat.
  const docks = phone || full
  const message = useThreadActions()?.field
  const [wasFull, setWasFull] = React.useState(full)
  if (wasFull !== full) {
    setWasFull(full)
    // An owner who writes goes on in the field, at its other place.
    if (!phone)
      setDockOpen(full && Boolean(composer?.host.contains(focusBeforeFull())))
  }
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
    // The open composer of a phone covers the lines.
    if (phone) setDockOpen(false)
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
      if (onList) onEnter(place)
      else onMove(place)
    }
    setTarget(on)
  }
  React.useEffect(() => composer?.onShow(showNote))

  // --- The place of the open field --------------------------------------------
  /** The filter and "Hide viewed" leave its file on the page. */
  const notedShows = Boolean(
    noted && (phone ? noted.path === page : order.includes(noted)),
  )
  /** Opens the field at its lines again. False before its box is here. */
  const bringBack = () => {
    if (note === null || !notedRows) return false
    const path = notedAt ?? note.file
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
    if (note === null || notedAt === null || notedAt === note.file) return
    const path = notedAt
    held.move(path)
    // The owner did not fold it, so a file that starts folded opens.
    if (!note.parked && noted && !folds.isOpen(noted)) folds.fold(path, true)
    // A phone shows one file, so the screen goes back with the open field.
    if (!note.parked && noted && file !== undefined && page === note.file)
      // oxlint-disable-next-line react/set-state-in-effect -- the screen follows the field in one frame, so the field keeps the keys
      setLed({ file, path })
  }, [note, noted, notedAt, folds, held, page, file])
  // The list that the field was placed in: a new one, or the review that
  // opens again, brings it back, unless the owner asked for another file.
  const placedIn = React.useRef<number | null>(null)
  React.useLayoutEffect(() => {
    if (panel.reading || scroller === null) return
    const isNew = placedIn.current !== era
    placedIn.current = era
    if (note === null) return
    // "Continue" opened the file on a phone, and its rows are here now.
    if (coming.current !== null && page === at(coming.current)) {
      // oxlint-disable-next-line react/set-state-in-effect -- the lines go to the file box once for each new list or screen, after the boxes stand
      if (note.parked ? bringBack() : notedRows) {
        coming.current = null
        if (!note.parked) setTarget(note.on)
      } else if (!noted || notedRead !== undefined) held.park()
      return
    }
    if (isNew) {
      const other = file !== undefined && at(file) !== notedAt
      if (held.words().trim() === "") held.set(null)
      else if (other || !bringBack()) held.park()
      return
    }
    if (note.parked) return
    // The field moved with this draw. The next draw knows its place.
    if (notedAt !== note.file) return
    // The screen goes to its file now, or an effect of this draw moved it.
    if (page !== null && coming.current === notedAt) return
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
  /** The next or the previous file that shows. */
  const neighbour = (by: 1 | -1): string | null => {
    const from = phone ? page : current
    if (from === null) return null
    return stepFile({
      // The open file of a phone can leave the list. It keeps its place in
      // the order, so the steps go on from there.
      order:
        phone && alone.length === 0
          ? reviewOrder(reviewTree([...all, unlisted(from)]))
          : all,
      shown: order,
      folded: phone ? undefined : shut,
      from,
      by,
    })
  }
  const step = (by: 1 | -1) => {
    const next = neighbour(by)
    if (next !== null) goTo(next)
  }
  /**
   * The path by which the open note names a file. In the step of a rename it is
   * the old path, and the field stays on the page. A new file at that path does
   * not get the field.
   */
  const noteAtOf = (path: string) => {
    if (note === null || notedAt === null) return path
    if (path === notedAt) return note.file
    return path === note.file ? null : path
  }
  /** The rows that show are those of the file now, and they are all here. */
  const canMark = (path: string) =>
    drawn.get(path) === reads.get(path) && takesMark(path, reads.get(path))
  const markable =
    page !== null && alone.length > 0 && (viewed.has(page) || canMark(page))
  /** The keys of a phone with a keyboard: it has no rail and no fold. */
  const runPhone = (key: string): boolean => {
    if (isKey(key, "review-next-file")) step(1)
    else if (isKey(key, "review-previous-file")) step(-1)
    else if (isKey(key, "review-filter") && onList) field.current?.focus()
    else if (isKey(key, "review-viewed") && page !== null) {
      if (markable) markPage(!viewed.has(page))
    } else return false
    return true
  }
  const railOver = railOpen && !beside
  /** Runs the command of a key. False for a key of another part. */
  const run = (key: string): boolean => {
    // The shell closes the review itself, after its own layers.
    if (isKey(key, "escape")) {
      if (railOver) closeRail()
      else if (dockOpen) setDockOpen(false)
      else if (page !== null) onLeave()
      else return false
      return true
    }
    if (empty || panel.reading) return false
    if (phone) return runPhone(key)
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
      if (!on || canMark(file.path)) markFile(file.path, on, null)
    } else if (isKey(key, "review-fold")) {
      if (file !== undefined) foldFile(file.path, !isOpen(file), null)
    } else return false
    return true
  }
  const onKey = React.useEffectEvent((event: KeyboardEvent) => {
    // The chat beside the review has them.
    if (keysGoTo() === "chat") return
    const key = shortcutKey(event)
    if (key !== null && run(key)) event.preventDefault()
  })
  React.useEffect(() => {
    // The shell listens on the window, so the review takes a key first.
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [])

  // --- The focus --------------------------------------------------------------
  // The file that the phone showed last: the focus goes back to its row.
  const left = React.useRef<string | null>(null)
  React.useEffect(() => {
    if (page !== null) left.current = page
  }, [page])
  React.useEffect(() => {
    if (rest === null) return
    // The focus that comes with the screen shows no ring. A Tab does.
    const onFocus = (event: FocusEvent) => {
      const from = event.relatedTarget as Node | null
      rest.toggleAttribute(
        "data-ring",
        from !== null && root.current?.contains(from) === true,
      )
    }
    rest.addEventListener("focus", onFocus)
    setReviewFocus(rest)
    const row =
      onList && left.current !== null ? rowOf(rest, left.current) : null
    row?.scrollIntoView({ block: "nearest" })
    ;(row ?? rest).focus({ preventScroll: true })
    return () => {
      rest.removeEventListener("focus", onFocus)
      setReviewFocus(null)
    }
  }, [rest, onList])
  // The review covers the app, or gives it back. The composer takes the focus
  // along to its other place. Another part of the app that had the focus is
  // out of reach now, so the diffs get it.
  const covered = React.useRef(full)
  React.useLayoutEffect(() => {
    if (covered.current === full) return
    covered.current = full
    if (phone) return
    const from = focusBeforeFull()
    if (composer?.host.contains(from))
      // After each effect of this commit: a dock that mounts can move the
      // composer once more, and a move drops the focus.
      queueMicrotask(() => message?.current?.focus({ preventScroll: true }))
    else if (full && !inDrawer(from)) toDiffs()
  }, [full, phone, composer, message, toDiffs])
  const openPath = React.useContext(OpenPathContext)
  const onOpen = React.useMemo(
    () =>
      openPath === null
        ? null
        : (path: string) => openPath({ path, base: "top" }),
    [openPath],
  )

  const views =
    panel.reading || panel.views.length < 2
      ? null
      : {
          view: panel.view,
          base: panel.base ?? "",
          onPick: (next: ChangesView) => {
            asked.current = null
            toStart()
            lister?.scrollTo({ top: 0, behavior: "instant" })
            onMove({ changes: next })
          },
        }
  const sum =
    panel.reading || listing.length === 0 ? null : sumOf(panel, paired)
  const count = listing.length + paired.more
  const waits = panel.reading && failure === null
  const seen = sum === null ? null : { viewed: viewed.size, files: count }
  const filterRow = (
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
      onDown={() => {
        if (phone) lister?.querySelector<HTMLElement>("[data-path]")?.focus()
        else intoTree.current?.()
      }}
      onLeave={() => {
        setFilter("")
        if (railOver) closeRail()
        else toDiffs()
      }}
      touch={phone}
    />
  )
  const noFiles = empty ? (
    <p className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
      {panel.reading ? null : panel.empty}
    </p>
  ) : none === null ? null : (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
      <p className="max-w-full wrap-anywhere">{none.page}</p>
      <Button
        variant="outline"
        size={phone ? "touch" : "sm"}
        onClick={() => {
          if (none.act === "clear") setFilter("")
          else setHides(false)
          // The button goes away with its press.
          toDiffs()
        }}
      >
        {none.act === "clear" ? "Clear the filter" : "Show the viewed files"}
      </Button>
    </div>
  )
  // The bar goes while the owner writes: the keyboard needs its room.
  const bar = page !== null && !dockOpen
  const goneFile = page !== null && !panel.reading && alone.length === 0
  const fills = goneFile || (!phone && noFiles !== null)
  // The rows went, and the field of a note with them. The screen keeps the
  // focus.
  React.useEffect(() => {
    if (goneFile && document.activeElement === document.body) toDiffs()
  }, [goneFile, toDiffs])
  // The note is added or dropped, and its file or its old rows go with the
  // field.
  const goesAfter = lingers || notedOver !== null
  React.useEffect(() => {
    if (!goesAfter) return
    return () => {
      if (document.activeElement === document.body) toDiffs()
    }
  }, [goesAfter, toDiffs])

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
      {!phone ? (
        <ReviewHeader
          title={title}
          rail={
            empty || unread ? null : { open: railOpen, onToggle: toggleRail }
          }
          views={views}
          sum={sum}
          seen={seen}
          noSplit={fits ? undefined : `Side by side needs ${SPLIT_FROM}px`}
          wrap={wrap}
          onWrap={setWrapPick}
          onRefresh={refresh}
          pullRequest={pullRequest}
        />
      ) : page === null ? (
        <ListHeader
          seen={seen}
          waits={waits}
          onBack={onClose}
          onRefresh={refresh}
        />
      ) : (
        <FileHeader
          path={page}
          place={
            panel.reading
              ? null
              : !listing.some(({ path }) => path === page)
                ? ""
                : `${all.findIndex(({ path }) => path === page) + 1} of ${count}`
          }
          waits={waits}
          updated={updated.has(page)}
          wrap={wrap}
          onWrap={setWrapPick}
          onBack={onLeave}
        />
      )}
      <Announce
        scope={scope}
        files={kept}
        count={panel.reading ? null : listing.length}
      />
      <span role="status" className="sr-only">
        {said}
      </span>
      <div className="relative min-h-0 flex-1">
        {!phone && (
          <Rail
            open={railOpen}
            beside={beside}
            width={railWidth}
            room={width - 400}
            root={root}
            onWidth={setRailWidth}
          >
            {!unread && filterRow}
            {panel.reading ? (
              !unread && <RailSkeleton />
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
        )}
        <div
          className={cn(
            "relative flex h-full flex-col",
            railOpen && beside && "ml-(--rail-width)",
          )}
        >
          {!onList && failure}
          <div
            ref={setScroller}
            inert={onList}
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the scroll box takes the focus when the review opens, so the arrow keys scroll it
            tabIndex={0}
            role="group"
            aria-label="Diffs"
            aria-busy={panel.reading || undefined}
            data-slot="review-files"
            className={cn(
              "peer relative min-h-0 flex-1 scrollbar-thin overflow-y-auto outline-none",
              panel.reading && "overflow-y-hidden",
              onList && "invisible",
            )}
          >
            {/* One box for each state: the scroll watches its size. */}
            <div className={fills ? "h-full" : undefined}>
              {panel.reading ? (
                failure === null &&
                (phone ? <PhoneFileSkeleton /> : <FilesSkeleton />)
              ) : goneFile ? (
                <GoneFile path={page} more={paired.more > 0} onList={onLeave} />
              ) : !phone && noFiles !== null ? (
                noFiles
              ) : (
                <KeepLine
                  all={all}
                  order={pages}
                  reads={drawn}
                  hold={hold}
                  shape={`${wide} ${layout} ${wrap} ${paneWidth}`}
                  holdShape={holdShape}
                >
                  {pages.map((one, index) => (
                    <FileBox
                      key={`${era} ${boxed.get(one.path)?.id ?? one.path}`}
                      file={one}
                      alone={phone}
                      bothPaths={hasRoom(one, paneWidth)}
                      read={drawn.get(one.path)}
                      over={one === noted ? notedOver : null}
                      unlisted={lingers && one === noted && paired.more > 0}
                      open={isOpen(one)}
                      offers={!phone && offers(one)}
                      updated={updated.has(one.path)}
                      viewed={viewed.has(one.path)}
                      markable={canMark(one.path)}
                      press={
                        pressed?.path === one.path &&
                        pressed.viewed === viewed.has(one.path)
                          ? pressed.press
                          : null
                      }
                      last={!phone && index === order.length - 1}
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
                      noteAt={noteAtOf(one.path)}
                      target={
                        target !== null && at(target.file) === one.path
                          ? target
                          : null
                      }
                      onTargetDone={onTargetDone}
                      onSheet={onSheet}
                    />
                  ))}
                  {!phone && listing.length > 0 && (
                    <End
                      left={listing.length - viewed.size}
                      more={paired.more}
                    />
                  )}
                </KeepLine>
              )}
            </div>
          </div>
          {/* The list stays under the open file, so it keeps its place, and
              its viewed marks stay checked. */}
          {phone && (
            <div
              inert={!onList}
              className={cn(
                "absolute inset-0 flex flex-col",
                !onList && "invisible",
              )}
            >
              {onList && failure}
              <div
                ref={setLister}
                // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the scroll box takes the focus when the review opens, so the arrow keys scroll it
                tabIndex={0}
                role="group"
                aria-label="Files"
                aria-busy={panel.reading || undefined}
                data-slot="review-list"
                className="peer flex min-h-0 flex-1 scrollbar-thin flex-col overflow-y-auto overscroll-contain outline-none"
              >
                {(!panel.reading || failure === null) && (
                  <ListTop
                    waits={waits}
                    views={views}
                    sum={sum}
                    pullRequest={pullRequest}
                  >
                    {!empty && filterRow}
                  </ListTop>
                )}
                {panel.reading ? (
                  failure === null && <ListSkeleton />
                ) : noFiles !== null ? (
                  <div className="min-h-48 flex-1">{noFiles}</div>
                ) : (
                  <ListRows
                    files={order}
                    more={paired.more}
                    updated={updated}
                    viewed={viewed}
                    onPick={onRow}
                  />
                )}
              </div>
              <span
                aria-hidden
                className="pointer-events-none absolute inset-0 hidden ring-2 ring-ring/50 ring-inset peer-data-ring:peer-focus-visible:block"
              />
            </div>
          )}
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
              // The list of a phone reads no diff, so its rows can still come.
              notedRows || (phone && noted && notedRead === undefined)
                ? () => {
                    // The button goes. The field takes the focus when it can.
                    toDiffs()
                    const path = notedAt ?? note.file
                    if (phone) {
                      if (page !== path) goTo(path)
                      if (page !== path || !bringBack()) coming.current = path
                      return
                    }
                    reveal(path)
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
        {docks && (
          <ReviewDock
            threadId={threadId}
            open={dockOpen}
            onOpen={setDockOpen}
            width={width}
            phone={phone}
            atEnd={!bar}
            rest={rest}
            onThread={() => {
              if (!phone && drawerNow().fits)
                expandDrawer(false, isPointer(window.event))
              else onClose()
            }}
          />
        )}
        {bar && (
          <FileBar
            path={page}
            viewed={viewed.has(page)}
            markable={markable}
            onPrevious={neighbour(-1) === null ? null : () => step(-1)}
            onNext={neighbour(1) === null ? null : () => step(1)}
            onMark={markPage}
          />
        )}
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

/** A file of the address that the list does not have. */
const unlisted = (path: string): ReviewFile => ({
  path,
  added: 0,
  removed: 0,
  isNew: false,
  isDeleted: false,
  binary: false,
  uncounted: true,
  uncommitted: false,
  unreadable: false,
  unsearchable: false,
  stagedRemoval: false,
})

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
  /** The files that show: a renamed file is one. Null with no list. */
  count: number | null
}) {
  const [last, setLast] = React.useState({ scope, files, text: "" })
  if (last.scope !== scope || last.files !== files) {
    setLast({
      scope,
      files,
      text:
        count === null || last.scope !== scope || last.files.length === 0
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
function useWidth(
  rootRef: React.RefObject<HTMLDivElement | null>,
  /** Another value gives the box another width in the same step. */
  wide: boolean,
) {
  const [width, setWidth] = React.useState(0)
  React.useLayoutEffect(() => {
    setWidth(rootRef.current?.clientWidth ?? 0)
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- another layout measures again, before its paint
  }, [rootRef, wide])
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
