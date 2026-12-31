// The viewer of a file, over the page: an image or a video in a dark
// lightbox, and another file in a dialog that shows its text. A file of the
// draft and a file of a message open in the same way.
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { useQuery } from "@tanstack/react-query"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  XIcon,
} from "lucide-react"
import * as React from "react"

import {
  useFileBytes,
  useObjectUrl,
  useSaveFile,
  type ViewFile,
} from "./file-bytes"
import { isMedia, playable, sizeLabel } from "@/api/attachments"
import { Button } from "@/components/ui/button"
import { Dialog, DialogPortal } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

import type { AttachmentRef } from "@jrnxf/tiller/chat/protocol"

const FileReader = React.lazy(() => import("./file-reader"))

/** Opens one of the files of a message or of a draft. */
type View = (files: readonly ViewFile[], index: number) => void

const FileViewerContext = React.createContext<View | null>(null)

/** Opens a file. Null where no viewer is, so a name is plain text there. */
export const useFileViewer = () => React.use(FileViewerContext)

export const sentViewFile = (file: AttachmentRef): ViewFile => ({
  key: file.id,
  name: file.name,
  kind: file.kind,
  bytes: file.bytes,
  local: null,
})

/** Puts the viewer over the page, for each file in it. */
export function FileViewerProvider({
  children,
}: {
  children: React.ReactNode
}) {
  // The files stay while the dialog closes, so it does not go blank first.
  const [shown, setShown] = React.useState<{
    files: readonly ViewFile[]
    index: number
  } | null>(null)
  const [open, setOpen] = React.useState(false)
  const view = React.useCallback<View>((files, index) => {
    const file = files[index]
    if (file === undefined) return
    // The lightbox steps through the images and the videos alone.
    const group = isMedia(file) ? files.filter(isMedia) : [file]
    setShown({ files: group, index: group.indexOf(file) })
    setOpen(true)
  }, [])
  const file = shown?.files[shown.index]
  return (
    <FileViewerContext value={view}>
      {children}
      <Dialog open={open} onOpenChange={setOpen}>
        {shown !== null && file !== undefined && (
          <DialogPortal>
            {isMedia(file) ? (
              <Lightbox
                files={shown.files}
                index={shown.index}
                file={file}
                go={(index) => setShown({ ...shown, index })}
                close={() => setOpen(false)}
              />
            ) : (
              <DocumentDialog file={file} />
            )}
          </DialogPortal>
        )}
      </Dialog>
    </FileViewerContext>
  )
}

const MOTION =
  "duration-150 ease-out data-open:animate-in data-open:fade-in-0 data-closed:pointer-events-none data-closed:animate-out data-closed:fade-out-0"

/**
 * A title of the lightbox. A caption shows in full: the runner stops it at 200
 * characters. A file name can be longer, so it ends after four lines.
 */
const titleClass = (file: ViewFile) =>
  cn(
    "max-w-3xl text-sm font-medium wrap-anywhere",
    file.caption === undefined && "line-clamp-4",
  )

function Lightbox({
  files,
  index,
  file,
  go,
  close,
}: {
  files: readonly ViewFile[]
  index: number
  file: ViewFile
  go: (index: number) => void
  close: () => void
}) {
  const save = useSaveFile()
  const popup = React.useRef<HTMLDivElement>(null)
  const closeButton = React.useRef<HTMLButtonElement>(null)
  const many = files.length > 1
  const step = (by: number) => {
    popup.current?.scrollTo({ top: 0 })
    go((index + by + files.length) % files.length)
  }
  const factsOf = (one: ViewFile, place: number) => (
    <div className="pt-1 text-xs text-white/60 num">
      {many && `${place + 1} of ${files.length} · `}
      {sizeLabel(one.bytes)}
    </div>
  )
  const arrow = (by: number, label: string, icon: React.ReactNode) => (
    <div
      className={cn(
        "absolute top-1/2 z-10 -mt-4.5 rounded-lg bg-black/40",
        by < 0 ? "left-2" : "right-2",
      )}
    >
      <Button
        variant="overlay"
        size="icon-lg"
        aria-label={label}
        onClick={() => step(by)}
      >
        {icon}
      </Button>
    </div>
  )
  return (
    <>
      <DialogPrimitive.Backdrop
        className={cn("fixed inset-0 z-50 bg-black/90", MOTION)}
      />
      <DialogPrimitive.Popup
        ref={popup}
        data-slot="file-lightbox"
        initialFocus={closeButton}
        className={cn(
          // A long caption at a zoom of 200% is taller than half of the window.
          // The image keeps the other half, and the rest scrolls.
          // oxlint-disable-next-line shadcn/no-arbitrary-values -- the safe areas of the phone, which no scale step holds
          "fixed inset-0 z-50 flex scrollbar-thin scrollbar-thumb-white/40 scrollbar-track-transparent flex-col overflow-y-auto pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-white outline-none",
          MOTION,
        )}
        onKeyDown={(event) => {
          // The arrow keys of a video move its time.
          if (!many || event.target instanceof HTMLVideoElement) return
          if (event.key === "ArrowRight") step(1)
          else if (event.key === "ArrowLeft") step(-1)
        }}
      >
        <div className="flex shrink-0 items-start gap-2.5 pt-2 pr-3 pb-1 pl-4.5">
          <div className="grid min-w-0 flex-1 items-start *:col-start-1 *:row-start-1">
            {/* Each title takes its place, with the line under it. So the bar
                has the height of the longest one, and a step moves neither the
                image nor a button. This room ends at half of the view: past
                it, only the title on show makes the bar taller. */}
            {files.map((one, place) => (
              <div
                key={`${place} ${one.key}`}
                aria-hidden
                className="invisible max-h-[calc((100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))/2-0.75rem)] overflow-hidden"
              >
                <div className={titleClass(one)}>{one.caption ?? one.name}</div>
                {factsOf(one, place)}
              </div>
            ))}
            <div>
              <DialogPrimitive.Title className={titleClass(file)}>
                {file.caption ?? file.name}
              </DialogPrimitive.Title>
              {factsOf(file, index)}
            </div>
          </div>
          <Button
            variant="overlay"
            size="icon"
            aria-label={`Download ${file.name}`}
            className="mt-0.5"
            onClick={() => void save(file)}
          >
            <DownloadIcon />
          </Button>
          <DialogPrimitive.Close
            ref={closeButton}
            className="mt-0.5"
            render={<Button variant="overlay" size="icon" aria-label="Close" />}
          >
            <XIcon />
          </DialogPrimitive.Close>
        </div>
        <div className="relative min-h-1/2 flex-1">
          <Stage
            // The same bytes can be in a message twice.
            key={`${index} ${file.key}`}
            file={file}
            close={close}
          />
          {many && arrow(-1, "Previous file", <ChevronLeftIcon />)}
          {many && arrow(1, "Next file", <ChevronRightIcon />)}
        </div>
      </DialogPrimitive.Popup>
    </>
  )
}

/** One image or video of the lightbox. A click beside it closes. */
function Stage({ file, close }: { file: ViewFile; close: () => void }) {
  const query = useQuery(useFileBytes()(file))
  const blob = React.useMemo(
    () => (query.data === undefined ? null : playable(query.data, file.name)),
    [query.data, file.name],
  )
  const url = useObjectUrl(blob)
  const [broken, setBroken] = React.useState(false)
  // The image is larger than its place, so a click shows its full size.
  const [larger, setLarger] = React.useState(false)
  const [full, setFull] = React.useState(false)
  // A photo of 48 megapixels takes some frames to decode. The checkerboard
  // comes with the image, so it does not flash in its place. An image that
  // does not decode gets it too, and `onError` tells of a broken one.
  const [decoded, setDecoded] = React.useState(false)
  const showChecker = () => setDecoded(true)
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- Escape and the Close button do the same with the keyboard
    <div
      className={cn(
        "flex size-full overflow-auto",
        !full && "px-4 pb-7 sm:px-14",
      )}
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      {query.isError || broken ? (
        <FileFault
          file={file}
          text={
            broken
              ? "This browser cannot show this file."
              : "The file did not load."
          }
          {...(broken ? {} : { retry: () => void query.refetch() })}
          dark
        />
      ) : url === null ? (
        <span className="m-auto animate-in text-white/70 delay-300 fade-in-0 fill-mode-both">
          <Spinner className="size-5" />
        </span>
      ) : file.kind === "image" ? (
        // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the full size is a zoom for a pointer: the keyboard has the zoom of the browser and Download
        <img
          src={url}
          alt={file.caption ?? file.name}
          onError={() => setBroken(true)}
          onLoad={({ currentTarget: img }) => {
            setLarger(
              img.naturalWidth > img.clientWidth ||
                img.naturalHeight > img.clientHeight,
            )
            void img.decode().then(showChecker, showChecker)
          }}
          onClick={() => {
            if (larger) setFull(!full)
          }}
          className={cn(
            "m-auto block",
            full
              ? "max-w-none cursor-zoom-out"
              : "max-h-full max-w-full rounded-md",
            // Dark and white lines of an image with no background both show.
            decoded && "bg-checker",
            larger && !full && "cursor-zoom-in",
          )}
        />
      ) : (
        // oxlint-disable-next-line jsx-a11y/media-has-caption -- a file of the owner has no captions
        <video
          src={url}
          controls
          playsInline
          onError={() => setBroken(true)}
          className="m-auto block max-h-full max-w-full rounded-md"
        />
      )}
    </div>
  )
}

/** A dialog the size of its file, up to most of the screen. */
function DocumentDialog({ file }: { file: ViewFile }) {
  const closeButton = React.useRef<HTMLButtonElement>(null)
  return (
    <>
      <DialogPrimitive.Backdrop
        className={cn(
          "fixed inset-0 z-50 bg-black/25 supports-backdrop-filter:backdrop-blur-xs",
          MOTION,
        )}
      />
      <DialogPrimitive.Popup
        data-slot="file-reader"
        initialFocus={closeButton}
        className={cn(
          "fixed top-1/2 left-1/2 z-50 flex max-h-[min(80dvh,45rem)] w-[min(55rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl bg-background text-sm text-foreground shadow-2xl ring-1 ring-foreground/15 outline-none",
          MOTION,
        )}
      >
        <React.Suspense
          fallback={
            <>
              <div className="h-12 shrink-0 border-b" />
              <FileSkeleton />
            </>
          }
        >
          <FileReader file={file} closeButton={closeButton} />
        </React.Suspense>
      </DialogPrimitive.Popup>
    </>
  )
}

/** The lines of a file that is on its way. */
export function FileSkeleton() {
  return (
    <div aria-hidden className="flex h-60 flex-col gap-3 p-6">
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-4 w-1/2" />
    </div>
  )
}

/** A file that does not show here, with what the owner can do. */
export function FileFault({
  file,
  text,
  icon,
  retry,
  dark = false,
}: {
  file: ViewFile
  text: string
  icon?: React.ReactNode
  retry?: () => void
  dark?: boolean
}) {
  const save = useSaveFile()
  const variant = dark ? "overlay" : "outline"
  return (
    <div
      role="status"
      className="m-auto flex flex-col items-center gap-1.5 px-5 py-11 text-center text-sm"
    >
      {icon}
      <p className="font-medium wrap-anywhere">{file.name}</p>
      <p className={dark ? "text-white/60" : "text-muted-foreground"}>{text}</p>
      <div className="mt-2 flex gap-2">
        {retry !== undefined && (
          <Button variant={variant} onClick={retry}>
            Retry
          </Button>
        )}
        <Button variant={variant} onClick={() => void save(file)}>
          <DownloadIcon />
          Download
        </Button>
      </div>
    </div>
  )
}
