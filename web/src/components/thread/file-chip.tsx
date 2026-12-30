// The name of a file inside a text: of the draft, and of a sent message.
import {
  CircleAlertIcon,
  FileArchiveIcon,
  FileCodeIcon,
  FileIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FilmIcon,
  ImageIcon,
  PaperclipIcon,
  RotateCwIcon,
  type LucideIcon,
} from "lucide-react"
import * as React from "react"

import {
  extensionOf,
  fileLine,
  fileShape,
  isMedia,
  shortName,
} from "@/api/attachments"
import { cn } from "@/lib/utils"

type Named = { name: string; kind: "image" | "file" }

const ICONS: [RegExp, LucideIcon][] = [
  [/^(zip|gz|tgz|tar|bz2|xz|zst|7z|rar)$/, FileArchiveIcon],
  [/^(csv|tsv|xlsx?|numbers)$/, FileSpreadsheetIcon],
  [/^(md|markdown|txt|pdf|docx?|pages|log|rtf)$/, FileTextIcon],
  [
    /^([cm]?[jt]sx?|json[lc5]?|py|rs|go|rb|java|kt|swift|c|h|cc|cpp|hpp|cs|php|lua|sql|css|scss|html?|xml|svg|sh|zsh|bash|ya?ml|toml|diff|patch)$/,
    FileCodeIcon,
  ],
]

function iconOf(file: Named): LucideIcon {
  const shape = fileShape(file)
  if (shape === "image") return ImageIcon
  if (shape === "video") return FilmIcon
  const extension = extensionOf(file.name)
  return ICONS.find(([names]) => names.test(extension))?.[1] ?? FileIcon
}

/** The grey icon of the type of a file. */
export function FileTypeIcon({
  file,
  className,
}: {
  file: Named
  className?: string
}) {
  return React.createElement(iconOf(file), {
    "aria-hidden": true,
    className: cn("shrink-0 text-muted-foreground", className),
  })
}

/**
 * The name of a file at its place in the text. With no `onClick` it is text.
 * A failed upload keeps its name, and a click on it tries again.
 */
export function FileChip({
  file,
  state = "in",
  reason,
  onClick,
}: {
  file: Named & { bytes: number }
  /** `gone`: this device lost the bytes, so a retry cannot help. */
  state?: "in" | "uploading" | "failed" | "gone"
  /** Why the file is not in. */
  reason?: string
  onClick?: () => void
}) {
  const failed = state === "failed"
  const gone = state === "gone"
  const Icon = failed ? RotateCwIcon : gone ? CircleAlertIcon : PaperclipIcon
  const body = (
    <>
      {isMedia(file) && !failed && !gone ? (
        <FileTypeIcon file={file} className="size-3.5" />
      ) : (
        <Icon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0",
            !failed && !gone && "text-muted-foreground",
          )}
        />
      )}
      <span className="truncate">{shortName(file.name)}</span>
      {failed && <span className="text-xs font-normal">retry</span>}
    </>
  )
  const look = cn(
    "-mx-px inline-flex max-w-full items-center gap-1 rounded-sm px-0.75 align-bottom font-medium whitespace-nowrap transition-opacity",
    (failed || gone) && "text-destructive",
    // A short upload shows no change.
    state === "uploading" && "opacity-60 delay-300",
  )
  const title = `${file.name} · ${reason ?? fileLine(file)}`
  if (onClick === undefined) {
    return (
      <span data-slot="file-chip" title={title} className={look}>
        {body}
      </span>
    )
  }
  return (
    <button
      type="button"
      data-slot="file-chip"
      data-state={state}
      title={title}
      aria-label={
        failed
          ? `Retry the upload of ${file.name}`
          : gone
            ? title
            : `Open ${file.name}`
      }
      // The field keeps the focus and its caret.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        look,
        "cursor-pointer outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring/50",
      )}
    >
      {body}
    </button>
  )
}
