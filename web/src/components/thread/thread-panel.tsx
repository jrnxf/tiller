// The thread panel (thread screens spec 5.7 and 5.11, issue 05): the right
// column of the thread view. It answers "can I leave the rest running"
// without a scroll through the conversation: the pull requests with the one
// that needs a step open, the changes with the Review entry, the child
// threads and the details. It fills the panel slot of the thread view and
// reads the log of the view, so it opens no stream of its own.
import {
  askToFixCommand,
  branchLines,
  changesPanel,
  changesSum,
  checkLine,
  childStopTurn,
  childThreadsOf,
  contextUse,
  deviceZone,
  fixBox,
  formatDuration,
  gitStep,
  formatTokens,
  keptStops,
  pullRequestPanel,
  pullRequestAction,
  pullRequestRowWord,
  pullRequestSum,
  runningTurnStart,
  splitPath,
  spentText,
  taskRows,
  threadSpent,
  threadStartOf,
  threadStatus,
  type ChangedFile,
  type ChangesView,
  type GitStep,
  type GitStepId,
  type PullRequestCheck,
  type PullRequestItem,
  type PullRequestPanel,
  type PullRequestPanelState,
  type TaskRow,
  type ThreadLog,
  type ThreadRow,
  type ThreadTurn,
  modelIdOf,
  modelNameIn,
  type TonedPart,
  titleOf,
} from "@jrnxf/tiller/chat/client"
import {
  githubSignInOf,
  TASK_STOP_WAIT_MS,
  taskStoppedEventSchema,
  type GithubSignIn,
  type ThreadSpent,
} from "@jrnxf/tiller/chat/protocol"
import { childStateWords } from "@shared/thread/turn-words"
import { Link } from "@tanstack/react-router"
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleDashedIcon,
  CircleCheckIcon,
  CircleXIcon,
  ExternalLinkIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  QuoteIcon,
  TerminalIcon,
  TriangleAlertIcon,
} from "lucide-react"
import * as React from "react"

import { childAge, ChildMark, useChildState } from "./child-mark"
import { CommitDialog, PullRequestDialog } from "./git-dialogs"
import { PanelBranch } from "./panel-branch"
import { PanelPlaceContext, useThreadView } from "./thread-context"
import { HOME } from "@/api/other-machines"
import { ownMachine, useOwnMachine } from "@/api/own-machine"
import { useMachineKey } from "@/app/machine"
import {
  COUNTS,
  Counts,
  FileCounts,
  FileMark,
  QUIET_MARK,
  QUOTED_MEANS,
} from "@/components/review/parts"
import { ChoiceControl } from "@/components/settings-row"
import {
  filesText,
  SHOW_FOLDER,
  useShowFolder,
  useThreadHome,
} from "@/components/thread-home"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { WidthEdge } from "@/components/width-edge"
import { useClockValue } from "@/lib/clock"
import { OpenPathContext } from "@/lib/editor"
import { type ReviewSearch, useReviewRoute } from "@/lib/review-route"
import {
  CHAT_MIN,
  clampWidth,
  closesAt,
  cssWidth,
  PANEL,
  PANEL_ROOM_CSS,
  readWidth,
  writeWidth,
} from "@/lib/side-width"
import { cn } from "@/lib/utils"

import type {
  ChangesError,
  Command,
  PlaceChanges,
  SourceInfo,
  TaskStoppedEvent,
  ThreadPlace,
} from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "@/api/protocol-client"

/** The dashed ring of a thing that runs, as the state pill draws it. */
function Ring({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-3 shrink-0 animate-spin-slow rounded-full border border-dashed border-current motion-reduce:animate-none",
        className,
      )}
    />
  )
}

/**
 * On a touch screen a button of the Changes head takes taps in a 44px area,
 * with no change to its look. The rows under the head start after 2px, so the
 * area grows up, over the gap to the section before.
 */
const HEAD_TOUCH_AREA =
  "relative pointer-coarse:after:absolute pointer-coarse:after:-top-5.5 pointer-coarse:after:right-0 pointer-coarse:after:-bottom-0.5 pointer-coarse:after:w-full pointer-coarse:after:min-w-11"

/** A row that can end the section before: it keeps its own taps. */
const OVER_TOUCH_AREA = "relative z-1"

function SectionLabel({
  children,
  count,
  end,
}: {
  children: React.ReactNode
  count?: number
  end?: React.ReactNode
}) {
  return (
    <h2 className="mb-0.5 flex h-5 items-center gap-2 text-xs font-medium whitespace-nowrap text-muted-foreground">
      {children}
      {count !== undefined && (
        <span className="meta-size font-normal num">{count}</span>
      )}
      {end !== undefined && (
        <span className="ml-auto flex min-w-0 items-center gap-2 font-normal">
          {end}
        </span>
      )}
    </h2>
  )
}

/** The GitHub page of a pull request of a repository `owner/name`. */
export function pullRequestUrl(repository: string | undefined, number: number) {
  return repository === undefined
    ? null
    : `https://github.com/${repository}/pull/${number}`
}

/**
 * The mark of a pull request by its state. The open card sets `muted`: its
 * state word carries the color there.
 */
function PrIcon({
  state,
  muted = false,
}: {
  state: PullRequestPanelState
  muted?: boolean
}) {
  const color = muted
    ? "text-muted-foreground"
    : state === "waits-on-you" || state === "agent-fixing"
      ? "text-fail"
      : state === "running"
        ? "text-live"
        : state === "ready"
          ? "text-pass"
          : "text-muted-foreground"
  switch (state) {
    case "merged":
    case "closed":
      return <GitMergeIcon className={cn("size-3.5 shrink-0", color)} />
    case "waits-on-you":
    case "agent-fixing":
      return <CircleXIcon className={cn("size-3.5 shrink-0", color)} />
    case "running":
      return <Ring className={cn("size-3.5", color)} />
    case "ready":
      return <GitPullRequestIcon className={cn("size-3.5 shrink-0", color)} />
  }
}

// --- Pull requests ------------------------------------------------------------

function CheckRow({ check, now }: { check: PullRequestCheck; now: number }) {
  const end = check.endedAt ?? now
  const secs =
    check.startedAt === null
      ? null
      : Math.max(0, Math.round((end - check.startedAt) / 1000))
  const time = secs === null ? "" : formatDuration(secs)
  return (
    <li className="flex h-6 items-center gap-2 text-xs">
      {check.state === "passed" ? (
        <CircleCheckIcon className="size-3.5 text-pass" />
      ) : check.state === "failed" ? (
        <CircleXIcon className="size-3.5 text-fail" />
      ) : (
        <span className="inline-flex w-3.5 justify-center text-live">
          <Ring />
        </span>
      )}
      {check.name}
      <span className="ml-auto meta-size text-muted-foreground num">
        {time}
      </span>
    </li>
  )
}

const TONES = {
  fail: "text-fail",
  pass: "text-pass",
  live: "text-live",
} as const

/** Parts of a line with their colors, joined with " · ". */
function Toned({ parts }: { parts: readonly TonedPart[] }) {
  return parts.map((part, index) => (
    <React.Fragment key={part.text}>
      {index > 0 && " · "}
      {part.tone === null ? (
        part.text
      ) : (
        <span className={TONES[part.tone]}>{part.text}</span>
      )}
    </React.Fragment>
  ))
}

/**
 * A sum of a section head on one line. A part that has no room wraps whole
 * to a second line that the box clips, with each part after it, so the
 * head shows the first parts and a screen reader still reads them all. The
 * empty first item, one line high, lets the first part wrap too.
 */
function WrappedSum({ parts }: { parts: readonly TonedPart[] }) {
  return (
    <span className="flex h-lh min-w-0 flex-wrap content-start justify-end overflow-hidden meta-size">
      <span aria-hidden className="h-lh" />
      {parts.map((part, index) => (
        <span key={part.text} className="whitespace-pre">
          {index > 0 && " · "}
          <span className={part.tone === null ? undefined : TONES[part.tone]}>
            {part.text}
          </span>
        </span>
      ))}
    </span>
  )
}

/** The state of an open pull request in a few words: "test failed". */
export function openPullRequestWord(
  pr: PullRequestItem["pr"],
  state: PullRequestPanelState,
): string {
  if (pr.draft) return "Draft"
  if (pr.merge === "conflicts") return "Conflicts"
  if (state === "running") return "Checks run"
  const failed = pr.checks.find((check) => check.state === "failed")
  return failed === undefined ? "Ready" : `${failed.name} failed`
}

function OpenCard({
  item: { pr, state, fixTurn },
  repository,
  now,
  onCommand,
  canStop,
  pending,
}: {
  item: PullRequestItem
  repository: string | undefined
  now: number
  onCommand: (command: PanelCommand) => void
  canStop: boolean
  /** A command of the panel is in flight: its buttons wait. */
  pending: boolean
}) {
  const machine = useOwnMachine()
  const failed = pr.checks.find((check) => check.state === "failed")
  const line = checkLine(pr)
  const box = fixBox(pr, state)
  const url = pullRequestUrl(pr.repository ?? repository, pr.number)
  const action = pullRequestAction({ pr, state })
  const word = openPullRequestWord(pr, state)
  // Auto-fix of this pull request (tools for threads issue 07). A source that
  // sends no `autoFix` has none, so the card shows no switch.
  const fix =
    pr.state === "open" && pr.repository && pr.autoFix !== undefined
      ? { repository: pr.repository, number: pr.number, on: pr.autoFix }
      : null
  return (
    <div
      data-slot="thread-panel-card"
      className="my-1 flex flex-col gap-2 rounded-lg border bg-card px-3.25 py-3"
    >
      <div className="flex items-start gap-1.5 text-muted-foreground">
        <span className="flex h-5 shrink-0 items-center">
          <PrIcon state={state} muted />
        </span>
        {/* The state word is the key fact, so it never gives way to the
            number. When the line has no room for it whole (a long check
            name at a phone width), it wraps to its own line under the
            number. Only a word wider than the card ends in an ellipsis,
            and its title gives it whole. */}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
          <b className="flex h-5 shrink-0 items-center font-semibold text-foreground num">
            #{pr.number}
          </b>
          <span
            className={cn(
              "min-w-0 truncate text-xs leading-5 font-medium",
              state === "running"
                ? "text-live"
                : failed
                  ? "text-fail"
                  : "text-pass",
            )}
            title={word}
          >
            {word}
          </span>
        </span>
        {url !== null && (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open #${pr.number} on GitHub`}
            className="mt-px inline-flex shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ExternalLinkIcon className="size-3.5" />
          </a>
        )}
      </div>
      {/* oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets the card title here, between two steps of the scale */}
      <p className="text-[13.5px] leading-4.75 font-medium">{pr.title}</p>
      {pr.checks.length > 0 && (
        <Collapsible>
          <div aria-hidden className="mt-0.5 flex h-1 gap-0.75">
            {pr.checks.map((check) => (
              <i
                key={check.name}
                className={cn(
                  "flex-1 rounded-full",
                  check.state === "passed"
                    ? "bg-pass"
                    : check.state === "failed"
                      ? "bg-fail"
                      : "animate-pulse bg-live motion-reduce:animate-none",
                )}
              />
            ))}
          </div>
          <CollapsibleTrigger
            render={
              // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
              <button
                type="button"
                className="group/checks -mx-1.25 mt-2 flex min-h-5 w-[calc(100%+10px)] items-center gap-1.5 rounded px-1.25 text-left text-xs text-muted-foreground hover:bg-muted"
              />
            }
          >
            <span>{line !== null && <Toned parts={line} />}</span>
            <ChevronDownIcon className="ml-auto size-3 transition-transform duration-150 group-data-[panel-open]/checks:rotate-180 motion-reduce:transition-none" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="flex flex-col">
              {pr.checks.map((check) => (
                <CheckRow key={check.name} check={check} now={now} />
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
      {box !== null && (
        <div
          className={cn(
            "flex items-start gap-2 rounded-md px-2.5 py-2 leading-4.25 text-soft-foreground",
            box.who === "agent" ? "bg-live-soft" : "bg-attn-soft",
          )}
        >
          {box.who === "agent" ? (
            <Ring className="mt-[3px] text-live" />
          ) : (
            <i className="mt-1.5 inline-block size-1.5 shrink-0 rounded-full bg-attn-dot" />
          )}
          <span>
            <b className="font-semibold text-foreground">{box.lead}</b>{" "}
            {box.text}
          </span>
        </div>
      )}
      {fix !== null && (
        <div className="flex h-5 items-center justify-between text-xs text-muted-foreground">
          Fix failed checks
          <Switch
            size="sm"
            aria-label={`Fix failed checks of #${pr.number}`}
            checked={fix.on}
            disabled={pending}
            onCheckedChange={(on) => onCommand({ type: "pr.fix", ...fix, on })}
          />
        </div>
      )}
      {(state === "agent-fixing" || state === "waits-on-you") && (
        <div className="mt-1 flex gap-1.5 [&>*]:flex-1">
          {state === "agent-fixing" && fixTurn !== null && (
            <Button
              variant="outline"
              size="sm"
              disabled={!canStop || pending}
              onClick={() =>
                onCommand({
                  type: "turn.cancel",
                  turn: fixTurn,
                  ...(fix?.on ? { fix } : {}),
                })
              }
            >
              Stop the fix
            </Button>
          )}
          {state === "waits-on-you" && (
            <Button
              size="sm"
              // A second click while the first is in flight would queue a
              // second fix message.
              disabled={pending}
              onClick={() => onCommand(askToFixCommand(pr))}
            >
              Ask to fix #{pr.number}
            </Button>
          )}
        </div>
      )}
      {action && (
        <Button
          size="sm"
          // A label longer than the card ("Merges when green on this Mac" at
          // a phone width) wraps inside the button, never past the card. One
          // line keeps the 28px of the sm size.
          // oxlint-disable-next-line shadcn/no-restyle -- the sm size cannot wrap: a 20px line and 3px padding give its 28px at one line and grow with a second
          className="h-auto min-h-7 py-0.75 text-center leading-5 whitespace-normal"
          variant={
            action.type === "pr.merge" && action.when === "off"
              ? "outline"
              : "default"
          }
          disabled={pending}
          onClick={() => onCommand(action)}
        >
          {action.type === "pr.ready" ? (
            "Ready for review"
          ) : action.when === "off" ? (
            // One inline run, so a wrapped label takes the whole width of
            // the button and not the column beside the icon.
            <span>
              <CheckIcon className="mr-0.5 inline size-3.5 align-middle" />
              {pr.mergeWhenGreenBy === "runner"
                ? `Merges when green on ${machine.inline}`
                : "Merges when green"}
            </span>
          ) : action.when === "green" ? (
            "Merge when green"
          ) : (
            <>
              <GitMergeIcon />
              Merge #{pr.number}
            </>
          )}
        </Button>
      )}
    </div>
  )
}

function PrRow({
  item: { pr, state },
  onOpen,
}: {
  item: PullRequestItem
  onOpen: ((number: number) => void) | null
}) {
  const inner = (
    <>
      <PrIcon state={state} />
      <b
        className={cn(
          "shrink-0 font-semibold num",
          state === "merged"
            ? "font-medium text-muted-foreground"
            : "text-foreground",
        )}
      >
        #{pr.number}
      </b>
      <span className="min-w-0 flex-1 truncate">{pr.title}</span>
      <span
        className={cn(
          "shrink-0 meta-size text-muted-foreground",
          state === "waits-on-you" && "font-medium text-attn",
          state === "agent-fixing" && "text-live",
          state === "ready" && "text-pass",
        )}
      >
        {pullRequestRowWord(state)}
      </span>
    </>
  )
  const row =
    "-mx-2 flex h-[30px] min-w-0 items-center gap-1.75 rounded-md px-2 text-left text-soft-foreground"
  return onOpen === null ? (
    <div className={cn(row, state === "merged" && "text-muted-foreground")}>
      {inner}
    </div>
  ) : (
    <button
      type="button"
      title={pr.title}
      onClick={() => onOpen(pr.number)}
      className={cn(row, OVER_TOUCH_AREA, "w-[calc(100%+16px)] hover:bg-muted")}
    >
      {inner}
    </button>
  )
}

/** A command that the panel sends, less its id and its thread. */
type PanelCommand =
  | NonNullable<ReturnType<typeof pullRequestAction>>
  | {
      type: "turn.cancel"
      /** The fix turn of the pull request. */
      turn: string
      fix?: { repository: string; number: number }
    }
  | { type: "message.send"; text: string }
  | { type: "pr.fix"; repository: string; number: number; on: boolean }

function PullRequests({
  panel,
  onPick,
  repository,
  now,
  onCommand,
  canStop,
  pending,
  why,
}: {
  panel: PullRequestPanel
  onPick: (number: number) => void
  repository: string | undefined
  now: number
  onCommand: (command: PanelCommand) => void
  canStop: boolean
  pending: boolean
  /** Null while the first read of the changes runs. */
  why: string | null
}) {
  if (panel.count === 0) {
    return (
      <section
        aria-label="Pull requests"
        className="flex flex-col gap-1 rounded-lg border px-3.25 py-3"
      >
        <p className="text-ui font-medium">No pull request yet</p>
        <p className="text-xs text-muted-foreground">
          {why ?? (
            <Skeleton render={<span />} className="box-decoration-clone">
              <span className="invisible">{shipWhy({ kind: "none" })}</span>
            </Skeleton>
          )}
        </p>
      </section>
    )
  }
  const sum = pullRequestSum(panel)
  const merged = panel.merged.map((item) => (
    <PrRow key={item.pr.number} item={item} onOpen={null} />
  ))
  return (
    <section aria-label="Pull requests" className="flex flex-col gap-0.5">
      <SectionLabel
        count={panel.count}
        end={sum.length === 0 ? undefined : <WrappedSum parts={sum} />}
      >
        Pull requests
      </SectionLabel>
      {/* The open card keeps its place in the list (round 12). */}
      {panel.items.map((item) =>
        item === panel.open ? (
          <OpenCard
            // A new card opens with its checks folded.
            key={item.pr.number}
            item={item}
            repository={repository}
            now={now}
            onCommand={onCommand}
            canStop={canStop}
            pending={pending}
          />
        ) : (
          <PrRow key={item.pr.number} item={item} onOpen={onPick} />
        ),
      )}
      {panel.merged.length > 0 &&
        (panel.mergedOpen ? (
          merged
        ) : (
          <Collapsible>
            <CollapsibleTrigger
              render={
                // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
                <button
                  type="button"
                  className="group/merged relative z-1 -mx-2 flex h-[30px] w-[calc(100%+16px)] items-center gap-1.75 rounded-md px-2 text-muted-foreground hover:bg-muted"
                />
              }
            >
              <GitMergeIcon className="size-3.5" />
              <b className="font-semibold text-foreground">
                {panel.merged.length} merged
              </b>
              <ChevronDownIcon className="ml-auto size-3.5 transition-transform duration-150 group-data-[panel-open]/merged:rotate-180 motion-reduce:transition-none" />
            </CollapsibleTrigger>
            <CollapsibleContent className="flex flex-col">
              {merged}
            </CollapsibleContent>
          </Collapsible>
        ))}
    </section>
  )
}

// --- Changes ------------------------------------------------------------------

/**
 * The room that a quoted name row needs for its marks in words: the 40px
 * floor of the name, the 74px "quoted name" mark, and the dot and the
 * "new" or "deleted" mark of the row, with their gaps, plus 2px. Each sum
 * is rounded up to the 0.25rem grid, so the slack is 2px to 4px: do not
 * take it off. Under it, every mark of the row is a 24px icon pill. The
 * name is the only part of the box that shrinks, so it gets the rest of
 * the box: 40px or more while the box holds the floor and the pills, less
 * when wide counts or "folder not readable" take the room. The marks do
 * not paint over the next part while the box holds them: 30px plain, 42px
 * with the dot, 60px with a "new" or "deleted" pill, 72px with both. Every
 * row that the runner makes has that room in a 195px sheet. The class
 * names are whole, so Tailwind finds them.
 */
const QUOTED_ROOM = {
  plain: {
    text: "@max-[7.75rem]/marks:hidden",
    icon: "@max-[7.75rem]/marks:flex",
  },
  dot: {
    text: "@max-[8.5rem]/marks:hidden",
    icon: "@max-[8.5rem]/marks:flex",
  },
  new: {
    text: "@max-[10rem]/marks:hidden",
    icon: "@max-[10rem]/marks:flex",
  },
  dotNew: {
    text: "@max-[10.75rem]/marks:hidden",
    icon: "@max-[10.75rem]/marks:flex",
  },
  deleted: {
    text: "@max-[11rem]/marks:hidden",
    icon: "@max-[11rem]/marks:flex",
  },
  dotDeleted: {
    text: "@max-[11.75rem]/marks:hidden",
    icon: "@max-[11.75rem]/marks:flex",
  },
} as const

function quotedRoom(dot: boolean, file: ChangedFile) {
  if (file.isDeleted) return QUOTED_ROOM[dot ? "dotDeleted" : "deleted"]
  if (file.isNew) return QUOTED_ROOM[dot ? "dotNew" : "new"]
  return QUOTED_ROOM[dot ? "dot" : "plain"]
}

/**
 * The "quoted name" mark: the words, or a 24px quote pill when the name
 * box of the row has no room for them (a container query, so the mark is
 * never cut). A hover or the focus shows its meaning. A press does what the
 * rest of the row does.
 */
function QuotedMark({
  room,
  onPress,
}: {
  room: { text: string; icon: string }
  onPress: (event: React.MouseEvent<HTMLButtonElement>) => void
}) {
  const means = React.useId()
  return (
    <Tooltip>
      <TooltipTrigger
        delay={300}
        render={
          // The empty title hides the title of the row (the path), so a
          // hover shows one tooltip.
          <button
            type="button"
            data-slot="thread-panel-quoted"
            aria-label="quoted name"
            aria-describedby={means}
            title=""
            onClick={onPress}
            className="group/mark relative flex h-6 min-w-6 shrink-0 cursor-default items-center justify-center outline-none"
          />
        }
      >
        <span
          className={cn(
            "h-4 rounded px-1 meta-size leading-4 whitespace-nowrap group-focus-visible/mark:ring-2 group-focus-visible/mark:ring-ring/50",
            QUIET_MARK,
            room.text,
          )}
        >
          quoted name
        </span>
        <span
          aria-hidden
          className={cn(
            "hidden h-4 w-6 items-center justify-center rounded group-focus-visible/mark:ring-2 group-focus-visible/mark:ring-ring/50",
            QUIET_MARK,
            room.icon,
          )}
        >
          <QuoteIcon className="size-3" />
        </span>
      </TooltipTrigger>
      <span id={means} hidden>
        {QUOTED_MEANS}
      </span>
      <TooltipContent>{QUOTED_MEANS}</TooltipContent>
    </Tooltip>
  )
}

function FileRow({
  file,
  view,
  onReview,
}: {
  file: ChangedFile
  view: ChangesView
  onReview: (search: ReviewSearch) => void
}) {
  // A quoted name is one piece: its quotes wrap the folder too.
  const { name, folder } = file.unreadable
    ? { name: file.path, folder: "" }
    : splitPath(file.path)
  // The runner leaves the mark off a row of a closed folder whose file the
  // index holds as in HEAD. A staged removal or edit there keeps it.
  const open = view === "branch" && file.uncommitted
  // The editor cannot open a file that is gone, a quoted name, or a file
  // in a folder that the runner cannot search.
  const shut = file.isDeleted || file.unreadable || file.unsearchable
  // "Open in" (desktop shell issue 17): in the shell, for a thread of this
  // Mac. The path is relative to the top of the repository. A click on the
  // rest of the row opens the review at the file.
  const openPath = React.useContext(OpenPathContext)
  const dot = open && (
    <span
      role="img"
      aria-label="not committed"
      data-slot="thread-panel-uncommitted"
      className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60"
    />
  )
  // A quoted name row swaps all its marks to pills at one width.
  const room = file.unreadable ? quotedRoom(open, file) : undefined
  const marks = (
    <>
      {file.isNew && <FileMark tone="pass" word="new" room={room} />}
      {file.isDeleted && <FileMark tone="fail" word="deleted" room={room} />}
    </>
  )
  const review = (event: React.MouseEvent<HTMLButtonElement>) => {
    // Safari gives a pressed button no focus, and the focus comes back here
    // when the review closes.
    event.currentTarget.focus()
    onReview({ changes: view, file: file.path })
  }
  return (
    <li
      title={open ? `${file.path} · not committed` : file.path}
      className="group/file relative -mx-1.5 flex h-7 items-center gap-1.5 rounded-md px-1.5 hover:bg-sidebar-accent/60 pointer-coarse:h-11"
    >
      {/* Under the two buttons of the row, so no button holds a button. */}
      <button
        type="button"
        data-slot="thread-panel-review-file"
        aria-label={`Review ${file.path}`}
        onClick={review}
        className="absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
      />
      {file.unreadable ? (
        /* A quoted name has no folder. Its name box is a container, so the
           marks show whole or as pills (QUOTED_ROOM). The name is the only
           part that shrinks, so it gets what the marks leave. No clip: it
           would cut the pills. */
        <span className="@container/marks flex min-w-0 flex-1 items-center gap-1.5">
          <span className="min-w-0 truncate font-mono text-xs">{name}</span>
          {dot}
          <span data-slot="thread-panel-unreadable" className="contents">
            {room && <QuotedMark room={room} onPress={review} />}
          </span>
          {marks}
        </span>
      ) : (
        <>
          {/* A name with its marks can be wider than a phone row. The name
              gives way, never the counts. It takes at most 62%. */}
          <span className="max-w-[62%] min-w-0 truncate font-mono text-xs">
            {name}
          </span>
          {dot}
          {marks}
        </>
      )}
      {/* No empty folder, so its gap goes to the name and the marks. The
          folder shows a stub of at least 28px with an ellipsis, or none:
          under 28px it wraps to a second line that the box clips, so a
          screen reader still reads it. The empty first item, one line
          high, lets it wrap, and the negative margin gives its gap back to
          the name. */}
      {folder !== "" && (
        <span className="-ml-1.5 flex h-lh min-w-0 flex-1 flex-wrap content-start overflow-hidden meta-size text-muted-foreground">
          <span aria-hidden className="h-lh" />
          <span className="ml-1.5 grow basis-7 truncate">{folder}</span>
        </span>
      )}
      {/* It stands with nothing in it too, so the button after it keeps its
          place at the end of the row. */}
      <span
        data-slot={file.unsearchable ? "thread-panel-unsearchable" : undefined}
        className="ml-auto flex shrink-0 items-center"
      >
        <FileCounts says file={file} />
      </span>
      {openPath !== null &&
        (shut ? (
          <span aria-hidden className="size-6 shrink-0" />
        ) : (
          <span className="relative flex shrink-0 opacity-0 group-hover/file:opacity-100 focus-within:opacity-100">
            <Button
              variant="ghost"
              size="icon-xs"
              data-slot="thread-panel-open-file"
              aria-label={`Open ${name} in the editor`}
              onClick={() => openPath({ path: file.path, base: "top" })}
            >
              <ExternalLinkIcon />
            </Button>
          </span>
        ))}
    </li>
  )
}

/** The switch of the two views, under the label, as in the Codex app. */
function ViewSwitch({
  view,
  base,
  onPick,
}: {
  view: ChangesView
  base: string
  onPick: (view: ChangesView) => void
}) {
  // Under 12rem (a 195px phone sheet) the switch is wider than the panel,
  // and a tap scrolled the sheet sideways to show the item. There the items
  // take a narrower pad. On a touch screen an item takes taps in 44px: the
  // room between the branch line and the first file.
  return (
    <div className="@container mb-1.5 [&_[data-choice]]:@max-[12rem]:px-1 [&_[data-choice]]:pointer-coarse:after:absolute [&_[data-choice]]:pointer-coarse:after:inset-x-0 [&_[data-choice]]:pointer-coarse:after:-top-3.25 [&_[data-choice]]:pointer-coarse:after:-bottom-2.25">
      <ChoiceControl
        label="Changes to show"
        value={view}
        choices={[
          {
            value: "branch",
            label: "Branch",
            title: `Each change since the branch left ${base}`,
          },
          {
            value: "uncommitted",
            label: "Uncommitted",
            title: "The changes that are not committed",
          },
        ]}
        onChange={onPick}
      />
    </div>
  )
}

/** The warning mark of a read that failed. */
export function FailedMark() {
  return (
    <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-attn" />
  )
}

/** The least safety wait of the runner (thread protocol spec 5.3). */
const RETRY_WAIT_MS = 5_000

/**
 * The ms left until `at`, on the clock of the runner, read from `Date.now()`
 * at each change of `at` and at each whole second left, so "5s" shows for a
 * 5s wait. Null once `at` is more than one wait in the past: the runner
 * is offline and tries nothing.
 */
function useLeftMs(at: number, offsetMs: number): number | null {
  const left = React.useCallback(
    () => at - (Date.now() + offsetMs),
    [at, offsetMs],
  )
  const [ms, setMs] = React.useState(left)
  // A layout effect, so no frame shows the count of the frame before.
  React.useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const step = () => {
      const now = left()
      setMs(now)
      if (now < -RETRY_WAIT_MS) return
      // Wake just past the next whole second left, or past the hide time.
      const wait = now > 0 ? (now % 1000) + 1 : now + RETRY_WAIT_MS + 1
      timer = setTimeout(step, wait)
    }
    step()
    return () => clearTimeout(timer)
  }, [left])
  return ms < -RETRY_WAIT_MS ? null : ms
}

/**
 * "Tries again in 5s", by the clock of the runner (`retryAt` is on it). The
 * runner reads again at most `safetyMaxMs` (60s) later, so a far time from a
 * clock that jumped shows as 60s.
 */
export function RetryIn({ at, offsetMs }: { at: number; offsetMs: number }) {
  const ms = useLeftMs(at, offsetMs)
  if (ms === null) return null
  const seconds = Math.min(60, Math.ceil(ms / 1000))
  return (
    <p className="meta-size num">
      {seconds > 0 ? `Tries again in ${seconds}s` : "Tries again now"}
    </p>
  )
}

/**
 * The cause of a failed read, opened in full by a tap, a hover, or Enter
 * on focus: the text it holds can be cut to fit (`children`).
 */
function FailureCause({
  reason,
  label,
  className,
  focusLost,
  children,
}: {
  reason: string
  /** The name of the control for a screen reader. */
  label: string
  className?: string
  /** Moves focus to the Changes section, after the cause that held it goes. */
  focusLost: () => void
  children: React.ReactNode
}) {
  const trigger = React.useRef<HTMLButtonElement>(null)
  const popup = React.useRef<HTMLDivElement>(null)
  // A good read removes the cause. When focus was on it or in its popover,
  // it goes to the Changes section, not to the page body. A layout cleanup
  // runs before React takes the nodes out of the page.
  React.useLayoutEffect(() => {
    const own = [trigger, popup]
    return () => {
      const active = document.activeElement
      if (own.some((each) => each.current?.contains(active) === true)) {
        focusLost()
      }
    }
  }, [focusLost])
  return (
    <Popover>
      <PopoverTrigger
        ref={trigger}
        openOnHover
        delay={300}
        render={
          <button
            type="button"
            data-slot="thread-panel-changes-cause"
            aria-label={label}
            className={cn(
              "cursor-default rounded text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
              className,
            )}
          />
        }
      >
        {children}
      </PopoverTrigger>
      <PopoverContent
        ref={popup}
        fit
        side="top"
        aria-label="Why the read failed"
        className="max-w-[min(18rem,calc(100vw-2rem))]"
      >
        <p className="meta-size wrap-anywhere">{reason}</p>
      </PopoverContent>
    </Popover>
  )
}

/** The wait before the live region of the Changes part gets its text. */
const LIVE_TEXT_MS = 50

/**
 * What a screen reader says when a read fails. It sits above the parts
 * that remount, and it fills in after it mounts, so a reader says the cause
 * when the panel opens on a failed read too.
 */
function ChangesStatus({
  error,
  reading,
}: {
  error: ChangesError | null
  reading: boolean
}) {
  const text =
    error === null
      ? ""
      : reading
        ? `Can’t read changes. ${error.reason}`
        : `Could not read the changes. The list may be old. ${error.reason}`
  // The region mounts empty and gets its text after, as a reader says only
  // a change of a live region. The effect of a click runs before the paint,
  // so the text waits 50ms: a frame with the empty region comes between.
  // A timer, not animation frames, so a hidden window gets the text too.
  const region = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const timer = setTimeout(() => {
      if (region.current !== null) region.current.textContent = text
    }, LIVE_TEXT_MS)
    return () => clearTimeout(timer)
  }, [text])
  return <div ref={region} role="status" className="sr-only" />
}

/**
 * Reserve the switch and three rows until the first read succeeds. A read
 * that failed says what git refused in the same room, so nothing moves
 * (spec 5.7). A runner from before `changesError` sends no cause: after
 * 15s, a notice fills the switch slot, and the rows stay in place.
 */
function PendingChanges({
  reading,
  error,
  offsetMs,
  focusLost,
}: {
  reading: boolean
  error: ChangesError | null
  focusLost: () => void
  offsetMs: number
}) {
  // Each time a cause goes (a reconnect clears it), the 15s start again, so
  // the skeleton shows first, not the notice of an older runner.
  const failed = reading && error !== null
  const [wasFailed, setWasFailed] = React.useState(failed)
  const [round, setRound] = React.useState(0)
  if (wasFailed !== failed) {
    setWasFailed(failed)
    if (!failed) setRound(round + 1)
  }
  // Allow two 2s reads and the first 10s retry wait.
  const [delayedRound, setDelayedRound] = React.useState(-1)
  React.useEffect(() => {
    if (!reading) return
    const timer = setTimeout(() => setDelayedRound(round), 15_000)
    return () => clearTimeout(timer)
  }, [reading, round])
  const delayed = delayedRound === round
  return (
    // The height of the skeleton (28 + 6 + 3 × 28px) in each state, so the
    // sections below stay in place when a cause comes or goes.
    <div
      data-slot="thread-panel-changes-skeleton"
      className="flex h-[118px] flex-col"
    >
      {/* `ChangesStatus` says the label and the cause to a screen reader. */}
      <div className="flex min-h-0 flex-col">
        {failed ? (
          <>
            <p
              data-slot="thread-panel-changes-failed"
              className="mb-1.5 flex h-7 shrink-0 items-center gap-1.5 text-foreground"
            >
              <FailedMark />
              Can’t read changes.
            </p>
            {/* Three lines at most, so nothing below moves. A tap or Enter
                opens the whole cause. */}
            <FailureCause
              reason={error.reason}
              label={error.reason}
              className="min-h-0"
              focusLost={focusLost}
            >
              <span className="line-clamp-3 text-pretty wrap-anywhere text-muted-foreground">
                {error.reason}
              </span>
            </FailureCause>
          </>
        ) : delayed ? (
          <p className="mb-1.5 flex h-7 items-center text-muted-foreground">
            Couldn’t read changes yet.
          </p>
        ) : (
          <Skeleton className="mb-1.5 h-7 w-[172px]" />
        )}
      </div>
      {failed ? (
        <div className="mt-1 text-muted-foreground">
          <RetryIn at={error.retryAt} offsetMs={offsetMs} />
        </div>
      ) : (
        [0, 1, 2].map((row) => (
          <div
            key={row}
            className="flex h-7 items-center gap-1.5 pointer-coarse:h-11"
          >
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-3 w-14" />
            <Skeleton className="ml-auto h-3 w-10" />
          </div>
        ))
      )}
    </div>
  )
}

function Changes({
  changes,
  place,
  error,
  offsetMs,
  reviewUrl,
  step,
  stepPending,
  onStep,
  onReview,
}: {
  changes: PlaceChanges | "reading" | undefined | null
  /** Where the thread works, for the branch until the first read. */
  place: ThreadPlace | undefined
  /** Why the last read failed, or null when it succeeded. */
  error: ChangesError | null
  /** The clock of the runner less the clock of the page, in ms. */
  offsetMs: number
  reviewUrl: string | null
  /** The owner's next git step (owner git spec 5.1). */
  step: GitStep
  /** A step command is on its way. */
  stepPending: boolean
  onStep: (id: GitStepId) => void
  /** Opens the review of the changes. */
  onReview: (search: ReviewSearch) => void
}) {
  const [picked, setPicked] = React.useState<ChangesView | null>(null)
  const panel = changesPanel(changes === null ? "reading" : changes, picked)
  const list = panel.reading ? null : panel.list
  const sum = list === null ? null : changesSum(list)
  const hasFiles = list !== null && list.files.length > 0
  const shown = step.kind === "step" ? step : null
  const line = step.kind === "blocked" ? step.line : (shown?.waits ?? null)
  const branch = branchLines(changes, place)
  const section = React.useRef<HTMLElement>(null)
  // Runs while the cause is still in the page, so focus never falls to the
  // body, and no focus trap moves it elsewhere first.
  const focusLost = React.useCallback(() => {
    section.current?.focus({ preventScroll: true })
  }, [])
  return (
    <section
      ref={section}
      aria-label="Changes"
      tabIndex={-1}
      data-slot="thread-panel-changes"
      data-panel="changes"
      className="@container/changes flex flex-col outline-none"
    >
      <SectionLabel
        end={
          !hasFiles && reviewUrl === null && shown === null ? undefined : (
            <>
              {/* Under 15rem (a 195px phone sheet) the sum and "Open PR"
                  do not fit on the one line: the sum gives way, as each
                  row has its counts. */}
              {hasFiles && sum !== null && (
                <Counts
                  added={sum.added}
                  removed={sum.removed}
                  className={cn(
                    COUNTS,
                    reviewUrl !== null && "@max-[15rem]/changes:hidden",
                  )}
                />
              )}
              {shown !== null && (
                <button
                  type="button"
                  data-slot="thread-panel-git-step"
                  data-step={shown.id}
                  aria-disabled={shown.waits !== null || stepPending}
                  onClick={() => {
                    if (shown.waits === null && !stepPending) onStep(shown.id)
                  }}
                  className={cn(
                    HEAD_TOUCH_AREA,
                    "-mr-1.5 inline-flex h-5 items-center rounded px-1.5 font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                    (shown.waits !== null || stepPending) &&
                      "cursor-default opacity-50 hover:bg-transparent",
                  )}
                >
                  {shown.label}
                </button>
              )}
              {hasFiles && !panel.reading && (
                <button
                  type="button"
                  data-slot="thread-panel-open-review"
                  title="Review the changes"
                  onClick={(event) => {
                    event.currentTarget.focus()
                    onReview({ changes: panel.view })
                  }}
                  className={cn(
                    HEAD_TOUCH_AREA,
                    "-mr-1.5 inline-flex h-5 shrink-0 items-center rounded px-1.5 font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                  )}
                >
                  Review
                </button>
              )}
              {reviewUrl !== null && (
                <a
                  href={reviewUrl}
                  target="_blank"
                  rel="noreferrer"
                  data-slot="thread-panel-review"
                  className={cn(
                    HEAD_TOUCH_AREA,
                    "-mr-1.5 inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 font-medium whitespace-nowrap text-foreground hover:bg-muted",
                  )}
                >
                  Open PR
                  <ExternalLinkIcon className="size-3" />
                </a>
              )}
            </>
          )
        }
      >
        Changes
      </SectionLabel>
      {branch !== null && <PanelBranch {...branch} />}
      {line !== null && (
        <p
          data-slot="thread-panel-git-line"
          className="mb-1 text-xs text-muted-foreground"
        >
          {line}
        </p>
      )}
      <ChangesStatus error={error} reading={panel.reading} />
      {panel.reading ? (
        <PendingChanges
          key={changes === null ? "waiting" : "reading"}
          reading={changes === "reading"}
          error={error}
          offsetMs={offsetMs}
          focusLost={focusLost}
        />
      ) : (
        <>
          {panel.base !== null && (
            <ViewSwitch
              view={panel.view}
              base={panel.base}
              onPick={setPicked}
            />
          )}
          {/* The rows move down once, when the error comes (spec 5.7). A
              tap or Enter on the line opens the cause. */}
          {error !== null && (
            <FailureCause
              reason={error.reason}
              label="Could not read the changes. The list may be old. Show why."
              focusLost={focusLost}
              // 11px with tight lines: one line in a 300px panel, two in
              // the phone sheet at 195px, and 28px in both.
              className="flex min-h-7 w-full items-center gap-1.5 meta-size leading-tight text-muted-foreground"
            >
              <FailedMark />
              <span data-slot="thread-panel-changes-old">
                Could not read the changes. The list may be old.
              </span>
            </FailureCause>
          )}
          {panel.list.files.length === 0 ? (
            <p className="py-0.5 text-muted-foreground">{panel.empty}</p>
          ) : (
            <ul className="flex flex-col">
              {panel.list.files.map((file) => (
                <FileRow
                  key={`${file.unreadable ? "u:" : "p:"}${file.path}`}
                  file={file}
                  view={panel.view}
                  onReview={onReview}
                />
              ))}
            </ul>
          )}
          {panel.list.more > 0 && (
            <p className="py-0.5 meta-size text-muted-foreground">
              {panel.list.more === 1
                ? "1 more file"
                : `${panel.list.more} more files`}
            </p>
          )}
        </>
      )}
    </section>
  )
}

/**
 * The Changes section with the owner's git step and its dialogs (owner git
 * spec 5.1 to 5.5). "Push" sends its command at once. "Commit" and "Create
 * PR" open a dialog. The result shows as the next step and the emptied
 * list: no toast, because the receipt holds no commit id and no number.
 */
function GitChanges({
  client,
  threadId,
  session,
  openPullRequest,
  github,
  mergedHeads,
  threadPlace,
  offsetMs,
  reviewUrl,
}: {
  client: ProtocolClient
  threadId: string
  session: ThreadLog["state"]
  openPullRequest: boolean
  /** The sign-in of `gh` on the machine of the thread. */
  github: GithubSignIn | "unknown"
  mergedHeads: readonly string[]
  /** Where the thread works, as its start or its summary says. */
  threadPlace: ThreadPlace | undefined
  /** The clock of the runner less the clock of the page, in ms. */
  offsetMs: number
  reviewUrl: string | null
}) {
  // null until the first session frame, undefined for a non-git folder.
  const changes = session === null ? null : session.changes
  const busy = session?.state === "running" || session?.state === "waiting"
  const found = gitStep(changes, {
    busy,
    openPullRequest,
    github,
    mergedHeads,
  })
  const foundAt = found.kind === "step" ? `${found.id} ${found.head}` : null
  // The step that went: it stays off until the next changes frame moves the
  // step or the head, so a second press sends nothing stale.
  const [sentAt, setSentAt] = React.useState<string | null>(null)
  const holding = sentAt !== null && sentAt === foundAt
  const { open: onReview } = useReviewRoute(threadId)
  const [dialog, setDialog] = React.useState<"commit" | "pr" | null>(null)
  const [pushing, setPushing] = React.useState(false)
  const [failure, setFailure] = React.useState<string | null>(null)
  const send = React.useCallback(
    (command: Command) => client.command(command),
    [client],
  )
  const head = found.kind === "step" ? found.head : null
  const at = foundAt
  const went = () => setSentAt(at)
  // A failure line belongs to one step at one head.
  const [failedAt, setFailedAt] = React.useState<string | null>(null)
  if (failure !== null && failedAt !== at) {
    setFailure(null)
    setFailedAt(null)
  }
  const fail = (text: string) => {
    setFailure(text)
    setFailedAt(at)
  }
  const onStep = (id: GitStepId) => {
    setFailure(null)
    if (id === "git-commit") setDialog("commit")
    else if (id === "pr-create") setDialog("pr")
    else if (head !== null) {
      setPushing(true)
      send({
        id: crypto.randomUUID(),
        thread: threadId,
        type: "git.push",
        head,
      })
        .then(
          (answer) => {
            if (answer.state === "refused") fail(answer.reason.message)
            else went()
          },
          (error: unknown) =>
            fail(error instanceof Error ? error.message : String(error)),
        )
        .finally(() => setPushing(false))
    }
  }
  const place = typeof changes === "object" && changes !== null ? changes : null
  const view = place === null ? null : changesPanel(place, "uncommitted")
  const uncommitted = view === null || view.reading ? [] : view.list.files
  // A turn that starts while a dialog is open turns its button off.
  const waits = busy
    ? found.kind === "step" && found.waits !== null
      ? found.waits
      : "The agent is working. Wait for the turn to end."
    : null
  return (
    <>
      <Changes
        changes={changes}
        place={threadPlace}
        error={session?.changesError ?? null}
        offsetMs={offsetMs}
        reviewUrl={reviewUrl}
        step={found}
        stepPending={pushing || holding}
        onStep={onStep}
        onReview={onReview}
      />
      {failure !== null && (
        <p role="alert" className="-mt-3 text-xs wrap-anywhere text-fail">
          {failure}
        </p>
      )}
      {place !== null && place.head !== undefined && (
        <>
          <CommitDialog
            open={dialog === "commit"}
            onOpenChange={(open) => setDialog(open ? "commit" : null)}
            thread={threadId}
            files={uncommitted}
            more={place.uncommitted.more}
            head={place.head}
            draft={session?.gitDraft}
            waits={waits}
            send={send}
            onSent={went}
          />
          <PullRequestDialog
            open={dialog === "pr"}
            onOpenChange={(open) => setDialog(open ? "pr" : null)}
            thread={threadId}
            head={place.head}
            base={place.branch?.base ?? null}
            branch={place.current ?? threadPlace?.branch ?? null}
            draft={session?.gitDraft}
            waits={waits}
            send={send}
            onSent={went}
          />
        </>
      )}
    </>
  )
}

// --- Child threads ------------------------------------------------------------

/**
 * One child thread. Its state and its age read the page clock: the clock of
 * the thread view stands still while the thread itself does no work.
 */
function ChildRow({
  child,
  model,
  models,
  onStop,
  stopping,
}: {
  child: ThreadRow
  model: string | null
  /** The models of the agent of this thread, with their names. */
  models: ModelChoices
  onStop: (child: ThreadRow, turn: string) => void
  /** The id of the child whose stop is on its way, or null. */
  stopping: string | null
}) {
  const turn = childStopTurn(child)
  const state = useChildState(child)
  const age = useClockValue((now) => childAge(child, now))
  return (
    <div
      data-slot="child-row"
      data-state={child.state}
      className="-mx-1.5 flex h-[30px] items-center rounded-md hover:bg-muted"
    >
      <Link
        to="/threads/$threadId"
        params={{ threadId: child.id }}
        className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className="inline-flex w-4 shrink-0 justify-center">
          <ChildMark state={state} />
        </span>
        <span className="min-w-0 flex-1 truncate">
          {titleOf(child)}
          {state !== null && (
            <span className="sr-only">, {childStateWords[state]}</span>
          )}
        </span>
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 meta-size text-muted-foreground",
            child.state === "running" && "text-live",
            child.state === "waiting" && "text-attn",
          )}
        >
          {child.model !== model && (
            <span className="rounded bg-muted px-1 text-muted-foreground">
              {/* The default of a child can differ: its own folder
                  and its own agent decide it. */}
              {modelNameIn(
                child.model === "" ? NO_MODELS : models,
                child.model,
              )}
            </span>
          )}
          {age}
        </span>
      </Link>
      {turn !== null && (
        <Button
          variant="ghost"
          size="xs"
          className="mr-0.5 shrink-0"
          aria-label={`Stop ${titleOf(child)}`}
          disabled={stopping !== null}
          onClick={() => onStop(child, turn)}
        >
          Stop
        </Button>
      )}
    </div>
  )
}

/**
 * The child threads, oldest start first. A row opens its child. "Stop"
 * sends `turn.cancel` with the turn of the summary of the child (spec 5.7),
 * so a late click cannot stop the next turn. A child with no turn in its
 * summary shows no Stop.
 */
function ChildThreads({
  threads,
  model,
  models,
  onStop,
  stopping,
}: {
  threads: readonly ThreadRow[]
  model: string | null
  /** The models of the agent of this thread, with their names. */
  models: ModelChoices
  onStop: (child: ThreadRow, turn: string) => void
  /** The id of the child whose stop is on its way, or null. */
  stopping: string | null
}) {
  if (threads.length === 0) return null
  return (
    <section aria-label="Child threads" className="flex flex-col">
      <SectionLabel count={threads.length}>Child threads</SectionLabel>
      {threads.map((child) => (
        <ChildRow
          key={child.id}
          child={child}
          model={model}
          models={models}
          onStop={onStop}
          stopping={stopping}
        />
      ))}
    </section>
  )
}

// --- Background tasks ---------------------------------------------------------

const TASK_ICONS = {
  shell: TerminalIcon,
  agent: BotIcon,
} as const

const TASK_KIND_WORDS = { shell: "Shell", agent: "Agent" } as const

/** A stop that did not take in its wait: the words, and the lines then. */
type LateStop = { text: string; lines: number }

/** What the stop lines need of a log entry. */
type LogLine = { event: { type: string } }

/**
 * The stop lines of a log. The type comes first, so a long log costs one
 * compare for each other entry.
 */
function stopLinesIn(entries: readonly LogLine[]): TaskStoppedEvent[] {
  return entries.flatMap((entry) => {
    if (entry.event.type !== "task.stopped") return []
    const parsed = taskStoppedEventSchema.safeParse(entry.event)
    return parsed.success ? [parsed.data] : []
  })
}

function stopLinesOf(entries: readonly LogLine[], task: string): number {
  return stopLinesIn(entries).filter((line) => line.task === task).length
}

/**
 * The waits that still hold: the task is listed and got no stop line
 * since. The same map when none went, so a render sets no state.
 */
function keptLate(
  late: ReadonlyMap<string, LateStop>,
  tasks: readonly { id: string }[] | undefined,
  lines: readonly TaskStoppedEvent[],
): ReadonlyMap<string, LateStop> {
  if (late.size === 0) return late
  const kept = new Map(
    [...late].filter(
      ([task, wait]) =>
        tasks?.some((one) => one.id === task) === true &&
        lines.filter((line) => line.task === task).length === wait.lines,
    ),
  )
  return kept.size === late.size ? late : kept
}

function withoutLate(
  late: ReadonlyMap<string, LateStop>,
  task: string,
): ReadonlyMap<string, LateStop> {
  if (!late.has(task)) return late
  const kept = new Map(late)
  kept.delete(task)
  return kept
}

/**
 * The live tasks of the agent in the background (thread screens issue 13),
 * from `tasks` of the summary: the kind, the description and the age. Stop
 * sends `task.stop`, and the row stays pending until the summary drops the
 * task. With no live task, the section does not show.
 *
 * The button keeps one width for "Stop" and "Stopping", so a click moves
 * nothing in the row. It stays focusable while it waits (`focusableWhenDisabled`),
 * so focus does not fall to the page; the panel moves it on when the row
 * leaves.
 */
function BackgroundTasks({
  rows,
  waiting,
  onStop,
  buttons,
  onFocusStop,
}: {
  rows: readonly TaskRow[]
  /** The tasks whose stop did not take in its wait. */
  waiting: ReadonlyMap<string, LateStop>
  onStop: (row: TaskRow) => void
  /** The Stop button of each row, by task id, for the focus move. */
  buttons: React.RefObject<Map<string, HTMLButtonElement>>
  /** The task whose Stop button has focus, or null. */
  onFocusStop: (task: string | null) => void
}) {
  if (rows.length === 0) return null
  return (
    <section
      aria-label="Background tasks"
      data-panel="background-tasks"
      className="flex flex-col"
    >
      <SectionLabel count={rows.length}>Background tasks</SectionLabel>
      {rows.map((row) => {
        const Icon = row.kind === null ? CircleDashedIcon : TASK_ICONS[row.kind]
        return (
          <div
            key={row.id}
            data-slot="task-row"
            data-kind={row.kind ?? undefined}
            data-stopping={row.stopping || undefined}
            aria-busy={row.stopping || undefined}
            className="-mx-1.5 flex h-[30px] items-center gap-2 rounded-md px-1.5"
          >
            <Icon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span
              title={row.description}
              className={cn(
                "min-w-0 flex-1 truncate",
                row.kind === "shell" && "font-mono meta-size",
                row.stopping && "text-muted-foreground",
              )}
            >
              {row.kind !== null && (
                <span className="sr-only">{TASK_KIND_WORDS[row.kind]}: </span>
              )}
              {row.description}
            </span>
            {/* The stop may still take: the row says the task runs, not
                that the stop failed. Both words take the same cell, so its
                width fits "Running" and the description never moves. */}
            <span
              data-slot="task-age"
              className="grid shrink-0 justify-items-end meta-size text-muted-foreground num"
            >
              <span
                className={cn(
                  "col-start-1 row-start-1",
                  waiting.has(row.id) && "invisible",
                )}
              >
                {row.age}
              </span>
              <span
                aria-hidden
                className={cn(
                  "col-start-1 row-start-1",
                  !waiting.has(row.id) && "invisible",
                )}
              >
                Running
              </span>
            </span>
            <Button
              ref={(button) => {
                if (button === null) buttons.current.delete(row.id)
                else buttons.current.set(row.id, button)
              }}
              variant="outline"
              size="xs"
              data-command="stop-task"
              aria-label={`${row.stopping ? "Stopping" : "Stop"} ${row.description}`}
              // Base UI keeps a disabled button in the tab order, and the
              // pointer reaches it no more while it waits.
              disabled={row.stopping}
              focusableWhenDisabled
              className="shrink-0 data-disabled:pointer-events-none"
              onFocus={() => onFocusStop(row.id)}
              onBlur={(event) => {
                // A blur of a button that leaves the page keeps the mark,
                // so the panel can move the focus on.
                if (event.currentTarget.isConnected) onFocusStop(null)
              }}
              onClick={() => onStop(row)}
            >
              {/* Both words take the same cell, so the width fits "Stopping". */}
              <span className="grid">
                <span
                  className={cn(
                    "col-start-1 row-start-1",
                    row.stopping && "invisible",
                  )}
                >
                  Stop
                </span>
                <span
                  aria-hidden
                  className={cn(
                    "col-start-1 row-start-1",
                    !row.stopping && "invisible",
                  )}
                >
                  Stopping
                </span>
              </span>
            </Button>
          </div>
        )
      })}
    </section>
  )
}

// --- Details ------------------------------------------------------------------

function Detail({
  label,
  children,
  className,
}: {
  label: string
  children: React.ReactNode
  className?: string
}) {
  return (
    <div className="flex h-[26px] items-center gap-2 text-muted-foreground">
      <dt>{label}</dt>
      <dd
        className={cn(
          "ml-auto min-w-0 truncate font-medium whitespace-nowrap text-soft-foreground",
          className,
        )}
      >
        {children}
      </dd>
    </div>
  )
}

export type ModelChoices = readonly { value: string; label: string }[]

export const NO_MODELS: ModelChoices = []

function Details({
  log,
  spentOfSummary,
  place,
  model,
  models,
  folder,
}: {
  log: ThreadLog
  /** The `spent` of the summary of the thread, when its source gives one. */
  spentOfSummary: ThreadSpent | undefined
  place: string
  model: string | null
  /** The models of the agent, with the names that the composer shows. */
  models: ModelChoices
  /** The "Show folder" of a thread with no folder, or null. */
  folder: React.ReactNode
}) {
  const tail = log.before !== null
  const spent = React.useMemo(
    () => threadSpent(spentOfSummary, log.entries, tail),
    [spentOfSummary, log.entries, tail],
  )
  const context = React.useMemo(
    () =>
      contextUse(log.entries, model === null ? null : modelIdOf(models, model)),
    [log.entries, model, models],
  )
  return (
    <section
      aria-label="Details"
      data-panel="details"
      className="flex flex-col"
    >
      <SectionLabel>Details</SectionLabel>
      <dl>
        <Detail label="Runs on">{place}</Detail>
        {model !== null && (
          <Detail label="Model">{modelNameIn(models, model)}</Detail>
        )}
        {/* A tail (thread protocol 5.13) holds only the last turns. With
            no `spent` in the summary, the row waits for the page that
            reaches `seq` 1. */}
        {spent !== null && (
          <Detail label="Spent" className="num">
            {spentText(spent)}
          </Detail>
        )}
        {context !== null && (
          <Detail
            label="Context"
            className="inline-flex items-center gap-2 num"
          >
            {context.share !== null && (
              <span
                role="meter"
                aria-label="Context used"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(context.share * 100)}
                data-warn={context.warn || undefined}
                className="inline-block h-1 w-11 shrink-0 overflow-hidden rounded-full bg-fg10"
              >
                <span
                  className={cn(
                    "block h-full w-(--share) rounded-full",
                    context.warn ? "bg-attn-dot" : "bg-foreground/45",
                  )}
                  style={
                    {
                      "--share": `${context.share * 100}%`,
                    } as React.CSSProperties
                  }
                />
              </span>
            )}
            {formatTokens(context.used)}
            {context.window !== null && ` / ${formatTokens(context.window)}`}
          </Detail>
        )}
        {/* Last: it comes after the others, so none of them moves. */}
        {folder}
      </dl>
    </section>
  )
}

/**
 * The own folder of a thread with no folder (no-folder threads spec 4.3).
 * Each new state of the thread reads it again: a turn writes files.
 */
function FolderDetail({
  client,
  threadId,
  place,
  thisMac,
  state,
}: {
  client: ProtocolClient
  threadId: string
  place: ThreadPlace | undefined
  thisMac: boolean
  state: string | undefined
}) {
  const { home } = useThreadHome({
    thread: threadId,
    place,
    client: () => Promise.resolve(client),
    part: "panel",
    state,
  })
  const folder = useShowFolder({ thread: threadId, home, thisMac })
  if (home === null) return null
  return (
    <Detail label="Folder" className="num">
      <button
        type="button"
        data-slot={SHOW_FOLDER}
        className="rounded-sm underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={folder.show}
      >
        Show folder · {filesText(home)}
      </button>
      {folder.dialog}
    </Detail>
  )
}

// --- The panel ----------------------------------------------------------------

/**
 * Why a thread has no pull request yet: a repository that can never have
 * one, then the GitHub sign-in of the runner (tools for threads spec 5.9),
 * then its open card and its state.
 */
function noPullRequestWhy(
  log: ThreadLog,
  turns: readonly ThreadTurn[],
  info: SourceInfo | null,
  github: GithubSignIn | "unknown",
  step: GitStep,
  machineKey: string,
): string | null {
  const changes = log.state?.changes
  if (typeof changes === "object" && changes.offGithub === true)
    return "Pull requests need an origin remote on github.com, such as git@github.com:owner/name.git."
  const machine = ownMachine(info?.name, machineKey).inline
  if (github === "signed_out")
    return `Sign in to GitHub with gh auth login on ${machine}.`
  if (github === "missing") return `Install the GitHub CLI (gh) on ${machine}.`
  switch (threadStatus(log, turns).kind) {
    case "approval":
      return "Waits for your approval to open one."
    case "question":
      return "Waits for your answer in the thread."
    case "waiting":
      return "Waits for you in the thread."
    case "working":
      return "The agent opens one when the work is done."
    default:
      // Before the first read, nobody knows what is left to ship.
      if (log.state === null || changes === "reading")
        return log.state?.changesError === undefined
          ? null
          : "Could not read the changes."
      return shipWhy(step)
  }
}

/** The way from the owner's git step of the Changes head to a pull request. */
function shipWhy(step: GitStep): string {
  if (step.kind === "none") return "Nothing to ship."
  if (step.kind === "step") {
    switch (step.id) {
      case "git-commit":
        return "Commit, push and open one under Changes."
      case "git-push":
        return "Push and open one under Changes."
      case "pr-create":
        return "Open one under Changes."
    }
  }
  switch (step.by) {
    case "operation":
      return "Finish the work in progress from a terminal first."
    case "filtered":
      return "Commit from a terminal, then push and open one under Changes."
    case "unborn":
      return "This branch has no commit yet."
    default:
      return "Make a branch for the work first."
  }
}

/** The frame of the panel beside the conversation. */
const PANEL_FRAME =
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets the panel text here, between two steps of the scale; the rows take it
  "flex w-full shrink-0 [scrollbar-width:none] flex-col gap-5 overflow-y-auto border-l bg-sidebar px-4 pt-3.5 pb-5 text-[12.5px]"

const panelCss = (width: number) => cssWidth(PANEL, width, PANEL_ROOM_CSS)

/**
 * The side of the window that holds the panel, or its skeleton. The owner
 * drags its edge, and each thread takes the same width. The chat keeps its
 * room (`CHAT_MIN`), so a wide sidebar narrows the panel, down to its first
 * width. A drag to the side of the window closes the panel, as it does the
 * sidebar, and the panel keeps the width it had before the drag.
 */
export function ThreadPanelSide({
  hidden = false,
  onClose,
  children,
}: {
  /** Out of view, and the state of the panel stays. */
  hidden?: boolean
  onClose: () => void
  children: React.ReactNode
}) {
  const [width, setWidth] = React.useState(() => readWidth(PANEL))
  const box = React.useRef<HTMLDivElement>(null)
  // What the drag shows now. A move draws nothing again, only the box.
  const live = React.useRef({ width, closed: false })
  // The panel closes for the thread only at the end of the drag: until then
  // the edge stays in the page, so a drag back opens the panel again.
  const [closed, setClosed] = React.useState(false)
  const show = (next: number) => {
    live.current.width = next
    box.current?.style.setProperty("--panel-width", panelCss(next))
  }
  const keep = (next: number) => {
    show(next)
    setWidth(next)
    writeWidth(PANEL, next)
  }
  return (
    <div
      ref={box}
      data-slot="thread-panel-side"
      className={cn(
        "relative min-h-0 w-(--panel-width) shrink-0 data-closed:w-0",
        hidden ? "hidden" : "flex",
      )}
      data-closed={closed ? "" : undefined}
      style={{ "--panel-width": panelCss(width) } as React.CSSProperties}
    >
      <div className={closed ? "hidden" : "contents"}>{children}</div>
      {!hidden && (
        <WidthEdge
          slot="thread-panel-edge"
          label="Width of the panel"
          side="right"
          width={width}
          min={PANEL.min}
          maxAt={() => PANEL.max}
          measure={() => box.current?.offsetWidth ?? width}
          onDrag={(next) => {
            const row = box.current?.parentElement?.clientWidth ?? 0
            const close = closesAt(PANEL, next)
            show(close ? width : clampWidth(PANEL, next, row - CHAT_MIN))
            live.current.closed = close
            setClosed(close)
          }}
          onDone={() => {
            if (live.current.closed) onClose()
            else if (live.current.width !== width) keep(live.current.width)
          }}
          onReset={() => keep(PANEL.initial)}
          // A closed panel has no width, so its edge stays inside the window.
          className={closed ? "-left-2 z-20" : "-left-1 z-20"}
        />
      )}
    </div>
  )
}

/**
 * The place of the panel while the thread loads, so the conversation keeps
 * its width when the panel comes. Only the first section has a shape: a
 * section can grow, and nothing sits below it to move.
 */
export function ThreadPanelSkeleton() {
  return (
    <div aria-hidden data-slot="thread-panel-skeleton" className={PANEL_FRAME}>
      <Skeleton className="h-16" />
    </div>
  )
}

/**
 * A thread in no repository has nothing to ship. Before the first frame, a
 * place with no folder is one already, so nothing shows and then goes.
 */
export function outsideGit(
  state: ThreadLog["state"],
  place: ThreadPlace | undefined,
): boolean {
  return (
    place !== undefined &&
    place.repository === undefined &&
    (state === null ? place.folder === undefined : state.changes === undefined)
  )
}

/**
 * The thread panel. The page gives it a key by thread, so the pick and a
 * failure of one thread do not stay on the next.
 */
export function ThreadPanel({
  client,
  threadId,
  summaries,
}: {
  client: ProtocolClient
  threadId: string
  /** The summaries of the source, for the pull requests and the children. */
  summaries: readonly ThreadRow[]
}) {
  const view = useThreadView()
  const machineKey = useMachineKey()
  const inSheet = React.use(PanelPlaceContext) === "sheet"
  const [picked, setPicked] = React.useState<number | null>(null)
  const [failure, setFailure] = React.useState<string | null>(null)
  const [pending, setPending] = React.useState(false)
  const [stopping, setStopping] = React.useState<string | null>(null)
  // The tasks whose `task.stop` went. A row stays pending until the
  // summary drops its task, so a second click sends nothing.
  const [taskStops, setTaskStops] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  )
  // The tasks that this panel stopped, for the live region.
  const [asked, setAsked] = React.useState<ReadonlySet<string>>(() => new Set())
  // The stops that the summary did not take in their wait, by task id: the
  // words, and the count of stop lines of the task then. The runner may
  // still take a stop, so the words say a wait, and they go when the line
  // of the task comes or its row leaves. Each task keeps its own, so a stop
  // of one task leaves the wait of another.
  const [late, setLate] = React.useState<ReadonlyMap<string, LateStop>>(
    () => new Map(),
  )
  // The deadline of each stop that is out, by task id.
  const stopTimers = React.useRef(
    new Map<string, ReturnType<typeof setTimeout>>(),
  )
  React.useEffect(() => {
    const timers = stopTimers.current
    return () => {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    }
  }, [])
  const stopButtons = React.useRef(new Map<string, HTMLButtonElement>())
  const focusedStop = React.useRef<string | null>(null)
  const asideRef = React.useRef<HTMLElement>(null)
  // The state turns the buttons off on the next render. The ref stops a
  // second click that comes before it, so a double click sends one command.
  const inFlight = React.useRef(false)
  const entries = view?.log.entries
  const start = React.useMemo(
    () => (entries === undefined ? null : threadStartOf(entries)),
    [entries],
  )
  const running = React.useMemo(
    () => (entries === undefined ? null : runningTurnStart(entries)),
    [entries],
  )
  const turn = running?.id ?? null
  const toEnd = view?.toEnd
  const prs = summaries.find((summary) => summary.id === threadId)?.pullRequests
  const tasks = summaries.find((summary) => summary.id === threadId)?.tasks
  // A stop whose task left the summary is done: it leaves the set.
  const liveStops = keptStops(taskStops, tasks)
  if (liveStops !== taskStops) setTaskStops(liveStops)
  // The stop lines of the log, once this panel stopped a task. The type
  // comes first, so a long log costs one compare for each other entry.
  const stopLines = React.useMemo(
    () =>
      asked.size === 0 || entries === undefined ? [] : stopLinesIn(entries),
    [asked, entries],
  )
  const lateShown = keptLate(late, tasks, stopLines)
  if (lateShown !== late) setLate(lateShown)
  // What the stop deadline reads, as of the last render.
  const latest = React.useRef({ tasks, stops: liveStops, lines: stopLines })
  React.useLayoutEffect(() => {
    latest.current = { tasks, stops: liveStops, lines: stopLines }
  })
  // The rows of the render before, for the focus of a row that leaves.
  const shown = React.useRef<readonly { id: string }[]>([])
  // The live region says a stop only at its stop line: the runner writes
  // one only for a stop that took effect, so a task that ended by itself
  // at the same time is not said to be stopped. The count of lines makes
  // each one new, so a screen reader also says a second equal line.
  const taskNews = React.useMemo(() => {
    const said = stopLines.filter((line) => asked.has(line.task))
    const last = said.at(-1)
    if (last === undefined) return null
    return { text: `Stopped ${last.description}.`, odd: said.length % 2 === 1 }
  }, [asked, stopLines])
  React.useLayoutEffect(() => {
    const before = shown.current
    const now = tasks ?? []
    shown.current = now
    const ids = new Set(now.map((task) => task.id))
    // The focused Stop button left with its row: the focus goes to the
    // next row, or the row before, or the panel.
    const focused = focusedStop.current
    if (focused === null || ids.has(focused)) return
    focusedStop.current = null
    const active = document.activeElement
    if (active !== null && active !== document.body && active.isConnected) {
      return
    }
    const at = before.findIndex((task) => task.id === focused)
    const next =
      before.slice(at + 1).find((task) => ids.has(task.id)) ??
      before.slice(0, Math.max(at, 0)).findLast((task) => ids.has(task.id))
    const target =
      next === undefined ? asideRef.current : stopButtons.current.get(next.id)
    target?.focus()
  }, [tasks])
  const panel = React.useMemo(
    () => pullRequestPanel(prs ?? [], { picked, running }),
    [prs, picked, running],
  )
  const mergedHeads = React.useMemo(
    () =>
      (prs ?? []).flatMap((pr) =>
        pr.state === "merged" && pr.head !== undefined ? [pr.head] : [],
      ),
    [prs],
  )
  const children = React.useMemo(
    () => childThreadsOf(summaries, threadId),
    [summaries, threadId],
  )
  const send = React.useCallback(
    (body: PanelCommand) => {
      if (inFlight.current) return
      const base = { id: crypto.randomUUID(), thread: threadId }
      let command: Command
      // "Stop the fix" turns auto-fix off first, so no new fix turn starts.
      let fixOff: Command | null = null
      if (body.type === "turn.cancel") {
        // "Stop the fix" cancels only the fix turn. Once another turn runs,
        // such as one the owner started, it stops nothing.
        if (turn === null || body.turn !== turn) return
        command = { ...base, type: "turn.cancel", turn: body.turn }
        if (body.fix)
          fixOff = {
            ...body.fix,
            id: crypto.randomUUID(),
            thread: threadId,
            type: "pr.fix",
            on: false,
          }
      } else if (body.type === "message.send") {
        command = {
          ...base,
          type: "message.send",
          how: "auto",
          draft: { id: crypto.randomUUID(), text: body.text, ...deviceZone() },
        }
      } else command = { ...base, ...body }
      inFlight.current = true
      setFailure(null)
      setPending(true)
      // "Ask to fix" is a send, so it shows at the end, as one from the
      // composer does (spec 5.3). A refused or failed send gets no message
      // there, so the place the owner read comes back (thread-screens 31).
      const back = command.type === "message.send" ? toEnd?.() : undefined
      ;(fixOff === null ? Promise.resolve(null) : client.command(fixOff))
        // A refused turn-off shows as the refusal, and the fix turn runs
        // on: a cancel would only let the next fix turn start.
        .then((off) =>
          off?.state === "refused" ? off : client.command(command),
        )
        .then(
          (answer) => {
            if (answer.state === "refused") {
              setFailure(answer.reason.message)
              back?.()
            }
          },
          (error: unknown) => {
            setFailure(error instanceof Error ? error.message : String(error))
            back?.()
          },
        )
        .finally(() => {
          inFlight.current = false
          setPending(false)
        })
    },
    [client, threadId, turn, toEnd],
  )
  const stopChild = React.useCallback(
    (child: ThreadRow, turn: string) => {
      setFailure(null)
      setStopping(child.id)
      client
        .command({
          id: crypto.randomUUID(),
          thread: child.id,
          type: "turn.cancel",
          turn,
        })
        .then(
          (answer) => {
            if (answer.state === "refused") setFailure(answer.reason.message)
          },
          (error: unknown) =>
            setFailure(error instanceof Error ? error.message : String(error)),
        )
        .finally(() => setStopping(null))
    },
    [client],
  )
  const stopTask = (row: TaskRow) => {
    const task = row.id
    if (liveStops.has(task)) return
    setFailure(null)
    setLate((waits) => withoutLate(waits, task))
    // From the log itself: the memo of stop lines is empty until this
    // panel stopped a task, and the log may hold a line of this task.
    const linesBefore = entries === undefined ? 0 : stopLinesOf(entries, task)
    setTaskStops((stops) => new Set([...stops, task]))
    setAsked((tasks) => new Set([...tasks, task]))
    const timers = stopTimers.current
    clearTimeout(timers.get(task))
    // Each stop has its own deadline, so the deadline of a stop before
    // cannot end this one. At the deadline the owner can stop the task
    // again, and the runner sends that stop on.
    const timer = setTimeout(() => {
      if (timers.get(task) !== timer) return
      const { tasks: listed, stops, lines } = latest.current
      const out = stops.has(task)
      const linesNow = lines.filter((line) => line.task === task).length
      forget()
      if (
        out &&
        linesNow === linesBefore &&
        listed?.some((one) => one.id === task) === true
      ) {
        setLate((waits) =>
          new Map(waits).set(task, {
            text: `${row.description} has not stopped yet.`,
            lines: linesNow,
          }),
        )
      }
    }, TASK_STOP_WAIT_MS)
    timers.set(task, timer)
    // An answer to a stop before this one leaves this one alone.
    function forget() {
      if (timers.get(task) !== timer) return
      clearTimeout(timer)
      timers.delete(task)
      setTaskStops((stops) => new Set([...stops].filter((id) => id !== task)))
    }
    client
      .command({
        id: crypto.randomUUID(),
        thread: threadId,
        type: "task.stop",
        task,
      })
      .then(
        (answer) => {
          if (answer.state !== "refused") return
          setFailure(answer.reason.message)
          forget()
        },
        (error: unknown) => {
          setFailure(error instanceof Error ? error.message : String(error))
          forget()
        },
      )
  }
  if (view === null) return null
  const { log, info, now, turns } = view
  // A tail (thread protocol 5.13) holds no `thread.start` until its first
  // page loads: the summary gives the place, the model and the runner.
  const summary = summaries.find((thread) => thread.id === threadId)
  const repository = start?.place.repository ?? summary?.place.repository
  const optionModel = log.state?.options.find((option) => option.id === "model")
  const model =
    typeof optionModel?.value === "string"
      ? optionModel.value
      : (start?.model ?? summary?.model ?? null)
  const models = optionModel?.choices ?? NO_MODELS
  const runner = start?.runner ?? summary?.runner
  const place =
    runner !== undefined && info !== null && runner === info.id
      ? ownMachine(info.name, machineKey).label
      : "Mac"
  // "Open PR" names the pull request of the open card, the one in view.
  const reviewPr = panel.open ?? panel.items[0] ?? panel.merged.at(-1) ?? null
  const reviewUrl =
    reviewPr === null
      ? null
      : pullRequestUrl(reviewPr.pr.repository ?? repository, reviewPr.pr.number)

  const github = info === null ? "unknown" : githubSignInOf(info)
  const threadPlace = start?.place ?? summary?.place
  const showsGit = !outsideGit(log.state, threadPlace) || panel.count > 0
  const listedTasks = taskRows(tasks, liveStops, now)

  return (
    <aside
      ref={asideRef}
      data-slot="thread-side-panel"
      aria-label="Thread panel"
      // The focus lands here when the last Stop button leaves.
      tabIndex={-1}
      className={cn(
        PANEL_FRAME,
        "outline-none",
        // The more sheet of the phone: the sheet scrolls, at its width.
        inSheet &&
          "-mx-4 -mt-1 w-auto overflow-visible border-l-0 bg-transparent pb-0 text-sm",
      )}
    >
      {showsGit && (
        <PullRequests
          panel={panel}
          onPick={setPicked}
          repository={repository}
          now={now}
          onCommand={send}
          canStop={turn !== null && log.state?.can.cancel === true}
          pending={pending}
          why={noPullRequestWhy(
            log,
            turns,
            info,
            github,
            gitStep(log.state?.changes, {
              busy: false,
              openPullRequest: panel.items.length > 0,
              github,
              mergedHeads,
            }),
            machineKey,
          )}
        />
      )}
      {failure !== null && (
        <p role="alert" className="-mt-3 text-xs wrap-anywhere text-fail">
          {failure}
        </p>
      )}
      {showsGit && (
        <GitChanges
          key={threadId}
          client={client}
          threadId={threadId}
          session={log.state}
          openPullRequest={panel.items.length > 0}
          github={github}
          mergedHeads={mergedHeads}
          threadPlace={threadPlace}
          offsetMs={log.clockOffsetMs}
          reviewUrl={reviewUrl}
        />
      )}
      <ChildThreads
        threads={children}
        model={model}
        models={models}
        onStop={stopChild}
        stopping={stopping}
      />
      <BackgroundTasks
        rows={listedTasks}
        waiting={lateShown}
        onStop={stopTask}
        buttons={stopButtons}
        onFocusStop={(task) => {
          focusedStop.current = task
        }}
      />
      <p
        role="status"
        aria-live="polite"
        data-slot="task-news"
        className="sr-only"
      >
        {taskNews?.text}
        {/* A new line with the same words still changes the region. */}
        {taskNews?.odd === true && "\u00a0"}
      </p>
      {/* The row shows the wait in its age cell, so nothing moves. */}
      <p role="status" data-slot="task-wait" className="sr-only">
        {[...lateShown.values()].map((wait) => wait.text).join(" ")}
      </p>
      {!inSheet &&
        !showsGit &&
        children.length === 0 &&
        listedTasks.length === 0 && (
          <p className="text-muted-foreground">
            No pull request, child thread or background task.
          </p>
        )}
      {/* Beside the conversation, the details card says it (spec 5.18). */}
      {inSheet && (
        <Details
          log={log}
          spentOfSummary={summary?.spent}
          place={place}
          model={model}
          models={models}
          folder={
            <FolderDetail
              client={client}
              threadId={threadId}
              place={start?.place ?? summary?.place}
              thisMac={place === "This Mac" && machineKey === HOME}
              state={log.state?.state}
            />
          }
        />
      )}
    </aside>
  )
}
