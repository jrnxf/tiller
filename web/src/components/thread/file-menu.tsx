// The file rows of the @ list (thread screens spec 5.17): the files of the
// thread's folder, before the thread rows. A pick puts the path in the text,
// as Claude Code does, not a chip.
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { FileIcon, FolderIcon } from "lucide-react"
import * as React from "react"

import type { FileRow as FileMatch } from "@jrnxf/tiller/chat/protocol"

export type { FileMatch }

/** How long the list waits after the last key press before it asks. */
const FILE_WAIT_MS = 80

/**
 * The text of a pick: `@`, the path, and a space. A folder ends with `/`. A
 * path with a space or a quote goes in quotes, so the agent reads one path.
 */
export function fileText(file: FileMatch): string {
  const path = file.kind === "folder" ? `${file.path}/` : file.path
  const quoted = /[\s"]/.test(path) ? JSON.stringify(path) : path
  return `@${quoted} `
}

/**
 * The file rows for the @ query `q`, or none when `q` is null or the thread
 * has no `findFiles`. It asks a moment after the last key press. The last
 * rows stay while the next ask runs, so the list does not empty and fill
 * again on each key press. A failed ask gives no rows. `folder` names the
 * folder of an editor whose folder can change, so the rows of one never show
 * for another.
 */
export function useFileMatches(
  q: string | null,
  findFiles?: (q: string, signal: AbortSignal) => Promise<FileMatch[]>,
  folder?: string,
): FileMatch[] {
  // The editor lives for one thread, so its rows stay apart from another's.
  const editor = React.useId()
  const [asked, setAsked] = React.useState(q)
  React.useEffect(() => {
    const timer = setTimeout(() => setAsked(q), FILE_WAIT_MS)
    return () => clearTimeout(timer)
  }, [q])
  const on = q !== null && asked !== null && findFiles !== undefined
  const { data } = useQuery({
    queryKey: ["thread-files", editor, folder ?? null, asked],
    queryFn: ({ signal }) =>
      findFiles === undefined || asked === null ? [] : findFiles(asked, signal),
    enabled: on,
    placeholderData: on ? keepPreviousData : undefined,
    retry: false,
    staleTime: 0,
    gcTime: 30_000,
  })
  return on ? (data ?? []) : []
}

/** One file row: its icon, its name, then its folder, dimmed. */
export function FileRow({ file }: { file: FileMatch }) {
  const cut = file.path.lastIndexOf("/")
  const name = file.path.slice(cut + 1)
  const folder = cut === -1 ? "" : file.path.slice(0, cut)
  const Icon = file.kind === "folder" ? FolderIcon : FileIcon
  return (
    <>
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="max-w-full shrink-0 truncate">{name}</span>
        {folder !== "" && (
          <span className="min-w-0 truncate text-muted-foreground">
            {folder}
          </span>
        )}
      </span>
    </>
  )
}
