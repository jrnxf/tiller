// The files of a message in a thread: each image and video as a picture, and
// each other file as a card with its download. The images that the agent
// showed in its reply (`chat.show`) are here too.
import { useQuery } from "@tanstack/react-query"
import { DownloadIcon, ImageOffIcon } from "lucide-react"
import * as React from "react"

import { Thumbnail } from "./draft-files"
import {
  useFileBytes,
  useObjectUrl,
  useSaveFile,
  type ViewFile,
} from "./file-bytes"
import { FileTypeIcon } from "./file-chip"
import { sentViewFile, useFileViewer } from "./file-viewer"
import { fileLine, isMedia, playable } from "@/api/attachments"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import type { ThreadShown } from "@jrnxf/tiller/chat/client"
import type { AttachmentRef } from "@jrnxf/tiller/chat/protocol"

export function ThreadFiles({ files }: { files: readonly AttachmentRef[] }) {
  const view = useFileViewer()
  const shown = files.map(sentViewFile)
  const media = shown.filter(isMedia)
  const open = (file: ViewFile) => view?.(shown, shown.indexOf(file))
  // The same bytes can be in a message twice, with one id, so a key holds
  // the place too. The files of a message never reorder.
  return (
    <div
      data-slot="thread-files"
      className="flex max-w-full flex-col items-end gap-1.5 self-end"
    >
      {media.length > 0 && (
        <div className="flex flex-wrap justify-end gap-1.5">
          {media.map((file, index) => (
            <Picture
              key={`${index} ${file.key}`}
              file={file}
              alone={media.length === 1}
              open={() => open(file)}
            />
          ))}
        </div>
      )}
      {shown.map(
        (file, index) =>
          !isMedia(file) && (
            <FileCard
              key={`${index} ${file.key}`}
              file={file}
              open={() => open(file)}
            />
          ),
      )}
    </div>
  )
}

/** A larger video loads on its click, not for its first frame. */
const VIDEO_FRAME_BYTES = 10 * 1024 * 1024

function Picture({
  file,
  alone,
  open,
}: {
  file: ViewFile
  /** One picture keeps its shape. More are equal squares. */
  alone: boolean
  open: () => void
}) {
  const query = useQuery({
    ...useFileBytes()(file),
    enabled: file.kind === "image" || file.bytes <= VIDEO_FRAME_BYTES,
  })
  const blob = React.useMemo(
    () => (query.data === undefined ? null : playable(query.data, file.name)),
    [query.data, file.name],
  )
  const url = useObjectUrl(blob)
  const [broken, setBroken] = React.useState(false)
  const named = broken || query.isError || !(query.isFetching || query.data)
  return (
    <button
      type="button"
      aria-label={`Open ${file.name}`}
      title={file.name}
      onClick={open}
      className={cn(
        "relative block max-w-full cursor-zoom-in overflow-hidden rounded-xl border bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        // The height is fixed, so the text under it does not move.
        alone ? "h-40 min-w-24" : "size-28",
      )}
    >
      {named ? (
        <span className="flex size-full max-w-40 flex-col items-center justify-center gap-1.5 px-3 text-xs text-muted-foreground">
          <FileTypeIcon file={file} className="size-5" />
          <span className="max-w-full truncate">{file.name}</span>
        </span>
      ) : (
        url !== null && (
          <Thumbnail
            file={file}
            url={url}
            onError={() => setBroken(true)}
            className={cn(
              "h-full object-cover",
              alone ? "w-auto max-w-72 min-w-24" : "w-full",
            )}
          />
        )
      )}
    </button>
  )
}

function FileCard({ file, open }: { file: ViewFile; open: () => void }) {
  const save = useSaveFile()
  return (
    <div
      data-slot="file-card"
      className="flex w-66 max-w-full items-center gap-0.5 rounded-xl bg-muted p-1.5"
    >
      <button
        type="button"
        aria-label={`Open ${file.name}`}
        title={file.name}
        onClick={open}
        className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span className="flex size-9.5 shrink-0 items-center justify-center rounded-lg bg-background">
          <FileTypeIcon file={file} className="size-4.5" />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-ui font-medium underline-offset-3 group-hover:underline">
            {file.name}
          </span>
          <span className="block truncate text-xs text-muted-foreground num">
            {fileLine(file)}
          </span>
        </span>
      </button>
      <span className="text-muted-foreground">
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Download ${file.name}`}
          title="Download"
          onClick={() => void save(file)}
        >
          <DownloadIcon />
        </Button>
      </span>
    </div>
  )
}

/** The files that the agent showed at one place of its reply. */
export function ShownFiles({ shown }: { shown: readonly ThreadShown[] }) {
  const view = useFileViewer()
  const files = shown.map(({ file, caption }) => ({
    ...sentViewFile(file),
    ...(caption === null ? {} : { caption }),
  }))
  return (
    <div
      data-slot="shown-files"
      className="flex flex-wrap items-start gap-x-3 gap-y-2.5 py-1"
    >
      {shown.map((one, index) => {
        const file = files[index]
        if (file === undefined) return null
        // One image can show twice, and the files of a turn never reorder.
        const key = `${index} ${file.key}`
        const open = () => view?.(files, index)
        return file.kind === "image" ? (
          <ShownImage key={key} shown={one} file={file} open={open} />
        ) : (
          <FileCard key={key} file={file} open={open} />
        )
      })}
    </div>
  )
}

/** The most height of an image in a reply, and the least side of its button. */
const SHOWN_HEIGHT = 224
const SHOWN_SIDE = 44
/** A taller image shows its top: a page of 1440 by 16,000 is a thin line. */
const TALLEST = 0.4
/** The place of an image whose entry has no size. */
const NO_SIZE = { width: 299, height: SHOWN_HEIGHT }

/**
 * The place of an image, from its size alone. So the text under it does not
 * move when the bytes come, and an image does not change when the next one
 * comes beside it.
 */
function placeOf(size: { width: number; height: number } | null) {
  const { width, height } = size ?? NO_SIZE
  const shape = Math.max(width / height, TALLEST)
  const wide = Math.min(width, SHOWN_HEIGHT * shape)
  return {
    cut: width / height < TALLEST,
    width: Math.max(SHOWN_SIDE, wide),
    height: Math.max(SHOWN_SIDE, wide / shape),
  }
}

/**
 * True once the element is near the view, and then for good. A long thread
 * can hold 100 MiB of images, which a phone must not read at once.
 */
function useNear(ref: React.RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = React.useState(false)
  React.useEffect(() => {
    const element = ref.current
    if (near || element === null) return
    const watch = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true)
      },
      // The thread scrolls in a box of its own, which `rootMargin` stops at.
      { rootMargin: "800px", scrollMargin: "800px" },
    )
    watch.observe(element)
    return () => watch.disconnect()
  }, [near, ref])
  return near
}

function ShownImage({
  shown,
  file,
  open,
}: {
  shown: ThreadShown
  file: ViewFile
  open: () => void
}) {
  const button = React.useRef<HTMLButtonElement>(null)
  const near = useNear(button)
  const query = useQuery({ ...useFileBytes()(file), enabled: near })
  const url = useObjectUrl(query.data ?? null)
  const [broken, setBroken] = React.useState(false)
  const label = shown.caption ?? file.name
  const { cut, width, height } = placeOf(shown.size)
  const style = {
    "--w": `${width}px`,
    "--shape": `${width} / ${height}`,
  } as React.CSSProperties
  return (
    <figure style={style} className="flex max-w-full flex-col gap-1">
      <button
        ref={button}
        type="button"
        aria-label={`Open image: ${label}`}
        title={file.name}
        onClick={open}
        className="flex aspect-(--shape) min-h-11 w-(--w) max-w-full cursor-zoom-in items-center justify-center overflow-hidden rounded-lg bg-muted ring-1 ring-foreground/10 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {broken || query.isError ? (
          <span className="flex flex-col items-center gap-1.5 px-2 text-xs text-muted-foreground">
            <ImageOffIcon aria-hidden className="size-4.5" />
            {width >= 120 && "Image not available"}
          </span>
        ) : (
          url !== null && (
            <img
              src={url}
              alt={label}
              onError={() => setBroken(true)}
              className={cn(
                // White is under an image with no background, in dark too:
                // the lines of most charts are dark.
                "max-h-full max-w-full bg-white",
                cut && "size-full object-cover object-top",
              )}
            />
          )
        )}
      </button>
      {/* As wide as the image, and never too thin to read. */}
      <figcaption className="line-clamp-2 max-w-[max(var(--w),--spacing(40))] text-xs wrap-anywhere text-muted-foreground">
        {label}
      </figcaption>
    </figure>
  )
}
