// The Repositories section of Settings (needs-you sidebar, decision 7): one
// row for each repository that a thread names, with its mark and the upload
// of the owner. An upload wins over an icon file of the repository.
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import {
  repositoryMarksQuery,
  useDeleteRepositoryMark,
  useUploadRepositoryMark,
} from "@/api/queries"
import { RepoMark } from "@/components/repo-mark"
import { SettingRow } from "@/components/settings-row"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { recall, remember } from "@/lib/remember"

import type { ApiRepositoryMark } from "@platform/http/api-types"

/** The formats and the size that the service takes. */
const ACCEPT = "image/png,image/jpeg,image/webp"
const MAX_BYTES = 256 * 1024

/** What the mark of a repository shows now. */
function sourceLine(mark: ApiRepositoryMark): string {
  if (mark.version === null)
    return "Two letters. Upload an image to replace them."
  if (mark.source === "upload") return "Your upload."
  return `From ${mark.path ?? "the repository"}.`
}

function RepositoryRow({ mark }: { mark: ApiRepositoryMark }) {
  const input = React.useRef<HTMLInputElement>(null)
  const upload = useUploadRepositoryMark()
  const remove = useDeleteRepositoryMark()
  const [problem, setProblem] = React.useState<string | null>(null)
  const busy = upload.isPending || remove.isPending

  function pick(file: File | undefined) {
    if (file === undefined) return
    if (file.size > MAX_BYTES) {
      setProblem("The image is over 256KB.")
      return
    }
    setProblem(null)
    upload.mutate(
      { repository: mark.repository, file },
      { onError: (error) => setProblem(error.message) },
    )
  }

  return (
    <SettingRow
      data-repository={mark.repository}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <RepoMark label={mark.repository} repository={mark.repository} />
          <span className="min-w-0 truncate">{mark.repository}</span>
        </span>
      }
      description={
        problem === null ? (
          sourceLine(mark)
        ) : (
          <span className="text-destructive">{problem}</span>
        )
      }
    >
      <div className="flex items-center gap-1.5">
        {mark.source === "upload" && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              setProblem(null)
              remove.mutate(mark.repository, {
                onError: (error) => setProblem(error.message),
              })
            }}
          >
            Remove
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          {mark.source === "upload" ? "Replace" : "Upload"}
        </Button>
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          hidden
          aria-label={`The mark of ${mark.repository}`}
          onChange={(event) => {
            pick(event.target.files?.[0])
            // The same file again is a new pick.
            event.target.value = ""
          }}
        />
      </div>
    </SettingRow>
  )
}

/** The list of the last visit: its width, its height and its row count. */
const REPOSITORY_ROWS = "settings-repository-rows"
type RowsBox = { width: number; height: number; count: number }

/** Rows in the shape of the repository rows, while the list loads. The
 * skeleton draws as many rows as the last visit listed, or two on a first
 * visit. At the same width, it also takes the height of that list. */
function RepositoryRowsSkeleton() {
  const saved = recall<RowsBox>(REPOSITORY_ROWS)
  const savedCount = saved?.count ?? 2
  const count = Number.isInteger(savedCount) ? Math.min(savedCount, 50) : 2
  if (count === 0) {
    return (
      <p aria-hidden className="py-3">
        <span className="flex h-4 items-center">
          <Skeleton className="h-2.5 w-56" />
        </span>
      </p>
    )
  }
  return (
    <div
      aria-hidden
      className="flex flex-col"
      ref={(el) => {
        if (el && saved && saved.width === el.clientWidth) {
          el.style.minHeight = `${saved.height}px`
        }
      }}
    >
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          className="flex min-h-13 items-center gap-4 py-2 not-first:border-t"
        >
          <div className="flex min-w-0 grow flex-col gap-0.5">
            <div className="flex h-5 items-center gap-2">
              <Skeleton className="size-4" />
              <Skeleton className="h-3 w-40" />
            </div>
            <div className="flex h-4.5 items-center">
              <Skeleton className="h-2.5 w-56" />
            </div>
          </div>
          <Skeleton className="h-7 w-16" />
        </div>
      ))}
    </div>
  )
}

/** The loaded list. It saves its box each time its size changes, for the
 * skeleton of the next visit. */
function SavedRows({
  count,
  children,
}: {
  count: number
  children: React.ReactNode
}) {
  const ref = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      // A hidden list has no width, and its box is of no use.
      if (el.clientWidth === 0) return
      remember(REPOSITORY_ROWS, {
        width: el.clientWidth,
        height: el.offsetHeight,
        count,
      } satisfies RowsBox)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [count])
  return (
    <div ref={ref} className="flex flex-col">
      {children}
    </div>
  )
}

/** The rows of the Repositories section. */
export function RepositoryMarksSetting() {
  const { data, isPending, isError } = useQuery(repositoryMarksQuery)
  if (isPending) return <RepositoryRowsSkeleton />
  if (isError) {
    return (
      <p className="py-3 text-xs text-muted-foreground">
        The repositories did not load. Reload the page to try again.
      </p>
    )
  }
  if (data.length === 0) {
    return (
      <SavedRows count={0}>
        <p className="py-3 text-xs text-muted-foreground">
          No thread names a repository yet.
        </p>
      </SavedRows>
    )
  }
  return (
    <SavedRows count={data.length}>
      {data.map((mark) => (
        <RepositoryRow key={mark.repository} mark={mark} />
      ))}
    </SavedRows>
  )
}
