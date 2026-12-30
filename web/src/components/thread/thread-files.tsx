// The files of a message in a thread: each image and video as a picture, and
// each other file as a card with its download.
import { useQuery } from "@tanstack/react-query"
import { DownloadIcon } from "lucide-react"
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
