// The header of the review (review screen spec 3.2). Its width decides what
// it shows: under 780px the counts go, under 640px the words get short. The
// phone has the headers of `phone.tsx`.
import {
  CheckIcon,
  ExternalLinkIcon,
  ListTreeIcon,
  RefreshCwIcon,
} from "lucide-react"
import * as React from "react"

import { Counts } from "./parts"
import { WrapToggle } from "@/components/chat/wrap-toggle"
import { DiffLayoutToggle } from "@/components/notes/diff-card"
import { ChoiceControl } from "@/components/settings-row"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { keyAria, type KeyId, keyLabel, keyRow } from "@/lib/keys"
import { useDrawer } from "@/lib/review-drawer"
import { cn } from "@/lib/utils"

import type { ChangesView } from "@jrnxf/tiller/chat/client"

import type { Refreshed } from "./use-review-reads"

/** The time that the result of a refresh shows. */
const CHECK_MS = 1200
/** A read that takes longer than this shows that it runs. */
const BUSY_MS = 300

/** The color of the icon of a button: quiet until a hover or a press. */
export const ICON =
  "text-muted-foreground group-hover/button:text-foreground group-aria-pressed/button:text-foreground"

export function IconButton({
  label,
  shortcut,
  children,
  ...props
}: {
  label: string
  /** The key that does the same. */
  shortcut?: KeyId
} & React.ComponentProps<typeof Button>) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant={props["aria-pressed"] === true ? "secondary" : "ghost"}
            size="icon-sm"
            aria-label={label}
            aria-keyshortcuts={
              shortcut === undefined
                ? undefined
                : keyAria(keyRow(shortcut).chord)
            }
            {...props}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {label}
        {shortcut !== undefined && (
          <Kbd>{keyLabel(keyRow(shortcut).chord)}</Kbd>
        )}
      </TooltipContent>
    </Tooltip>
  )
}

export type ReviewHeaderProps = {
  title: string
  /** The rail, or null when there is no file to list. */
  rail: { open: boolean; onToggle: (pointer: boolean) => void } | null
  /** The switch of the views, or null for a thread with one view. */
  views: {
    view: ChangesView
    base: string
    onPick: (view: ChangesView) => void
  } | null
  /** The count of the files and their lines, or null with no list. */
  sum: {
    files: number
    more: number
    added: number
    removed: number
    title: string
  } | null
  /** The viewed files, or null with no file to view. */
  seen: { viewed: number; files: number } | null
  noSplit: string | undefined
  wrap: boolean
  onWrap: (wrap: boolean) => void
  /** Reads the diffs again, and says what it found. */
  onRefresh: () => Promise<Refreshed>
  pullRequest: string | null
}

export function ReviewHeader({
  title,
  rail,
  views,
  sum,
  seen,
  noSplit,
  wrap,
  onWrap,
  onRefresh,
  pullRequest,
}: ReviewHeaderProps) {
  const wide = useDrawer((drawer) => drawer.wide)
  const fits = useDrawer((drawer) => drawer.fits)
  return (
    // The end of the row is for the two buttons of the drawer.
    <header
      data-slot="review-header"
      data-full={wide ? "" : undefined}
      className={cn("flex h-13 shrink-0 border-b", fits ? "pr-17" : "pr-10")}
    >
      <div
        data-slot="review-header-bar"
        className="@container/review h-full min-w-0 flex-1"
      >
        <div className="flex h-full w-full min-w-0 items-center gap-2 px-3.5 @max-[640px]/review:px-3 @max-[460px]/review:gap-1">
          <h1 className="flex min-w-0 items-baseline gap-2 text-sm @max-[460px]/review:sr-only">
            <span className="font-semibold">Changes</span>
            <span
              // Beside the chat, the bar of the chat has the title.
              className={cn(
                "min-w-0 truncate font-normal text-muted-foreground",
                !wide && "sr-only",
              )}
              title={title}
            >
              {title}
            </span>
          </h1>
          {(rail !== null || views !== null || sum !== null) && (
            <span
              aria-hidden
              data-slot="review-divider"
              className="mx-0.5 h-4 w-px shrink-0 bg-border @max-[640px]/review:hidden"
            />
          )}
          {rail !== null && (
            <IconButton
              label={rail.open ? "Hide the files" : "Show the files"}
              shortcut="review-rail"
              aria-pressed={rail.open}
              onClick={(event) => rail.onToggle(event.detail > 0)}
            >
              <ListTreeIcon className={ICON} />
            </IconButton>
          )}
          {views !== null && (
            <div className="shrink-0">
              <ChoiceControl
                label="Changes to show"
                value={views.view}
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
            </div>
          )}
          {sum !== null && (
            <span className="flex shrink-0 items-center gap-2 text-xs whitespace-nowrap text-muted-foreground num @max-[780px]/review:hidden">
              <span title={sum.title}>
                {sum.files + sum.more}{" "}
                {sum.files + sum.more === 1 ? "file" : "files"}
              </span>
              {sum.more === 0 && (
                <Counts
                  added={sum.added}
                  removed={sum.removed}
                  className="gap-1.25 font-sans meta-size"
                />
              )}
            </span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1.5 @max-[460px]/review:gap-0.5">
            {seen !== null && (
              <span
                data-slot="review-seen"
                title={`${seen.viewed} of ${seen.files} files viewed`}
                className="mr-1 text-xs whitespace-nowrap text-muted-foreground num"
              >
                <span className="text-foreground">{seen.viewed}</span> of{" "}
                {seen.files}
                <span className="@max-[780px]/review:sr-only"> viewed</span>
              </span>
            )}
            {/* A split needs 700px, so a narrow review has one layout. */}
            <span className="contents @max-[640px]/review:hidden">
              <DiffLayoutToggle noSplit={noSplit} />
            </span>
            <WrapToggle wrap={wrap} onChange={onWrap} />
            <Refresh onRefresh={onRefresh} />
            {pullRequest !== null && (
              <Button
                variant="ghost"
                size="sm"
                nativeButton={false}
                render={
                  <a
                    href={pullRequest}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="Open PR"
                  />
                }
              >
                <span>
                  <span className="@max-[780px]/review:hidden">Open </span>PR
                </span>
                <ExternalLinkIcon className="size-3 text-muted-foreground @max-[460px]/review:hidden" />
              </Button>
            )}
          </div>
        </div>
      </div>
    </header>
  )
}

/** What a screen reader hears. A change shows in the diffs. */
const FOUND = {
  same: "The changes are up to date",
  changed: "",
  failed: "Some changes could not be read",
  left: "",
} as const

/**
 * A refresh that finds no change says so with a check mark. After a failed
 * read the box of the file has the reason, so the button shows nothing. A
 * slow read turns the icon, so a press never looks lost.
 */
export function Refresh({
  onRefresh,
  touch = false,
}: {
  onRefresh: () => Promise<Refreshed>
  /** 44px, for a thumb. */
  touch?: boolean
}) {
  const icon = touch ? "size-5" : "size-3.5"
  const [found, setFound] = React.useState<Refreshed | null>(null)
  const [busy, setBusy] = React.useState(false)
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  const turn = React.useRef(0)
  React.useEffect(
    () => () => {
      turn.current = -1
      clearTimeout(timer.current)
    },
    [],
  )
  const press = async () => {
    turn.current += 1
    const own = turn.current
    clearTimeout(timer.current)
    setFound(null)
    timer.current = setTimeout(() => setBusy(true), BUSY_MS)
    const next = await onRefresh()
    if (turn.current !== own) return
    clearTimeout(timer.current)
    setBusy(false)
    setFound(next)
    timer.current = setTimeout(() => setFound(null), CHECK_MS)
  }
  return (
    <>
      <IconButton
        label="Read the changes again"
        aria-busy={busy || undefined}
        className={cn(touch && "size-11")}
        onClick={() => void press()}
      >
        {found === "same" ? (
          <CheckIcon className={cn(icon, "text-pass")} />
        ) : (
          <RefreshCwIcon
            className={cn(
              icon,
              ICON,
              busy && "motion-safe:animate-spin motion-reduce:opacity-50",
            )}
          />
        )}
      </IconButton>
      <span role="status" className="sr-only">
        {busy ? "Reading the changes" : found === null ? "" : FOUND[found]}
      </span>
    </>
  )
}
