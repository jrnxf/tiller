// One file of the review (review screen spec 3.2): a header that sticks, and
// the rows of its diff or the state that stands for them.
//
// The "Viewed" control (issue 06) goes at the end of the header, after "Open
// in editor". The notes (issue 05) give `DiffRows` a `place`.
import { ChevronDownIcon, CodeXmlIcon } from "lucide-react"
import * as React from "react"
import { flushSync } from "react-dom"

import { CutNote, FileFailure, FileNote, ShowDiff } from "./file-states"
import { Fading, FileFacts, HEAD, ICON_BUTTON } from "./parts"
import { LineBars } from "./skeleton"
import { moveTo } from "./use-review-scroll"
import { fileContent, isGenerated } from "@/api/review"
import { DiffRows } from "@/components/notes/diff-gutter"
import { rowsHeight } from "@/components/notes/diff-window"
import { cn } from "@/lib/utils"

import type { ChangedFile } from "@jrnxf/tiller/chat/client"

import type { FileContent, FileRead } from "@/api/review"
import type { DiffLayout } from "@/components/notes/diff-layout"

/** The space over and under the rows of a diff (`py-2`). */
const ROWS_SPACE = 16

/** A taller box folds at once: a long slide is slow and costs layout. */
const SLIDE_MOST = 600

export type FileBoxProps = {
  file: ChangedFile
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
}

/** Why a file starts folded, as a sentence. */
function foldedWord(file: ChangedFile): string {
  if (file.isDeleted) return "This file is deleted."
  if (isGenerated(file.path)) return "This file is generated."
  return "This diff is long."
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
}: FileBoxProps) {
  const { path } = file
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

function FileBody({
  content,
  layout,
  wrap,
  scroller,
  fades,
  onAgain,
  onOpen,
}: {
  content: FileContent
  layout: DiffLayout
  wrap: boolean
  scroller: HTMLElement | null
  fades: boolean
  onAgain: () => void
  onOpen: (() => void) | null
}) {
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
}: {
  content: Extract<FileContent, { kind: "text" }>
  layout: DiffLayout
  wrap: boolean
  scroller: HTMLElement | null
  fades: boolean
}) {
  const { lines } = content.hunks
  const height = React.useMemo(
    () => rowsHeight(lines, layout) + ROWS_SPACE,
    [lines, layout],
  )
  return (
    // The browser skips the paint of a diff that is out of the view, and
    // takes this height for one that it never drew.
    <div
      style={{ "--rows-height": `${height}px` } as React.CSSProperties}
      className={cn(
        "[contain-intrinsic-height:auto_var(--rows-height)] [content-visibility:auto]",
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
            place={null}
            windowed
            scroller={scroller}
          />
        </div>
      </div>
      {content.cut && <CutNote />}
    </div>
  )
}
