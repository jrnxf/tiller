// The review on a phone (review screen spec 3.9): the list of the files, then
// one file at a time. `review-screen.tsx` holds the state of both, as on the
// desktop, and draws these parts in place of its header, its rail and the
// header of a file.
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
} from "lucide-react"
import * as React from "react"

import { Refresh, type ReviewHeaderProps } from "./header"
import { Counts, Fading, FileCounts, FileMarks } from "./parts"
import { LineBars } from "./skeleton"
import { ViewedControl } from "./viewed-control"
import { WrapToggle } from "@/components/chat/wrap-toggle"
import { ChoiceControl } from "@/components/settings-row"
import { PhoneHeader } from "@/components/thread/thread-phone"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { inPhoneApp } from "@/lib/shell"
import { cn } from "@/lib/utils"

import type { ReviewFile } from "@/api/review"

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)

/** A line of a header before its words. It has their height. */
const WAITS = <Skeleton render={<span />} className="my-0.5 h-3 w-16" />

/* ------------------------------------------------------------------
   The list
------------------------------------------------------------------- */

export function ListHeader({
  seen,
  waits,
  onBack,
  onRefresh,
}: Pick<ReviewHeaderProps, "seen" | "onRefresh"> & {
  /** The list loads. An empty list has no line. */
  waits: boolean
  onBack: () => void
}) {
  const line =
    seen === null ? (
      waits ? (
        WAITS
      ) : undefined
    ) : (
      <span data-slot="review-seen" className="num">
        {seen.viewed} of {seen.files} viewed
      </span>
    )
  const action = <Refresh onRefresh={onRefresh} touch />
  if (inPhoneApp) {
    return (
      <header className="flex h-11 shrink-0 items-center justify-between pr-2 pl-4 text-sm text-muted-foreground">
        <span>{line}</span>
        {action}
      </header>
    )
  }
  return (
    <PhoneHeader title="Changes" line={line} action={action} onBack={onBack} />
  )
}

/** What stands over the rows. It scrolls with them. */
export function ListTop({
  waits,
  views,
  sum,
  pullRequest,
  children,
}: Pick<ReviewHeaderProps, "views" | "sum" | "pullRequest"> & {
  /** The list loads: skeletons hold the room, so the filter stays in place. */
  waits: boolean
  /** The filter. */
  children: React.ReactNode
}) {
  const line = (waits || sum !== null || pullRequest !== null) && (
    <div className="flex min-h-11 items-center gap-2 text-sm text-muted-foreground num">
      {waits && <Skeleton aria-hidden className="h-3.5 w-44" />}
      {sum !== null && (
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="min-w-0 truncate">
            {sum.files + sum.more}{" "}
            {sum.files + sum.more === 1 ? "file" : "files"}{" "}
            {sum.title.replace("Against", "against")}
          </span>
          {sum.more === 0 && (
            <Counts
              added={sum.added}
              removed={sum.removed}
              className="shrink-0 gap-1.25 font-sans text-xs"
            />
          )}
        </span>
      )}
      {pullRequest !== null && (
        <Button
          variant="ghost"
          nativeButton={false}
          className="-mr-2.5 ml-auto h-11"
          // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the button gives its children to the link
          render={<a href={pullRequest} target="_blank" rel="noreferrer" />}
        >
          Open PR
          <ExternalLinkIcon className="size-3.5 text-muted-foreground" />
        </Button>
      )}
    </div>
  )
  // With one view the line takes the room of the switch: the filter stays
  // where the skeletons had it.
  const one = views === null && !waits
  return (
    <div className="flex flex-col gap-2 border-b px-4 pt-1 pb-2">
      {one ? (
        line
      ) : views === null ? (
        <Skeleton aria-hidden className="h-11 rounded-lg" />
      ) : (
        <ChoiceControl
          label="Changes to show"
          value={views.view}
          wide
          touch
          choices={[
            {
              value: "branch",
              label: "Branch",
              title: `Each change since the branch left ${views.base}`,
            },
            {
              value: "uncommitted",
              label: "Uncommitted",
              title: "The changes that are not committed",
            },
          ]}
          onChange={views.onPick}
        />
      )}
      {children}
      {!one && line}
    </div>
  )
}

export function ListRows({
  files,
  more,
  updated,
  viewed,
  onPick,
}: {
  files: readonly ReviewFile[]
  /** The files past the limit of the list. */
  more: number
  updated: ReadonlyMap<string, number>
  viewed: ReadonlySet<string>
  /** Stays the same function: a row draws only when its own values change. */
  onPick: (path: string) => void
}) {
  return (
    <>
      <ul aria-label="Changed files">
        {files.map((file) => (
          <ListRow
            key={file.path}
            file={file}
            updated={updated.has(file.path)}
            viewed={viewed.has(file.path)}
            onPick={onPick}
          />
        ))}
      </ul>
      {more > 0 && (
        <p className="px-4 py-3 text-xs text-muted-foreground num">
          and {more} more {more === 1 ? "file" : "files"}, not listed
        </p>
      )}
    </>
  )
}

const ListRow = React.memo(function ListRow({
  file,
  updated,
  viewed,
  onPick,
}: {
  file: ReviewFile
  updated: boolean
  viewed: boolean
  onPick: (path: string) => void
}) {
  const { path, from, unreadable } = file
  const cut = unreadable ? 0 : path.lastIndexOf("/") + 1
  return (
    <li>
      <button
        type="button"
        data-slot="review-list-row"
        data-path={path}
        onClick={() => onPick(path)}
        className="relative flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted"
      >
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                "min-w-0 truncate font-mono text-sm",
                viewed && "text-muted-foreground",
              )}
            >
              {path.slice(cut)}
            </span>
            <FileMarks file={file} />
          </span>
          {(cut > 0 || from !== undefined) && (
            <span className="block truncate text-xs text-muted-foreground">
              {from === undefined ? path.slice(0, cut - 1) : `from ${from}`}
            </span>
          )}
        </span>
        <FileCounts says file={file} />
        {/* Each row holds the room, so a mark moves no counts. */}
        <span className="flex size-4 shrink-0 items-center">
          {viewed && (
            <CheckIcon
              role="img"
              aria-label="viewed"
              className="size-4 text-muted-foreground"
            />
          )}
        </span>
        <Fading on={updated} className="absolute left-1.25">
          <span
            role="img"
            aria-label="updated"
            className="size-1.5 rounded-full bg-live-dot"
          />
        </Fading>
      </button>
    </li>
  )
})

/** The row of a file, for the focus that comes back from it. */
export function rowOf(list: HTMLElement, path: string): HTMLElement | null {
  const rows = list.querySelectorAll<HTMLElement>("[data-path]")
  return [...rows].find((row) => row.dataset.path === path) ?? null
}

const ROWS = [48, 62, 44, 70, 40, 56, 66, 38]

export function ListSkeleton() {
  return (
    <div aria-hidden>
      {ROWS.map((width) => (
        <div
          key={width}
          className="flex min-h-14 flex-col justify-center gap-2 px-4"
          style={{ "--bar": `${width}%` } as React.CSSProperties}
        >
          <Skeleton tone="row" className="h-3.5 w-(--bar)" />
          <Skeleton tone="row" className="h-2.5 w-1/3" />
        </div>
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------
   A file
------------------------------------------------------------------- */

export function FileHeader({
  path,
  place,
  waits,
  updated,
  wrap,
  onWrap,
  onBack,
}: {
  path: string
  /** "3 of 14". Null before the list, and empty for a file that left it. */
  place: string | null
  /** The list loads. */
  waits: boolean
  updated: boolean
  wrap: boolean
  onWrap: (wrap: boolean) => void
  onBack: () => void
}) {
  return (
    <PhoneHeader
      title={nameOf(path)}
      line={
        place === null ? (
          waits ? (
            WAITS
          ) : undefined
        ) : (
          <>
            <span className="num">
              {place === "" ? "No change now" : place}
            </span>
            <Fading on={updated}>· Updated</Fading>
          </>
        )
      }
      action={<WrapToggle wrap={wrap} onChange={onWrap} touch />}
      onBack={onBack}
    />
  )
}

/** The path in full, over the rows of the file. It scrolls with them. */
export function PathRow({
  file,
  counted,
}: {
  file: ReviewFile
  counted?: { added: number; removed: number }
}) {
  return (
    <div className="flex min-h-9 items-center gap-2 border-b bg-subtle px-4 py-2">
      <h2 className="min-w-0 flex-1 font-mono text-xs wrap-anywhere text-muted-foreground">
        {file.from !== undefined && (
          <>
            {file.from}
            <span aria-hidden> → </span>
            <span className="sr-only"> renamed to </span>
          </>
        )}
        <span className={cn(file.from !== undefined && "text-foreground")}>
          {file.path}
        </span>
      </h2>
      <FileMarks file={file} />
      <FileCounts file={file} counted={counted} />
    </div>
  )
}

export function PhoneFileSkeleton() {
  return (
    <div aria-hidden>
      <div className="flex min-h-9 items-center justify-between border-b bg-subtle px-4 py-2">
        <Skeleton className="h-3 w-3/5" />
        <Skeleton className="h-3 w-12" />
      </div>
      <LineBars count={24} />
    </div>
  )
}

/** Stands for a file that is not in the list, or not any more. */
export function GoneFile({
  path,
  more,
  onList,
}: {
  path: string
  /** The list has a limit, so the file can be past it. */
  more: boolean
  onList: () => void
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
      <p role="status" className="max-w-full wrap-anywhere">
        {more
          ? `${nameOf(path)} is not in the list of files.`
          : `${nameOf(path)} has no change now.`}
      </p>
      <Button variant="outline" size="touch" onClick={onList}>
        Show the files
      </Button>
    </div>
  )
}

/** The bar under a file: the previous file, "Viewed" and the next one. */
export function FileBar({
  path,
  viewed,
  markable,
  onPrevious,
  onNext,
  onMark,
}: {
  path: string
  viewed: boolean
  markable: boolean
  /** Null at the first file, and `onNext` at the last one. */
  onPrevious: (() => void) | null
  onNext: (() => void) | null
  onMark: (viewed: boolean) => void
}) {
  return (
    <div
      role="group"
      aria-label="File"
      data-slot="review-bar"
      className="flex items-center gap-2 border-t bg-background px-4 pt-2 pb-2"
    >
      <StepButton label="Previous file" onStep={onPrevious}>
        <ChevronLeftIcon className="size-5" />
      </StepButton>
      <ViewedControl
        name={nameOf(path)}
        viewed={viewed}
        disabled={!markable}
        onMark={onMark}
        className="h-12 min-w-0 flex-1 justify-center gap-2 rounded-xl border bg-background text-base text-foreground dark:border-input dark:bg-input/30"
      />
      <StepButton label="Next file" onStep={onNext}>
        <ChevronRightIcon className="size-5" />
      </StepButton>
    </div>
  )
}

function StepButton({
  label,
  onStep,
  children,
}: {
  label: string
  onStep: (() => void) | null
  children: React.ReactNode
}) {
  return (
    <Button
      variant="outline"
      size="touch"
      aria-label={label}
      disabled={onStep === null}
      // At the last file the button keeps the focus that pressed it.
      focusableWhenDisabled
      onClick={() => onStep?.()}
      className="w-16"
    >
      {children}
    </Button>
  )
}
