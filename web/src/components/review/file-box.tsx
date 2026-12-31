// One file of the review (review screen spec 3.2): a header that sticks, and
// the rows of its diff or the state that stands for them.
import { ChevronDownIcon, CodeXmlIcon } from "lucide-react"
import * as React from "react"

import {
  CutNote,
  FileFailure,
  FileNote,
  overWord,
  ShowDiff,
} from "./file-states"
import { Fading, FileFacts, HEAD, ICON_BUTTON, QUOTED_MEANS } from "./parts"
import { PathRow } from "./phone"
import { LineBars } from "./skeleton"
import { isStuck, type Press } from "./use-folds"
import { moveTo } from "./use-review-scroll"
import { useSkipOutOfView } from "./use-skip-out-of-view"
import { ViewedControl } from "./viewed-control"
import { commitOf, fileContent, hasRows, isGenerated } from "@/api/review"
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
  /** The file is alone on the screen of a phone, with no header that sticks. */
  alone: boolean
  /** The header has room for both paths of a renamed file. */
  bothPaths: boolean
  read: FileRead
  /**
   * Why the rows are old ones: the file has no such rows now, and they stay
   * for the open field. Null for the rows of now.
   */
  over: FileContent | null
  /** The file can be past the end of the list, so its change is not known. */
  unlisted: boolean
  open: boolean
  /** The file starts folded, so its closed box offers the diff. */
  offers: boolean
  /** The diff changed, and the owner has not looked at it yet. */
  updated: boolean
  viewed: boolean
  /** The rows are those of the file now, so it can take its mark. */
  markable: boolean
  /** The last press of the pointer in this file. Null: nothing moves. */
  press: Press
  layout: DiffLayout
  wrap: boolean
  scroller: HTMLElement | null
  /** Takes the box of the file, to watch its place. */
  onBox: (path: string, box: HTMLElement | null) => void
  onFold: (path: string, open: boolean, press: Press) => void
  onMark: (path: string, viewed: boolean, press: Press) => void
  onAgain: (path: string) => void
  /** The last file takes the height of the view, so it reaches the top. */
  last: boolean
  /** Opens a path in the editor. Null where no editor can open it. */
  onOpen: ((path: string) => void) | null
  /** A note on the file was added. With `send`, the message goes too. */
  onNoted: (send: boolean) => void
  /** The one open field of the review. */
  held: OpenNotes
  /** The path by which the open note names this file (`DiffRowsProps`). */
  noteAt: string | null
  /** The lines of a pressed note, once the rows are here. */
  target: DiffAnchor | null
  /** The lines show, or the owner went on before the rows came. */
  onTargetDone: () => void
  /** The sheet of a pick opens on a phone. */
  onSheet: () => void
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
  alone,
  bothPaths,
  read,
  over,
  unlisted,
  open,
  offers,
  updated,
  viewed,
  markable,
  press,
  last,
  layout,
  wrap,
  scroller,
  onBox,
  onFold,
  onMark,
  onAgain,
  onOpen,
  onNoted,
  held,
  noteAt,
  target,
  onTargetDone,
  onSheet,
}: FileBoxProps) {
  const { path, from } = file
  const box = React.useRef<HTMLElement>(null)
  const body = React.useRef<HTMLDivElement>(null)
  const folder = React.useRef<HTMLButtonElement>(null)
  // A button in the box goes away at its press. Its focus goes to the header.
  const keepFocus = () =>
    (folder.current ?? scroller)?.focus({ preventScroll: true })
  React.useLayoutEffect(() => {
    onBox(path, box.current)
    return () => onBox(path, null)
  }, [path, onBox])

  const content = React.useMemo(() => fileContent(file, read), [file, read])
  const counted = over === null ? countsOf(content) : undefined
  // A file with no rows has nothing to offer: it folds as each other file.
  const offer = offers && !open && hasRows(content)
  const shown = open || offer
  // The rows of a waiting box come with a short fade. Rows that were here
  // from the start, or that change, do not.
  const [waited, setWaited] = React.useState(false)
  if (content.kind === "waiting" && open && !waited) setWaited(true)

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
    if (target !== null && !open) onFold(path, true, null)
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

  // Enter and Space give a click with no count: a key never animates.
  const pressOf = (pointer: boolean): Press => {
    if (!pointer || box.current === null) return null
    const tall = (body.current?.offsetHeight ?? 0) > SLIDE_MOST
    return { slides: !tall && !offers && !isStuck(scroller, box.current) }
  }

  return (
    <section
      ref={box}
      data-slot="review-file"
      data-file={path}
      data-last={last || undefined}
      data-pressed={press === null ? undefined : ""}
      data-slides={press?.slides === true ? "" : undefined}
      aria-label={path}
      className="relative"
    >
      {alone ? (
        <PathRow file={file} counted={counted} />
      ) : (
        <div className={HEAD}>
          <button
            ref={folder}
            type="button"
            aria-expanded={open}
            aria-label={`${open ? "Fold" : "Open"} ${name}`}
            title={open ? "Fold" : "Open"}
            onClick={(event) => onFold(path, !open, pressOf(event.detail > 0))}
            className={cn(ICON_BUTTON, "-ml-1.5")}
          >
            <ChevronDownIcon
              data-slot="review-chevron"
              className={cn("size-3.5", !open && "-rotate-90")}
            />
          </button>
          <h2 className="flex min-w-0 items-center">
            {from !== undefined && bothPaths && <OldPath from={from} />}
            <FilePath file={file} />
          </h2>
          <FileFacts file={file} counted={counted} />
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
            <ViewedControl
              name={name}
              viewed={viewed}
              disabled={!viewed && !markable}
              onMark={(on, pointer) => onMark(path, on, pressOf(pointer))}
            />
          </span>
        </div>
      )}
      <div
        data-slot="review-fold"
        className={cn(
          "grid",
          shown ? "grid-rows-[1fr] border-b" : "grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0 min-w-0 overflow-clip" inert={!shown}>
          <div ref={body}>
            {from !== undefined && !bothPaths && !alone && (
              <MovedLine from={from} to={path} />
            )}
            {/* The title of the mark needs a hover. */}
            {file.unreadable && (
              <p className="hidden border-b px-4 py-2 text-xs text-pretty text-muted-foreground pointer-coarse:block">
                {QUOTED_MEANS}
              </p>
            )}
            {offer ? (
              <ShowDiff
                why={foldedWord(file)}
                onShow={() => {
                  keepFocus()
                  onFold(path, true, null)
                }}
              />
            ) : (
              <FileBody
                content={content}
                // A new or a deleted file has one side, so it takes both
                // columns.
                layout={file.isNew || file.isDeleted ? "unified" : layout}
                wrap={wrap}
                oneNumber={alone}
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
                noteAt={noteAt}
                over={overWord(over, unlisted)}
                // A folded file opens first: the fold holds its header.
                target={open ? target : null}
                onTarget={onTarget}
                onSheet={onSheet}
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
  noteAt: string | null
  over: string | null
  target: DiffAnchor | null
  onTarget: (row: HTMLElement | null) => void
  onSheet: () => void
}

function FileBody({
  content,
  layout,
  wrap,
  oneNumber,
  scroller,
  fades,
  onAgain,
  onOpen,
  ...notes
}: {
  content: FileContent
  layout: DiffLayout
  wrap: boolean
  oneNumber: boolean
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
          oneNumber={oneNumber}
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
  oneNumber,
  scroller,
  fades,
  ...notes
}: {
  content: Extract<FileContent, { kind: "text" }>
  layout: DiffLayout
  wrap: boolean
  oneNumber: boolean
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
            noteAt={notes.noteAt}
            over={notes.over}
            target={notes.target}
            onTarget={notes.onTarget}
            onSheet={notes.onSheet}
            windowed
            oneNumber={oneNumber}
            scroller={scroller}
          />
        </div>
      </div>
      {content.cut && <CutNote />}
    </div>
  )
}
