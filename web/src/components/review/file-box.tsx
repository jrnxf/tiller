// One file of the review (review screen spec 3.2): a header that sticks, and
// the rows of its diff or the state that stands for them.
//
// The "Viewed" control (issue 06) goes at the end of the header, after "Open
// in editor".
import { ChevronDownIcon, CodeXmlIcon } from "lucide-react"
import * as React from "react"
import { flushSync } from "react-dom"

import { CutNote, FileFailure, FileNote, ShowDiff } from "./file-states"
import { Fading, FileFacts, HEAD, ICON_BUTTON } from "./parts"
import { LineBars } from "./skeleton"
import { moveTo } from "./use-review-scroll"
import { useSkipOutOfView } from "./use-skip-out-of-view"
import { commitOf, fileContent, isGenerated } from "@/api/review"
import { DiffRows } from "@/components/notes/diff-gutter"
import { cn } from "@/lib/utils"

import type { ChangedFile } from "@jrnxf/tiller/chat/client"
import type { DiffAnchor } from "@jrnxf/tiller/chat/protocol"

import type { FileContent, FileRead, ReviewFile } from "@/api/review"
import type { DiffPlace } from "@/components/notes/diff-anchor"
import type { DiffLayout } from "@/components/notes/diff-layout"
import type { OpenNotes } from "@/components/notes/open-note"

/** A taller box folds at once: a long slide is slow and costs layout. */
const SLIDE_MOST = 600

/** The lines of a pressed note stop this far under the top of the view. */
const TARGET_TOP = 160

export type FileBoxProps = {
  file: ReviewFile
  /** The header has room for both paths of a renamed file. */
  bothPaths: boolean
  read: FileRead
  open: boolean
  /** The file starts folded, so its closed box offers the diff. */
  offers: boolean
  /** The diff changed, and the owner has not looked at it yet. */
  updated: boolean
  layout: DiffLayout
  wrap: boolean
  scroller: HTMLElement | null
  /** Takes the box of the file, to watch its place. */
  onBox: (path: string, box: HTMLElement | null) => void
  onFold: (path: string, open: boolean) => void
  onAgain: (path: string) => void
  /** The last file takes the height of the view, so it reaches the top. */
  last: boolean
  /** Opens a path in the editor. Null where no editor can open it. */
  onOpen: ((path: string) => void) | null
  /** A note on the file was added. With `send`, the message goes too. */
  onNoted: (send: boolean) => void
  /** The one open field of the review. */
  held: OpenNotes
  /** The lines of a pressed note, once the rows are here. */
  target: DiffAnchor | null
  /** The lines show, or the owner went on before the rows came. */
  onTargetDone: () => void
}

/** Why a file starts folded, as a sentence. */
function foldedWord(file: ChangedFile): string {
  if (file.isDeleted) return "This file is deleted."
  if (isGenerated(file.path)) return "This file is generated."
  return "This diff is long."
}

/** The old path of a renamed file, before the new one. */
function OldPath({ from }: { from: string }) {
  return (
    <>
      <span
        className="min-w-0 shrink-[999] truncate font-mono text-xs text-muted-foreground"
        title={from}
      >
        {from}
      </span>
      <Arrow />
    </>
  )
}

function Arrow() {
  return (
    <>
      <span
        aria-hidden
        className="shrink-0 px-1.5 text-xs text-muted-foreground"
      >
        →
      </span>
      <span className="sr-only"> renamed to </span>
    </>
  )
}

/** Both paths in full, over the rows, where the header has no room. */
function MovedLine({ from, to }: { from: string; to: string }) {
  return (
    <p className="border-b px-4 py-2 font-mono text-xs wrap-anywhere text-muted-foreground">
      {from}
      <Arrow />
      <span className="text-foreground">{to}</span>
    </p>
  )
}

function FilePath({ file }: { file: ChangedFile }) {
  const cut = file.unreadable ? 0 : file.path.lastIndexOf("/") + 1
  return (
    <span className="flex min-w-0 font-mono text-xs" title={file.path}>
      {cut > 0 && (
        <span className="min-w-0 shrink-[999] truncate font-normal text-muted-foreground">
          {file.path.slice(0, cut)}
        </span>
      )}
      <span className="min-w-0 truncate font-medium text-foreground">
        {file.path.slice(cut)}
      </span>
    </span>
  )
}

export const FileBox = React.memo(function FileBox({
  file,
  bothPaths,
  read,
  open,
  offers,
  updated,
  last,
  layout,
  wrap,
  scroller,
  onBox,
  onFold,
  onAgain,
  onOpen,
  onNoted,
  held,
  target,
  onTargetDone,
}: FileBoxProps) {
  const { path, from } = file
  const box = React.useRef<HTMLElement>(null)
  const body = React.useRef<HTMLDivElement>(null)
  const folder = React.useRef<HTMLButtonElement>(null)
  // A button in the box goes away at its press. Its focus goes to the header.
  const keepFocus = () => folder.current?.focus({ preventScroll: true })
  React.useLayoutEffect(() => {
    onBox(path, box.current)
    return () => onBox(path, null)
  }, [path, onBox])

  const content = React.useMemo(() => fileContent(file, read), [file, read])
  // A file with no diff has nothing to offer: its sentence shows.
  const offer =
    offers && ["waiting", "text", "failed"].includes(content.kind) && !open
  const shown = open || offer || offers
  const isOpen = offer ? false : shown
  // The rows of a waiting box come with a short fade. Rows that were here
  // from the start, or that change, do not.
  const [waited, setWaited] = React.useState(false)
  if (content.kind === "waiting" && isOpen && !waited) setWaited(true)

  const [slides, setSlides] = React.useState(false)
  // The box is open at once, so its lines have their place.
  if (target !== null && slides) setSlides(false)
  // What a note on the rows points at. The rows of a failed read are those
  // of the last good answer.
  const commit = commitOf(read)
  const place = React.useMemo(
    () =>
      commit === null
        ? null
        : { file: path, oldFile: from ?? path, source: { commit } },
    [commit, path, from],
  )
  const onTarget = React.useCallback(
    (row: HTMLElement | null) => {
      const top = box.current?.offsetTop
      // The jump put the header at the top. Another place means that the
      // owner scrolled while the rows were on their way.
      if (
        row !== null &&
        scroller !== null &&
        top !== undefined &&
        Math.abs(scroller.scrollTop - top) <= 2
      ) {
        const down =
          row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
        if (down > TARGET_TOP) {
          moveTo(scroller, scroller.scrollTop + down - TARGET_TOP)
        }
      }
      onTargetDone()
    },
    [scroller, onTargetDone],
  )
  // A note on a folded file opens it, once: the owner can fold it again.
  const openedFor = React.useRef<DiffAnchor | null>(null)
  React.useEffect(() => {
    if (openedFor.current === target) return
    openedFor.current = target
    if (target !== null && !open) onFold(path, true)
  }, [target, open, onFold, path])
  const name = path.slice(path.lastIndexOf("/") + 1)
  const reader =
    onOpen === null ||
    file.isDeleted ||
    file.unreadable ||
    file.unsearchable ||
    content.kind === "gone"
      ? null
      : () => onOpen(path)

  const fold = (event: React.MouseEvent) => {
    const section = box.current
    const stuck =
      section !== null &&
      scroller !== null &&
      scroller.scrollTop > section.offsetTop + 1
    const tall = (body.current?.offsetHeight ?? 0) > SLIDE_MOST
    // Enter and Space give a click with no count: a key never animates.
    setSlides(event.detail > 0 && !stuck && !tall && !offers)
    if (!stuck) {
      onFold(path, !isOpen)
      return
    }
    // The header holds its place at the top, and the next file comes up.
    flushSync(() => onFold(path, !isOpen))
    moveTo(scroller, section.offsetTop)
  }

  return (
    <section
      ref={box}
      data-slot="review-file"
      data-file={path}
      data-last={last || undefined}
      data-slides={slides ? "" : undefined}
      aria-label={path}
      className="relative"
    >
      <div className={HEAD}>
        <button
          ref={folder}
          type="button"
          aria-expanded={isOpen}
          aria-label={`${isOpen ? "Fold" : "Open"} ${name}`}
          title={isOpen ? "Fold" : "Open"}
          onClick={fold}
          className={cn(ICON_BUTTON, "-ml-1.5")}
        >
          <ChevronDownIcon
            data-slot="review-chevron"
            className={cn("size-3.5", !isOpen && "-rotate-90")}
          />
        </button>
        <h2 className="flex min-w-0 items-center">
          {from !== undefined && bothPaths && <OldPath from={from} />}
          <FilePath file={file} />
        </h2>
        <FileFacts file={file} counted={countsOf(content)} />
        <Fading on={updated}>
          <span className="meta-size text-muted-foreground">Updated</span>
        </Fading>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {reader !== null && (
            <button
              type="button"
              aria-label={`Open ${name} in the editor`}
              title="Open in editor"
              onClick={reader}
              className={ICON_BUTTON}
            >
              <CodeXmlIcon className="size-3.5" />
            </button>
          )}
        </span>
      </div>
      <div
        data-slot="review-fold"
        className={cn(
          "grid",
          shown ? "grid-rows-[1fr] border-b" : "grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0 min-w-0 overflow-clip" inert={!shown}>
          <div ref={body}>
            {from !== undefined && !bothPaths && (
              <MovedLine from={from} to={path} />
            )}
            {offer ? (
              <ShowDiff
                why={foldedWord(file)}
                onShow={() => {
                  setSlides(false)
                  keepFocus()
                  onFold(path, true)
                }}
              />
            ) : (
              <FileBody
                content={content}
                // A new or a deleted file has one side, so it takes both
                // columns.
                layout={file.isNew || file.isDeleted ? "unified" : layout}
                wrap={wrap}
                scroller={scroller}
                fades={waited}
                onAgain={() => {
                  keepFocus()
                  onAgain(path)
                }}
                onOpen={reader}
                place={place}
                onNoted={onNoted}
                held={held}
                target={target}
                onTarget={onTarget}
              />
            )}
          </div>
        </div>
      </div>
    </section>
  )
})

function countsOf(content: FileContent | null) {
  if (content?.kind === "failed") return countsOf(content.last)
  return content?.kind === "text" ? content.hunks : undefined
}

/** What the rows need for notes on their lines. */
type FileNotes = {
  place: DiffPlace | null
  onNoted: (send: boolean) => void
  held: OpenNotes
  target: DiffAnchor | null
  onTarget: (row: HTMLElement | null) => void
}

function FileBody({
  content,
  layout,
  wrap,
  scroller,
  fades,
  onAgain,
  onOpen,
  ...notes
}: {
  content: FileContent
  layout: DiffLayout
  wrap: boolean
  scroller: HTMLElement | null
  fades: boolean
  onAgain: () => void
  onOpen: (() => void) | null
} & FileNotes) {
  if (content.kind === "waiting") {
    return <LineBars count={content.bars} rows={content.rows[layout]} />
  }
  // The last good rows stay the same elements under a failure.
  const failure = content.kind === "failed" ? content : null
  const shown = content.kind === "failed" ? content.last : content
  return (
    <>
      {failure !== null && (
        <FileFailure
          reason={failure.reason}
          stale={failure.last !== null}
          onAgain={onAgain}
        />
      )}
      {shown?.kind === "text" ? (
        <FileRows
          content={shown}
          layout={layout}
          wrap={wrap}
          scroller={scroller}
          fades={fades}
          {...notes}
        />
      ) : (
        shown !== null &&
        shown.kind !== "waiting" &&
        shown.kind !== "failed" && <FileNote content={shown} onOpen={onOpen} />
      )}
    </>
  )
}

function FileRows({
  content,
  layout,
  wrap,
  scroller,
  fades,
  ...notes
}: {
  content: Extract<FileContent, { kind: "text" }>
  layout: DiffLayout
  wrap: boolean
  scroller: HTMLElement | null
  fades: boolean
} & FileNotes) {
  const { lines } = content.hunks
  const box = useSkipOutOfView({ lines, layout, wrap })
  return (
    <div
      ref={box}
      className={cn(
        "[contain-intrinsic-height:auto_1px]",
        fades && "transition-opacity duration-150 starting:opacity-0",
      )}
    >
      <div
        data-wrap={wrap ? "" : undefined}
        className="scrollbar-thin overflow-x-auto overscroll-x-contain"
      >
        <div
          className={cn(
            "px-2.5 py-2 font-mono text-xs leading-relaxed text-foreground",
            !wrap && layout === "unified" && "w-max min-w-full",
          )}
        >
          <DiffRows
            lines={lines}
            layout={layout}
            place={notes.place}
            afterAdd={notes.onNoted}
            held={notes.held}
            target={notes.target}
            onTarget={notes.onTarget}
            windowed
            scroller={scroller}
          />
        </div>
      </div>
      {content.cut && <CutNote />}
    </div>
  )
}
