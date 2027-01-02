// The view of a protocol thread (thread screens spec 5.2 and 5.3, issue 01):
// the top bar, the conversation, and plain slots for the parts that later
// issues add (the composer, the cards, the plan line and the panel). It
// reads the thread through a `SessionSource` of the protocol client, so the
// fake source of a dev build and a real runner look the same to it.
import {
  formatDuration,
  createThreadTurnsCache,
  createThreadItemsCache,
  itemIds,
  limitChangesOf,
  repositoryLabel,
  shownState,
  summaryStatus,
  threadStartOf,
  threadStatus,
  restOf,
  threadTitle,
  answersRowAbove,
  threadTurns,
  type SavedLog,
  type SavedThreads,
  useThreadLog,
  threadItems,
  turnKeys,
  withEarly,
  withEarlySteers,
  type EarlierTurns,
  type HoldsPlace,
  type LoadHistory,
  type Outgoing,
  type ThreadEntry,
  type ThreadLog,
  type ThreadStatus,
  type ThreadTurn,
  titleOf,
} from "@jrnxf/tiller/chat/client"
import { matchIndex, plainTitle } from "@jrnxf/tiller/chat/protocol"
import { useQuery } from "@tanstack/react-query"
import {
  CircleHelpIcon,
  ClockIcon,
  HourglassIcon,
  PanelRightIcon,
  RotateCcwIcon,
  ShieldIcon,
  SquareMenuIcon,
  TriangleAlertIcon,
  WifiOffIcon,
} from "lucide-react"
import * as React from "react"
import { createPortal } from "react-dom"

import { BranchedFrom } from "./branched-from"
import { ComposerDockContext, createComposerDock } from "./composer-dock"
import { ThreadComposerSkeleton } from "./composer-frame"
import { DetailsCardSkeleton, type CardView } from "./details-card"
import { ThreadViewSwitch, type ThreadViewPick } from "./family-view"
import { OutputClosedContext } from "./live-output"
import { MessageRail, useSmoothJump } from "./message-rail"
import { useSummaries } from "./notice-row"
import { useOpenInEditorKey } from "./open-in-editor"
import { useThreadActions } from "./thread-actions"
import { dropPrimedLog, primedLogOf } from "./thread-composer"
import {
  OpenPlaceContext,
  PanelPlaceContext,
  ThreadViewProvider,
  type OpenPlace,
  usePanelOpen,
} from "./thread-context"
import { ThreadEntriesContext, ThreadLogContext } from "./thread-log-context"
import {
  outsideGit,
  ThreadPanelSide,
  ThreadPanelSkeleton,
} from "./thread-panel"
import {
  MoreButton,
  PhoneHeader,
  PhoneHeaderSkeleton,
  PhoneSheet,
  PlaceLine,
} from "./thread-phone"
import { ThreadTitle } from "./thread-title"
import { ThreadTurnView } from "./thread-turn"
import { HOME, isOther } from "@/api/other-machines"
import { ownMachine } from "@/api/own-machine"
import {
  protocolArchivedThreadsQuery,
  protocolThreadsQuery,
} from "@/api/protocol-source"
import { useKeptThread } from "@/api/saved-threads"
import { useMachineKey } from "@/app/machine"
import { useThreadListSnapshot } from "@/app/thread-list"
import {
  Conversation,
  ConversationContent,
  coverConversation,
  ConversationItem,
  ConversationProvider,
  END_SLACK_PX,
  useConversationFollow,
  useConversationScroller,
  useEndInFrame,
} from "@/components/ai/conversation"
import { FileLinkContext } from "@/components/ai/markdown"
import { ThreadAutomationsProvider } from "@/components/automations/thread-automations"
import { SidebarButton } from "@/components/page"
import { DrawerSized } from "@/components/review/drawer-sized"
import { KeepChat } from "@/components/review/keep-chat"
import { ProjectCrumb } from "@/components/thread/project-crumb"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useIsPhone } from "@/hooks/use-media-query"
import { useClockValue } from "@/lib/clock"
import { CARD_ROOM, useCardOpen } from "@/lib/details-card"
import { OpenPathContext, type OpenTarget, useOpenInEditor } from "@/lib/editor"
import { useDrawer } from "@/lib/review-drawer"
import { setThreadChanged } from "@/lib/review-entry"
import { shell } from "@/lib/shell"
import { CHAT_MIN } from "@/lib/side-width"
import { setThreadAtEnd } from "@/lib/thread-at-end"
import { cn } from "@/lib/utils"

import type {
  SessionInfo,
  SessionSource,
  SourceInfo,
  ThreadSetup,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

/**
 * The parts that later issues give the view. Each is a plain slot: the view
 * puts it in its place and knows nothing else of it.
 */
export type ThreadSlots = {
  /** The field to write a message (issue 02). */
  composer?: React.ReactNode
  /** The approval and question cards, above the composer (issue 03). */
  cards?: React.ReactNode
  /** The plan line, above the composer (issue 04). */
  planLine?: React.ReactNode
  /** The thread panel, right of the conversation (issue 05). */
  panel?: React.ReactNode
  /** The details card, over the top right corner of the conversation. */
  card?: (view: CardView) => React.ReactNode
  /**
   * In place of the skeleton while the thread has nothing to show: the
   * state of a runner that is down (desktop shell spec 5.5).
   */
  down?: React.ReactNode
  /**
   * The terminal drawer, under the composer (issue 17). It shows only for a
   * thread of this Mac in the shell.
   */
  terminal?: React.ReactNode
  /** The views of a thread with child threads. Others have no switch. */
  views?: ThreadViewPick
  /**
   * The family of the thread, in place of the conversation and the composer
   * (thread family spec 5.2). The panel at the right stays.
   */
  family?: React.ReactNode
  /**
   * The review of the changes, over the whole view (review screen spec
   * 3.1). The view under it stays mounted and keeps its place, its draft and
   * its terminal, but it takes no press and no key.
   */
  review?: React.ReactNode
}

/** What a slot reads of the thread: its log, its turns and the end scroll. */
export type ThreadViewState = {
  log: ThreadLog
  turns: readonly ThreadTurn[]
  /**
   * Scrolls the conversation to its end, where it follows the newest entry
   * again. The composer calls it at each send, and the panel at "Ask to fix".
   * It returns a call that puts the place before it back, for a send that
   * the runner refused.
   */
  toEnd: () => () => void
  /**
   * The state as the view shows it: `running` from the send of a message
   * that starts a turn. `log` holds only what the stream returned.
   */
  viewState: SessionInfo | null
  /** Shows a sent message as a turn until the stream returns it, or drops it. */
  showEarly: (message: Outgoing | null) => void
  /** Shows sent messages in the turn that runs until the stream returns them. */
  showSteers: (messages: readonly Outgoing[]) => void
  /**
   * The provider of the thread, from its `thread.start` or else from its
   * summary, or null when the view has neither.
   */
  provider: string | null
  /**
   * When the log was last in step with its source, in ms of this device.
   * Null while it is in step.
   */
  inStepAt: number | null
}

const ThreadViewContext = React.createContext<ThreadViewState | null>(null)

/**
 * The log and the turns of the thread view, for a part in a slot. The view
 * reads the stream once, and each slot reads it here.
 */
export function useThreadView(): ThreadViewState {
  const state = React.use(ThreadViewContext)
  if (state === null) throw new Error("useThreadView needs a ThreadView.")
  return state
}

/**
 * The time now on the clock of the runner. It ticks while `live`, and at
 * each reset time of `wakes`. A reset passes by the page clock, the clock
 * that the status of a list row reads (`useClockValue`), with no clock
 * offset, as the row compares `resetsAt`. So after a clock jump, the limit
 * line of the view and the row of the list change in one frame
 * (thread-screens 30). The page clock reads the time each second, also
 * after the computer sleeps.
 */
function useRunnerNow(
  live: boolean,
  offsetMs: number,
  wakes: readonly number[],
): number {
  const [tick, setTick] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setTick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])
  // The resets that passed. The view draws again only when the count
  // changes, and it reads the clock only while the thread has a reset.
  const passed = useClockValue(
    (now) => wakes.filter((at) => at <= now).length,
    wakes.length > 0,
  )
  const next = wakes[passed]
  // The clock of a live view stops short of the next reset, and a passed
  // reset is the least time.
  const runner = tick + offsetMs
  const held = next === undefined ? runner : Math.min(runner, next - 1)
  return Math.max(held, wakes[passed - 1] ?? -Infinity)
}

/** A pill of the top bar: 24px high, with a hairline border. */
function Pill({ className, children, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2.25 text-xs font-medium whitespace-nowrap text-foreground/80 [&_svg]:size-[13px] [&_svg]:text-muted-foreground",
        className,
      )}
      {...props}
    >
      {children}
    </span>
  )
}

/**
 * A pill in a skeleton, as wide as the pill of `children`. The children
 * hold the place and do not show.
 */
function PillShape({ children }: { children: React.ReactNode }) {
  return (
    <Pill
      aria-hidden
      className="relative overflow-hidden border-transparent text-transparent [&_svg]:text-transparent"
    >
      {children}
      <Skeleton render={<span />} className="absolute inset-0" />
    </Pill>
  )
}

/** The largest unit of a duration: "4m", "12s", "2h". */
function shortAge(ms: number): string {
  return formatDuration(Math.floor(ms / 1000)).split(" ")[0] ?? "0s"
}

/**
 * The dashed ring of "Working". Its turn starts at the start of the
 * document clock, so it keeps its angle, with no jump, when the top bar of
 * the skeleton gives way to the loaded one.
 */
function WorkingRing() {
  const ref = React.useRef<HTMLSpanElement>(null)
  React.useLayoutEffect(() => {
    const ring = ref.current
    // A test DOM can have no Web Animations.
    if (ring === null || !("getAnimations" in ring)) return
    for (const animation of ring.getAnimations()) animation.startTime = 0
  }, [])
  return (
    <span
      ref={ref}
      aria-hidden
      className="size-2.5 animate-spin-slow rounded-full border border-dashed border-current motion-reduce:animate-none"
    />
  )
}

/**
 * The time of "Working", in a slot as wide as "00m" (23.2px). That holds
 * every value from "0s" to "99d": "59s" is 19.4px, "23h" 20.0px and "99d"
 * 20.2px. With no slot, the pill moves at each change of width. The time
 * sits at the end of the slot, so the space before the outline stays even.
 * Null holds the slot with a skeleton while the time comes with the log.
 */
function TimeSlot({ ms }: { ms: number | null }) {
  return (
    <span className="inline-grid meta-size num">
      <span aria-hidden className="invisible col-start-1 row-start-1">
        00m
      </span>
      {ms === null ? (
        <Skeleton render={<span />} className="col-start-1 row-start-1" />
      ) : (
        <span className="col-start-1 row-start-1 justify-self-end">
          {shortAge(ms)}
        </span>
      )}
    </span>
  )
}

function StatePill({
  status,
  timePending = false,
}: {
  status: ThreadStatus
  /** The time of "Working" comes with the log: a skeleton holds its place. */
  timePending?: boolean
}) {
  switch (status.kind) {
    case "working":
      return (
        <Pill data-slot="thread-state" className="text-live">
          <WorkingRing />
          Working
          {(status.ms !== null || timePending) && <TimeSlot ms={status.ms} />}
        </Pill>
      )
    case "approval":
    case "question":
      return (
        <Pill data-slot="thread-state" className="text-attn [&_svg]:text-attn">
          {status.kind === "approval" ? <ShieldIcon /> : <CircleHelpIcon />}
          {status.kind === "approval" ? "Approval" : "Question"}
        </Pill>
      )
    case "waiting":
      // The word of the thin row. The skeleton pill of a wait holds a
      // "Question" with its icon (`TopBar`), so the word sits in a slot as
      // wide as "Question", and the pills beside it do not move at the swap.
      return (
        <Pill data-slot="thread-state" className="text-attn [&_svg]:text-attn">
          <HourglassIcon />
          <span className="inline-grid">
            <span aria-hidden className="invisible col-start-1 row-start-1">
              Question
            </span>
            <span className="col-start-1 row-start-1 justify-self-center">
              Waiting
            </span>
          </span>
        </Pill>
      )
    case "done":
      return <Pill data-slot="thread-state">Done</Pill>
    case "stopped":
      return <Pill data-slot="thread-state">Stopped</Pill>
    case "cut":
      return (
        <Pill data-slot="thread-state">
          <RotateCcwIcon />
          Cut
        </Pill>
      )
    case "limit":
      return (
        <Pill data-slot="thread-state">
          <ClockIcon />
          Limit
        </Pill>
      )
    case "failed":
      return <Pill data-slot="thread-state">Failed</Pill>
  }
}

/** The live state in the line under the title of the phone header. */
function PhoneState({
  status,
  reconnecting,
}: {
  status: ThreadStatus | null
  reconnecting: boolean
}) {
  if (reconnecting) {
    return (
      <span data-slot="thread-reconnecting" role="status" className="text-attn">
        Reconnecting
      </span>
    )
  }
  if (status === null) return null
  switch (status.kind) {
    case "working":
      return (
        <span
          data-slot="thread-state"
          className="inline-flex items-center gap-1 text-live"
        >
          <Spinner aria-label="Working" className="size-3" />
          {status.ms === null ? (
            "Working"
          ) : (
            <span className="num">{shortAge(status.ms)}</span>
          )}
        </span>
      )
    case "approval":
      return (
        <span data-slot="thread-state" className="text-attn">
          Approval
        </span>
      )
    case "question":
      return (
        <span data-slot="thread-state" className="text-attn">
          Question
        </span>
      )
    case "waiting":
      return (
        <span data-slot="thread-state" className="text-attn">
          Waiting
        </span>
      )
    case "done":
      return <span data-slot="thread-state">Done</span>
    case "stopped":
      return <span data-slot="thread-state">Stopped</span>
    case "cut":
      return <span data-slot="thread-state">Cut</span>
    case "limit":
      return <span data-slot="thread-state">Limit</span>
    case "failed":
      return <span data-slot="thread-state">Failed</span>
  }
}

function TopBar({
  threadId,
  title,
  repository,
  label,
  setup = null,
  status,
  reconnecting,
  card = null,
  panel,
  pending = false,
  views,
}: {
  /** The thread that a click on the title renames. The skeleton has none. */
  threadId?: string | undefined
  title: string
  repository: string | undefined
  label: string | null
  /** The setup script of the worktree of the thread (runner issue 30). */
  setup?: ThreadSetup | null
  /**
   * The state pill. "unknown" holds its place with a skeleton: the thread
   * waits on a card that the view does not know yet.
   */
  status: ThreadStatus | "unknown" | null
  /** The skeleton of the view: the log has not loaded. */
  pending?: boolean
  /** The stream dropped, and the view shows the turns it had. */
  reconnecting: boolean
  card?: {
    open: boolean
    toggle: () => void
    button?: React.Ref<HTMLButtonElement>
  } | null
  panel: { open: boolean; toggle: () => void } | null
  views?: ThreadSlots["views"]
}) {
  return (
    <header
      data-slot="thread-top-bar"
      className="@container/thread-top-bar flex h-[52px] shrink-0 items-center gap-2.5 border-b pr-4 pl-5"
    >
      <SidebarButton />
      {label !== null && <ProjectCrumb label={label} repository={repository} />}
      <ThreadTitle threadId={threadId} title={title} />
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {views !== undefined && <ThreadViewSwitch {...views} />}
        {/* The agent pill waits on the gap of the agent (spec 5.14). */}
        {(setup === "running" || setup === "failed") && (
          <Pill
            data-slot="thread-setup"
            className={cn(setup === "failed" && "text-attn [&_svg]:text-attn")}
          >
            {setup === "failed" ? <TriangleAlertIcon /> : <HourglassIcon />}
            {setup === "failed" ? "Setup failed" : "Setting up"}
          </Pill>
        )}
        {/* While the stream is down, the state of the thread is old. */}
        {reconnecting ? (
          <Pill
            data-slot="thread-reconnecting"
            role="status"
            className="text-attn [&_svg]:text-attn"
          >
            <WifiOffIcon />
            Reconnecting
          </Pill>
        ) : status === "unknown" ? (
          // "Approval" and "Question" are as wide.
          <PillShape>
            <CircleHelpIcon />
            Question
          </PillShape>
        ) : (
          status !== null && <StatePill status={status} timePending={pending} />
        )}
        {card !== null && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  ref={card.button}
                  variant={card.open ? "secondary" : "ghost"}
                  size="icon-sm"
                  aria-label="Show or hide the details"
                  aria-pressed={card.open}
                  data-command="toggle-details-card"
                  onClick={card.toggle}
                />
              }
            >
              <SquareMenuIcon />
            </TooltipTrigger>
            <TooltipContent side="bottom" align="end">
              Show or hide the details
            </TooltipContent>
          </Tooltip>
        )}
        {panel !== null && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Show or hide the panel"
                  aria-pressed={panel.open}
                  onClick={panel.toggle}
                />
              }
            >
              <PanelRightIcon />
            </TooltipTrigger>
            <TooltipContent side="bottom" align="end">
              Show or hide the panel
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </header>
  )
}

/**
 * The column of the conversation: --chat-width (the chat width setting), with 28px
 * between two turns. A turn keeps 12px between its own parts. The turns sit
 * 8px inside the edges of the composer.
 */
const COLUMN = "max-w-(--chat-width) gap-7 px-2 pt-5 pb-5 md:pt-6"

/** A short thread sits at the bottom, by the composer, as in round 12. */
const AT_END = "justify-end"

/** The switch of the views under the phone header, in a row of its own. */
function PhoneViewSwitch({ views }: Pick<ThreadSlots, "views">) {
  if (views === undefined) return null
  return (
    <div className="shrink-0 px-4 pt-1 pb-2">
      <ThreadViewSwitch {...views} wide />
    </div>
  )
}

/** A skeleton in a shape of its own: the wrapper owns the corners. */
function Shape({ className }: { className: string }) {
  return (
    <div className={cn("overflow-hidden", className)}>
      <Skeleton className="size-full" />
    </div>
  )
}

/** The shape of one turn: the message, the fold, and two lines of answer. */
function TurnSkeleton() {
  return (
    <div className="flex flex-col gap-3">
      <Shape className="h-9 w-3/5 self-end rounded-xl" />
      <Shape className="h-[30px] w-44 rounded-lg" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  )
}

/**
 * The shape of three turns while the replay of the log loads. The gutter
 * and the column are those of `ConversationContent`, so each turn comes in
 * at the edges of its shape.
 */
export function ThreadTurnsSkeleton() {
  return (
    <div data-slot="thread-skeleton" aria-hidden className="px-4 md:px-5">
      <div className={cn("mx-auto flex w-full flex-col justify-end", COLUMN)}>
        {[0, 1, 2].map((turn) => (
          <TurnSkeleton key={turn} />
        ))}
      </div>
    </div>
  )
}

/** What the top bar shows of a thread: its title, its setup and its state. */
type TopBarHead = {
  title: string
  repository: string | undefined
  label: string | null
  setup: ThreadSetup | null
  status: ThreadStatus | "unknown" | null
}

/** The setup state from the worktree of a summary, if it has a known one. */
function setupOf(
  worktree: { setup?: string } | null | undefined,
): ThreadSetup | null {
  const setup = worktree?.setup
  return setup === "running" ||
    setup === "done" ||
    setup === "failed" ||
    setup === "skipped"
    ? setup
    : null
}

/**
 * "This Mac" for a thread of the own runner (its name in a page from its
 * door, and for a machine that the owner added), else "Mac" (spec 5.18). `key`:
 * the key of the source of the info. Null until the info of the source loads,
 * so the card does not change its word.
 */
function placeOf(
  runner: string | undefined,
  info: SourceInfo | null,
  key: string,
): string | null {
  if (info === null) return null
  return runner === info.id ? ownMachine(info.name, key).label : "Mac"
}

/**
 * The top bar of a thread from its summary in the thread list, before its
 * log loads, or null when the list does not hold it. The skeleton shows the
 * same title and pills that the view will show, so no pill moves when the
 * log comes. Only the time of "Working" comes with the log.
 */
function useSummaryHead(threadId: string | undefined): TopBarHead | null {
  const snapshot = useThreadListSnapshot()
  // On a cold load the list of the window has not loaded yet, but the loader
  // of the route has read the threads of the source. This reads the cache.
  const { data: loaded } = useQuery({ ...protocolThreadsQuery, enabled: false })
  const { data: archived } = useQuery({
    ...protocolArchivedThreadsQuery,
    enabled: false,
  })
  if (threadId === undefined) return null
  const row = [...snapshot.all, ...snapshot.archived].find(
    (one) => one.summary.id === threadId,
  )
  const fromRunner = [...(loaded ?? []), ...(archived ?? [])].find(
    (one) => one.id === threadId,
  )
  const summary = row?.summary ?? fromRunner
  if (summary === undefined) return null
  return {
    title: titleOf(summary),
    repository: summary.place.repository,
    label: repositoryLabel(summary.place),
    setup: setupOf(summary.worktree),
    status:
      summaryStatus(
        shownState(summary, snapshot.now),
        snapshot.openCards.get(threadId) ?? null,
        restOf(summary, snapshot.now),
      ) ?? "unknown",
  }
}

/**
 * The turns before the tail (thread protocol 5.13 and 5.14), at the top of
 * the conversation: two turns in the shape of a turn. The next page loads
 * when they come into view, so the same shapes show while it loads, and
 * the page takes their place. A failed load keeps them, with a retry.
 */
function EarlierTurnsSkeleton({
  earlier,
  viewport,
  paused,
  onRetry,
}: {
  earlier: EarlierTurns
  viewport: React.RefObject<HTMLDivElement | null>
  /** The view opens at a kept message: no page loads until it shows. */
  paused: boolean
  onRetry: () => void
}) {
  const shape = React.useRef<HTMLDivElement>(null)
  const { load, failed } = earlier
  React.useEffect(() => {
    const element = shape.current
    if (element === null || failed || paused) return
    const observer = new IntersectionObserver(
      (seen) => {
        if (seen.some((entry) => entry.isIntersecting)) load()
      },
      // A page loads a screen before the owner reaches the top.
      { root: viewport.current, rootMargin: "100% 0px 0px 0px" },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [load, failed, paused, viewport])
  return (
    <div
      ref={shape}
      data-slot="earlier-turns"
      data-loading={earlier.loading ? "" : undefined}
      aria-busy={earlier.loading}
      aria-label={`${earlier.count} earlier turns`}
      // The column of the turns. The bottom space and the top space of the
      // turns make the gap between two turns.
      className="mx-auto flex w-full max-w-(--chat-width) flex-col gap-7 px-2 pt-5 pb-2 md:pt-6"
    >
      {failed ? (
        <div className="flex items-center justify-center gap-2 text-ui text-muted-foreground">
          <span>The earlier turns did not load.</span>
          <Button variant="ghost" size="sm" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : (
        <>
          <TurnSkeleton />
          <TurnSkeleton />
        </>
      )}
    </div>
  )
}

/**
 * The column of the conversation with the details card at its right. The
 * card fits when the chat keeps its least width beside it.
 */
function useCardColumn() {
  const [fits, setFits] = React.useState(false)
  const box = React.useRef<HTMLDivElement>(null)
  const ref = React.useCallback((column: HTMLDivElement) => {
    box.current = column
    const measure = () => setFits(column.clientWidth >= CARD_ROOM + CHAT_MIN)
    measure()
    const sized = new ResizeObserver(measure)
    sized.observe(column)
    return () => sized.disconnect()
  }, [])
  const holds = React.useCallback(
    (target: Node) => box.current?.contains(target) === true,
    [],
  )
  return { ref, fits, holds }
}

/**
 * The room of the card: 312px is `CARD_ROOM`, and 712px is `CARD_ROOM` with
 * `CHAT_MIN`. It moves the chat by what the card needs, so a chat with free
 * space at its side stays in the middle. The CSS reads the width of the
 * column itself. A width that the page measures comes after `RestoreScroll`
 * has put the view at its place, and the lines then wrap again and move it.
 */
const CARD_ROOM_CLASS =
  "@min-[712px]/chat-column:[--card-room:clamp(0px,624px+var(--chat-width)-100cqw,312px)]"

/** The conversation and the composer, and the card over their right side. */
function ChatColumn({
  ref,
  room,
  card,
  children,
}: {
  ref: React.Ref<HTMLDivElement>
  /** The card stands beside the chat in a column with the width for both. */
  room: boolean
  card: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div
      ref={ref}
      className="@container/chat-column flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div
        className={cn(
          "relative flex min-h-0 flex-1 flex-col pr-(--card-room,0px)",
          room && CARD_ROOM_CLASS,
        )}
      >
        {children}
        {card}
      </div>
    </div>
  )
}

/** The room of the drawer of the review beside the thread. */
const BESIDE = "mr-(--drawer-width)"

/**
 * The view of a thread before its stream says anything. The thread route
 * shows it while it loads too, so the owner sees one skeleton. The top bar
 * shows what the thread list knows of the thread, with the toggle of the
 * panel, in the places of the top bar of the view.
 */
export function ThreadViewSkeleton({
  threadId,
  slots = {},
}: {
  threadId?: string
  slots?: Pick<ThreadSlots, "views" | "family" | "review">
}) {
  const phone = useIsPhone()
  const head = useSummaryHead(threadId)
  const [panelOpen, togglePanel] = usePanelOpen(threadId)
  const body = slots.family ?? (
    <>
      <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden">
        <ThreadTurnsSkeleton />
      </div>
      <ThreadComposerSkeleton />
    </>
  )
  const beside = useDrawer((drawer) => drawer.beside)
  const { ref: column, fits } = useCardColumn()
  const roomy = fits && slots.family === undefined
  const card = useCardOpen(roomy)
  const cardShows = card.open && !beside
  if (phone && slots.review !== undefined) return slots.review
  if (phone) {
    return (
      <div
        data-slot="thread-view-skeleton"
        aria-busy
        className="flex h-full min-h-0 flex-col"
      >
        <PhoneHeaderSkeleton />
        <PhoneViewSwitch views={slots.views} />
        {body}
      </div>
    )
  }
  return (
    <DrawerSized
      data-slot="thread-view-skeleton"
      aria-busy
      className={cn("flex h-full min-h-0 flex-col", beside && BESIDE)}
    >
      {slots.review}
      {head === null ? (
        <header className="flex h-[52px] shrink-0 items-center gap-2.5 border-b pr-4 pl-5">
          <SidebarButton />
          <Shape className="size-4 rounded" />
          <Skeleton className="h-4 w-64" />
          <div className="ml-auto flex items-center gap-1.5">
            <Shape className="h-6 w-21 rounded-full" />
            <Shape className="size-7 rounded-md" />
            <Shape className="size-7 rounded-md" />
          </div>
        </header>
      ) : (
        <TopBar
          {...head}
          pending
          views={slots.views}
          reconnecting={false}
          card={beside ? null : card}
          panel={beside ? null : { open: panelOpen, toggle: togglePanel }}
        />
      )}
      <div className="flex min-h-0 flex-1">
        <ChatColumn
          ref={column}
          room={card.kept && !beside && slots.family === undefined}
          card={cardShows && <DetailsCardSkeleton />}
        >
          {body}
        </ChatColumn>
        {panelOpen && !beside && (
          <ThreadPanelSide onClose={togglePanel}>
            <ThreadPanelSkeleton />
          </ThreadPanelSide>
        )}
      </div>
    </DrawerSized>
  )
}

/** The view of a thread that its source does not hold (any more). */
function ThreadGone() {
  return (
    <div data-slot="thread-gone" className="flex h-full min-h-0 flex-col">
      <header className="flex h-[52px] shrink-0 items-center gap-2.5 border-b pr-4 pl-5">
        <SidebarButton />
        <h1 className="min-w-0 truncate text-sm font-semibold">Thread</h1>
      </header>
      <p className="px-6 py-5 text-ui text-muted-foreground">
        This thread is gone. Its runner no longer holds it.
      </p>
    </div>
  )
}

/**
 * Where the owner left each thread, by thread id: the message at the top of
 * the view, when the view was not at the end. A thread opens there again,
 * else at its end (decision 0013, the scroll position of a long thread). A
 * message id, not a scroll offset: the scroller follows the end until a
 * jump to a message tells it to stop. It lives as long as the page.
 */
const scrollAnchors = new Map<string, string>()

/** The keys that scroll a focused view. */
const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
])

/**
 * Whether a scroll key on this target scrolls the view. In a text field the
 * keys move the caret, and Space presses a focused button or link.
 */
function keyScrolls(event: KeyboardEvent): boolean {
  if (!SCROLL_KEYS.has(event.key)) return false
  const target = event.target
  if (!(target instanceof Element)) return true
  if (target.closest("input, textarea, select, [contenteditable='true']")) {
    return false
  }
  return (
    event.key !== " " ||
    target.closest("button, a[href], summary, [role='button']") === null
  )
}

/** The id of the first message that shows at the top of the view. */
function topMessage(view: HTMLElement): string | null {
  return topMessageAt(view)?.id ?? null
}

/** The top and the bottom of a message, from the top of the view. */
type Edges = { top: number; bottom: number }

/** The first message that shows at the top of the view, and its edges. */
function topMessageAt(view: HTMLElement): ({ id: string } & Edges) | null {
  const top = view.getBoundingClientRect().top
  for (const item of view.querySelectorAll<HTMLElement>("[data-message-id]")) {
    const box = item.getBoundingClientRect()
    if (box.bottom > top + 1) {
      const id = item.dataset.messageId
      return id === undefined
        ? null
        : { id, top: box.top - top, bottom: box.bottom - top }
    }
  }
  return null
}

/** The edges of a message, or null when it is gone. */
function messageEdges(view: HTMLElement, id: string): Edges | null {
  const item = view.querySelector<HTMLElement>(
    `[data-message-id="${CSS.escape(id)}"]`,
  )
  if (item === null) return null
  const box = item.getBoundingClientRect()
  const top = view.getBoundingClientRect().top
  return { top: box.top - top, bottom: box.bottom - top }
}

/**
 * Opens the view at the kept message, or at the turn of a hit of the log
 * search. A message in a turn before the tail loads the pages back to it, in
 * one step. The jump stops the follow of the end, so a resize or a new line
 * does not move the view, and a cut turn line does not take the focus
 * (spec 5.9). It runs before the first paint, after the items are in place.
 *
 * `onDone` runs when the scroller has seen the jump. The scroller keeps the
 * place of the message that was at the top at its last scroll event, so a
 * page that lands before the scroll event of the jump would take the view
 * back to the old place. The skeleton of the earlier turns loads no page
 * until then. A wheel, touch, scrollbar drag or scroll key of the owner
 * before the jump removes this part, so the jump does not come. `onJump`
 * runs at the jump: the view is at the owner's place from then on. Its
 * `lost` is true when a page did not load, so the view opens at the end.
 */
function RestoreScroll({
  anchor,
  holds,
  part,
  words,
  earlier,
  itemOf,
  viewport,
  onJump,
  onDone,
  scrollRef,
}: {
  /** The message to open at, or none yet while its page loads. */
  anchor: string | undefined
  /** True for the page of earlier turns that holds that message. */
  holds: HoldsPlace
  /** The part of that message to show, for a hit of the log search. */
  part: React.RefObject<HTMLElement | null>
  /** The words of that search. */
  words: string | undefined
  earlier: EarlierTurns | null
  /** The item of each turn that the view shows. */
  itemOf: ReadonlyMap<string, string>
  viewport: React.RefObject<HTMLDivElement | null>
  onJump: (lost: boolean) => void
  onDone: () => void
  /** Set to the scroll that `AfterComposer` does again. */
  scrollRef: React.RefObject<(() => void) | null>
}) {
  const { scrollToMessage, scrollToEnd } = useConversationScroller()
  const shown = anchor !== undefined && itemOf.has(anchor)
  const done = React.useRef(false)
  const waited = React.useRef(false)
  const more = earlier !== null && !earlier.failed
  const lost = !shown && earlier?.failed === true
  const load = earlier?.load
  React.useLayoutEffect(() => {
    if (done.current) return
    // The kept message is in a turn before the tail (thread protocol
    // 5.14): load the pages back to it, or to the start of the log.
    if (!shown && more) {
      waited.current = true
      load?.(holds)
      return
    }
    // A message that is gone (a log that the runner cut) opens at the end.
    const jump = () => {
      done.current = true
      onJump(lost)
      const view = viewport.current
      const top = view?.scrollTop
      if (
        anchor === undefined ||
        !scrollToMessage(anchor, { align: "start" })
      ) {
        scrollToEnd()
        // At the mount of the turns, `AfterComposer` scrolls to the end
        // again after the editor mounts.
        scrollRef.current = () => scrollToEnd()
      } else if (view !== null && part.current !== null) {
        const box = part.current
        showPart(view, box, words)
        // The editor makes the view lower, so the words near the end of the
        // conversation stand under it until the scroll comes again.
        scrollRef.current = () => {
          scrollToMessage(anchor, { align: "start" })
          showPart(view, box, words)
        }
      }
      // No move, so no scroll event: the scroller holds the place already.
      if (view === null || view.scrollTop === top) return onDone()
      // No cleanup removes this listener: the jump runs once, so a remount
      // (React StrictMode) would not add it again. An onDone after the
      // unmount only ends a pause that has no use then.
      view.addEventListener("scroll", onDone, { once: true, passive: true })
    }
    if (!waited.current) {
      jump()
      return
    }
    // The scroller keeps the place of the old first turn after a page
    // lands, in a task after this effect: jump after it.
    const frame = requestAnimationFrame(jump)
    return () => cancelAnimationFrame(frame)
  }, [
    anchor,
    holds,
    part,
    words,
    shown,
    more,
    lost,
    load,
    scrollToMessage,
    scrollToEnd,
    viewport,
    onJump,
    onDone,
    scrollRef,
  ])
  React.useLayoutEffect(
    () => () => {
      scrollRef.current = null
    },
    [scrollRef],
  )
  return null
}

/** The space above a part that the view opens at, as above a turn. */
const PART_TOP_PX = 24

/**
 * Scrolls down to a part of the turn at the top of the view. A part that the
 * view shows whole stays, so the message that it answers shows above it. A
 * long part opens at its start, or at the words of the search when they stand
 * under the first screen of it.
 */
function showPart(
  view: HTMLElement,
  part: HTMLElement,
  words: string | undefined,
) {
  const box = view.getBoundingClientRect()
  const at = part.getBoundingClientRect()
  if (at.bottom <= box.bottom) return
  const start = Math.max(0, at.top - box.top - PART_TOP_PX)
  const line = words === undefined ? null : lineOf(part, words)
  const below = line === null ? 0 : line.bottom - start - box.bottom
  view.scrollTop +=
    line === null || below + PART_TOP_PX <= 0
      ? start
      : line.top - box.top - box.height / 3
}

/** The box of the first match of the words in a part, or null for no match. */
function lineOf(part: HTMLElement, words: string): DOMRect | null {
  let at = matchIndex(part.textContent, words)
  if (at < 0) return null
  const texts = document.createTreeWalker(part, NodeFilter.SHOW_TEXT)
  while (texts.nextNode() !== null) {
    const { currentNode } = texts
    const size = currentNode.textContent?.length ?? 0
    if (at < size) {
      const range = document.createRange()
      range.setStart(currentNode, at)
      range.setEnd(currentNode, at + 1)
      return range.getBoundingClientRect()
    }
    at -= size
  }
  return null
}

/** The item that shows a turn, or the turn itself while it has not loaded. */
function itemIdOf(
  itemOf: ReadonlyMap<string, string>,
  turn: string | undefined,
): string | undefined {
  return turn === undefined ? undefined : (itemOf.get(turn) ?? turn)
}

/**
 * The turn of the entry of a `seq`, for a hit of the log search (thread
 * protocol 5.22). An entry of no turn (a title) takes the turn of the next
 * entry that has one. Undefined when the log has no such turn.
 */
function turnOfSeq(
  entries: readonly { seq: number; turn?: string | null }[],
  seq: number,
): string | undefined {
  return (
    entries.find((entry) => entry.seq >= seq && typeof entry.turn === "string")
      ?.turn ?? undefined
  )
}

/** The draft id of the entry of a `seq` that is a message into a turn. */
function steerOfSeq(
  entries: readonly ThreadEntry[],
  seq: number,
): string | null {
  const event = entries.find((entry) => entry.seq === seq)?.event
  if (event?.type !== "steer") return null
  const { id } = event as { id?: unknown }
  return typeof id === "string" ? id : null
}

/**
 * Keeps the end in the frame that a streamed reply grows, as the run view
 * does. A part inside the provider, so it reads the follow mode.
 */
function EndInFrame({
  content,
  viewport,
}: {
  content: React.RefObject<HTMLDivElement | null>
  viewport: React.RefObject<HTMLDivElement | null>
}) {
  useEndInFrame(content, viewport)
  return null
}

/**
 * Keeps the turns in place when a card leaves the dock under the
 * conversation (thread screens issue 33). The view grows by the height of
 * the card, and a view at the end then moved each turn down by it. So the
 * room of the card stays as empty space after the turns, and what the turns
 * draw next fills it: the live row that comes back, the answer. Nothing
 * above them moves, as in Codex CLI, where the rows of the approval stay
 * empty until new lines come. A card that comes takes the room first, so
 * the turns stay for it too. A view that the owner scrolled up, or that
 * jumped to a message, keeps no room: the card does not move its turns.
 *
 * The end of a turn closes its open output, which stands under the reply.
 * What the output gives back becomes room in the same way, so the reply
 * stays. A view that the owner scrolled up takes only the room that it needs
 * to keep its place.
 *
 * The room is no part of the thread, so a scroll up ends it: what left the
 * view at the bottom goes, and a scroll down does not bring it back. It is
 * under the view, so nothing in the view moves.
 *
 * Only a change of the dock or that close adds to the room. The turns then
 * keep a least height, and the room part at their end grows into what they do
 * not fill.
 * So a turn that grows takes from the room in the same layout, to the
 * fraction of a pixel, with no scroll: a scroll offset is whole pixels, and
 * a room that a scroll kept moved the turns by up to 1px while a live row
 * opened.
 */
function DockRoom({
  dock,
  content,
  viewport,
  room,
  closed,
}: {
  dock: React.RefObject<HTMLDivElement | null>
  content: React.RefObject<HTMLDivElement | null>
  viewport: React.RefObject<HTMLDivElement | null>
  room: React.RefObject<HTMLDivElement | null>
  /** The end of a turn closed its open output (`OutputClosedContext`). */
  closed: React.RefObject<boolean>
}) {
  const follow = useConversationFollow()
  // Not a layout effect: the dock comes after the turns, so its ref is not
  // set yet in their layout effects. The observer needs no first paint.
  React.useEffect(() => {
    const box = dock.current
    const node = content.current
    const view = viewport.current
    const part = room.current
    if (box === null || node === null || view === null || part === null) {
      return
    }
    const fromEnd = () => view.scrollHeight - view.scrollTop - view.clientHeight
    const atEnd = () => fromEnd() <= END_SLACK_PX
    // The room, and the height of the turns with no room.
    const sizes = () => {
      const held = part.hidden ? 0 : part.getBoundingClientRect().height
      return { held, turns: node.getBoundingClientRect().height - held }
    }
    // The column of the dock, the turns and the composer: the window sets
    // its height.
    const column = () => box.parentElement?.getBoundingClientRect().height
    let dockHeight = box.getBoundingClientRect().height
    let columnHeight = column()
    let viewHeight = view.getBoundingClientRect().height
    let viewWidth = view.clientWidth
    let last = sizes()
    let end = atEnd()
    let left = fromEnd()
    let top = view.scrollTop
    // Draws a room of a height, or none at 0, under turns of a height.
    const draw = (turns: number, next: number) => {
      if (next === 0) {
        part.hidden = true
        node.style.minHeight = ""
        return
      }
      part.hidden = false
      // The room takes back the gap before it, so it adds its own size.
      const gap = Number.parseFloat(getComputedStyle(node).rowGap) || 0
      part.style.cssText = `flex: 1 0 0; margin-top: ${-gap}px`
      node.style.minHeight = `${turns + next}px`
    }
    const onScroll = () => {
      // The scroll of a view that grew, before the observer sees the
      // growth: the browser cut the place to the new end. The place of the
      // frame before still counts.
      if (view.getBoundingClientRect().height !== viewHeight) return
      // The same for an output that closed: the browser cut the place to the
      // end of the shorter turns.
      if (closed.current) return
      const under = Math.floor(fromEnd())
      if (under > 0 && !part.hidden) {
        const { held, turns } = sizes()
        const next = Math.max(0, held - under)
        draw(turns, next)
        last = { held: next, turns }
      }
      end = atEnd()
      left = fromEnd()
      top = view.scrollTop
    }
    // Runs after layout and before paint, at each change of the dock, the
    // view or a turn, so `last` holds the sizes of the frame before. The
    // dock is above the turns in the tree, so a size that this sets reaches
    // the other observers in the same frame.
    const observer = new ResizeObserver(() => {
      const was = end
      const dockNow = box.getBoundingClientRect().height
      const viewNow = view.getBoundingClientRect().height
      const columnNow = column()
      const grown = viewNow - viewHeight
      const now = sizes()
      // What the turns lost to the close of an open output.
      const gave = closed.current ? Math.max(0, last.turns - now.turns) : 0
      closed.current = false
      // What the view grew by when the dock changed. Not the change of the
      // dock: a question card takes the place of the composer, so the view
      // grows by the card less the composer that comes back. A composer
      // that grows takes from the room too. A view that grows by itself (a
      // window, a composer that shrinks) keeps its turns at the end, as now.
      // A squeezed dock takes its height from the window too: a dock change
      // in a column of another height is not a change of the card.
      const carded = dockNow !== dockHeight && columnNow === columnHeight
      // A composer that shrinks in the frame that an output closes (its
      // line for a running turn goes) counts too.
      const by = carded || gave > 0 || (grown < 0 && last.held > 0) ? grown : 0
      // A view of another width wraps the turns again, and the room would
      // grow by each line they lose: it goes.
      const wrapped = view.clientWidth !== viewWidth && last.held > 0
      dockHeight = dockNow
      columnHeight = columnNow
      viewHeight = viewNow
      viewWidth = view.clientWidth
      if (by !== 0 || wrapped || gave > 0) {
        const follows = follow === null || follow.current === "end"
        // A turn that grew in the same frame, as the line that takes the
        // place of the card, takes from the room.
        const grew = now.turns - last.turns
        // A view above the end needs only the room that keeps its place.
        const kept =
          gave > 0
            ? by - (was ? 0 : left)
            : by > 0 && !(was && follows)
              ? 0
              : by
        let next = wrapped ? 0 : Math.max(0, last.held + kept - grew)
        draw(now.turns, next)
        if (gave > 0 && !was) {
          view.scrollTop = top
        } else if (was && next > 0) {
          // The scroller keeps a view at the end on the whole pixel of the
          // end, so the end takes the place of the frame before: a scroll
          // to an end 0.5px further moved the turns 1px.
          const off = view.scrollHeight - view.clientHeight - top
          if (off !== 0 && next - off > 0) {
            next -= off
            draw(now.turns, next)
          }
          view.scrollTop = top
        } else if (was) {
          view.scrollTop = view.scrollHeight - view.clientHeight
        }
        last = { held: next, turns: now.turns }
      } else {
        last = now
      }
      end = atEnd()
      left = fromEnd()
      top = view.scrollTop
    })
    observer.observe(box)
    observer.observe(view)
    observer.observe(node)
    const watch = () => {
      for (const item of node.querySelectorAll(":scope > [data-message-id]")) {
        observer.observe(item)
      }
    }
    watch()
    // A new turn is a new message: observe it too.
    const added = new MutationObserver(watch)
    added.observe(node, { childList: true })
    view.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      observer.disconnect()
      added.disconnect()
      view.removeEventListener("scroll", onScroll)
      part.hidden = true
      node.style.minHeight = ""
    }
  }, [dock, content, viewport, room, closed, follow])
  return null
}

/**
 * Keeps the toasts over the composer and the cards of the thread, so none
 * covers Send or Approve. All of them stand under the view of the turns, and
 * each change of their height changes the height of that view.
 */
function ThreadFoot({
  viewport,
}: {
  viewport: React.RefObject<HTMLDivElement | null>
}) {
  React.useEffect(() => {
    const view = viewport.current
    if (view === null) return
    const page = document.documentElement
    const observer = new ResizeObserver(() => {
      const { bottom } = view.getBoundingClientRect()
      page.style.setProperty(
        "--thread-foot",
        `${Math.max(0, page.clientHeight - bottom)}px`,
      )
    })
    observer.observe(view)
    return () => {
      observer.disconnect()
      page.style.removeProperty("--thread-foot")
    }
  }, [viewport])
  return null
}

/** Gives `AfterComposer` the scroll to the end of the conversation. */
function EndScroll({
  scrollRef,
}: {
  scrollRef: React.RefObject<(() => void) | null>
}) {
  const { scrollToEnd } = useConversationScroller()
  React.useLayoutEffect(() => {
    scrollRef.current = () => scrollToEnd()
    return () => {
      scrollRef.current = null
    }
  }, [scrollRef, scrollToEnd])
  return null
}

/**
 * The composer comes after the turns in the tree, so its editor mounts in a
 * layout effect after the first scroll of the conversation to its end. That
 * scroll lands short by the height of the editor and its draft, and a resize
 * scroll moves the view one frame later. This part comes after the composer,
 * so its layout effect scrolls to the end again after the editor mounts, and
 * before the first paint.
 */
function AfterComposer({
  scrollRef,
}: {
  scrollRef: React.RefObject<(() => void) | null>
}) {
  React.useLayoutEffect(() => {
    scrollRef.current?.()
  }, [scrollRef])
  return null
}

/**
 * Gives the composer the scroll to the end, for a send. Comparable chats
 * show a sent message at the end, also when the owner scrolled up. A send
 * also ends the open at a kept place (`onSend`), so its jump does not come
 * after the send.
 */
function SendScroll({
  scrollRef,
  onSend,
  viewport,
}: {
  scrollRef: React.RefObject<(() => () => void) | null>
  onSend: () => void
  viewport: React.RefObject<HTMLDivElement | null>
}) {
  const { scrollToEnd, stopFollow } = useConversationScroller()
  const follow = useConversationFollow()
  React.useLayoutEffect(() => {
    scrollRef.current = () => {
      const view = viewport.current
      const top = view?.scrollTop ?? 0
      const was = follow?.current ?? "end"
      onSend()
      scrollToEnd({ behavior: "auto" })
      // The way back of a refused send (thread-screens 31): the place the
      // owner read, unless the view followed the end before, or the owner
      // moved it since.
      return () => {
        if (view === null || follow === null) return
        if (was === "end" || follow.current !== "end") return
        // Before the move up: the scroller leaves the follow only by its
        // own call while its follow scroll of the last entry runs.
        stopFollow()
        view.scrollTop = top
      }
    }
    return () => {
      scrollRef.current = null
    }
  }, [scrollRef, scrollToEnd, stopFollow, onSend, viewport, follow])
  return null
}

function Turns({
  turns,
  threadId,
  earlier,
  jump,
  endScrollRef,
  sendScrollRef,
  dockRef,
  runner,
  provider,
  beside,
  first,
}: {
  turns: readonly ThreadTurn[]
  threadId: string | undefined
  /** The turns before a tail, or null when the log holds them all. */
  earlier: EarlierTurns | null
  /**
   * The turn that a hit of the log search opens at, and its history key.
   * No turn yet while the hit is in a page that has not loaded.
   */
  jump: { turn: string | undefined; key: string; place: OpenPlace } | undefined
  endScrollRef: React.RefObject<(() => void) | null>
  /** Set to the scroll to the end of a send. */
  sendScrollRef: React.RefObject<(() => () => void) | null>
  /** The dock of the cards under the conversation. */
  dockRef: React.RefObject<HTMLDivElement | null>
  /** The runner of the thread, and its name in the header of the view. */
  runner: { id: string | null; name: string | null }
  provider: string | null
  /** The review stands beside the thread. */
  beside: boolean
  /** The thread that this one is a branch of, or null. */
  first: string | null
}) {
  const summaries = useSummaries()
  const children = React.useMemo(
    () =>
      new Set(
        [...summaries.values()]
          .filter((row) => threadId !== undefined && row.parent === threadId)
          .map((row) => row.id),
      ),
    [summaries, threadId],
  )
  // The items of the last fold, so an item keeps its id and its object.
  const [itemsCache] = React.useState(createThreadItemsCache)
  const items = React.useMemo(
    () => threadItems(turns, children, itemsCache),
    [turns, children, itemsCache],
  )
  // A jump names a turn, and the scroller knows the item that shows it.
  const itemOf = React.useMemo(() => itemIds(items), [items])
  // The line of a branch stands after the last turn that it copied. Null: that
  // place is in a page that did not load yet.
  const lastCopied = items.findLastIndex(({ turn }) => turn.copied)
  const branchedAt =
    first === null || (lastCopied === -1 && earlier !== null)
      ? null
      : lastCopied + 1
  const keys = React.useMemo(() => {
    const all = turnKeys(turns)
    return new Map(turns.map((turn, index) => [turn.id, all[index]]))
  }, [turns])
  // Read once: the view opens where the owner left it, or at the turn of a
  // hit of the log search.
  const [restore] = React.useState(() =>
    threadId === undefined ? undefined : scrollAnchors.get(threadId),
  )
  const viewport = React.useRef<HTMLDivElement>(null)
  const noPart = React.useRef<HTMLDivElement>(null)
  const content = React.useRef<HTMLDivElement>(null)
  const room = React.useRef<HTMLDivElement>(null)
  const outputClosed = React.useRef(false)
  // The view opens at a hit of the log search, else at a kept message.
  const opensAt = jump !== undefined || restore !== undefined
  const hitSeq = jump?.place.seq
  const holdsPlace = React.useCallback<HoldsPlace>(
    ({ entries }) =>
      hitSeq === undefined
        ? entries.some((entry) => entry.turn === restore)
        : (entries[0]?.seq ?? 0) <= hitSeq,
    [hitSeq, restore],
  )
  // No page of earlier turns loads by itself until the scroller has seen
  // the jump, or until the owner scrolls.
  const [restoring, setRestoring] = React.useState(opensAt)
  // The same, for the scroll listeners: they run between renders.
  const restoringNow = React.useRef(opensAt)
  // A page did not load, so the view did not open at its place.
  const lostPlace = React.useRef(false)
  // The view opens at a turn before the tail (thread protocol issue 17): it
  // shows only the skeleton of the turns until the jump, not the tail and
  // the pages that land above it.
  const [covered, setCovered] = React.useState(() => {
    if (!opensAt || earlier === null || earlier.failed) return false
    const anchor = jump === undefined ? restore : jump.turn
    return anchor === undefined || !turns.some((turn) => turn.id === anchor)
  })
  const cover = React.useRef<HTMLDivElement>(null)
  // Before the first paint. The turns stay in the layout, so the pages land
  // and the jump finds its turn, and the view still takes the wheel, touch
  // and keys of the owner.
  React.useLayoutEffect(() => {
    const view = viewport.current
    if (covered && view !== null) coverConversation(view, true)
  }, [covered])
  // In the same task as the scroll of the jump, so the turns show in its
  // frame: a render would come a frame later.
  const uncover = React.useCallback(() => {
    const view = viewport.current
    if (view !== null) coverConversation(view, false)
    if (cover.current !== null) cover.current.hidden = true
    setCovered(false)
  }, [])
  // From the jump on, the scroll events keep the place again: the scroll of
  // the jump itself keeps the turn it opened at, or the end when the kept
  // message is gone. The pause of the pages ends at that scroll event.
  const jumped = React.useCallback(
    (lost: boolean) => {
      restoringNow.current = false
      lostPlace.current = lost
      uncover()
    },
    [uncover],
  )
  const stopLoad = earlier?.stop
  const restored = React.useCallback(() => {
    restoringNow.current = false
    uncover()
    setRestoring(false)
    // The owner who scrolls or sends does not wait for the kept place.
    stopLoad?.()
  }, [uncover, stopLoad])
  // The retry of a failed page. When the view lost its place to that failure,
  // it opens at the place again: the same read, the same cover and the jump.
  const retry = () => {
    if (!lostPlace.current) {
      earlier?.load()
      return
    }
    lostPlace.current = false
    restoringNow.current = true
    setRestoring(true)
    setCovered(true)
    earlier?.load(holdsPlace)
  }
  // An owner who scrolls before the jump keeps that place: the jump does
  // not come, as in the history restore of Chromium.
  React.useEffect(() => {
    const view = viewport.current
    if (view === null || !restoring) return
    const onKey = (event: KeyboardEvent) => {
      if (keyScrolls(event)) restored()
    }
    // A drag of the scrollbar thumb is a scroll of the owner, as in
    // Chromium. A press on the view itself, not on a part inside it, may be
    // on its scrollbar or in its side margin. The target, not the place of
    // the press: an overlay scrollbar (macOS) has no width. So the press
    // only arms the cancel. A scroll before the press ends cancels the jump
    // when the scroll alone moved the message at the top: both of its edges
    // moved by the scroll, to the pixel. A press in the margin does not
    // scroll, and the jump still comes. The content can move under the
    // press too, and then the message moves by more or less than the scroll:
    // a page that lands above it moves it down with no scroll at the top of
    // the view (the browser keeps no place at scroll offset 0), and the
    // scroller or the browser then scrolls to keep the place. An image that
    // loads in it moves only one edge. Such a scroll does not cancel, and the
    // next scroll compares with the place after it. With no message at the
    // press, any scroll cancels.
    let pressed: ({ id: string | null; scrollTop: number } & Edges) | null =
      null
    const place = () => {
      const at = topMessageAt(view)
      return {
        id: at?.id ?? null,
        top: at?.top ?? 0,
        bottom: at?.bottom ?? 0,
        scrollTop: view.scrollTop,
      }
    }
    const onPointer = (event: PointerEvent) => {
      if (event.target === event.currentTarget) pressed = place()
    }
    const onRelease = () => {
      pressed = null
    }
    // A press that ended with no pointerup (out of the window) ends at the
    // next move with no button held. Not at a blur: a drag can go on in a
    // window that lost the focus.
    const onMove = (event: PointerEvent) => {
      if (event.buttons === 0) pressed = null
    }
    const onScroll = () => {
      if (pressed === null) return
      const at = pressed
      const now = at.id === null ? null : messageEdges(view, at.id)
      const by = view.scrollTop - at.scrollTop
      if (
        now === null ||
        (Math.abs(by) >= 1 &&
          Math.abs(now.top - (at.top - by)) < 1 &&
          Math.abs(now.bottom - (at.bottom - by)) < 1)
      ) {
        restored()
        return
      }
      pressed = { ...now, id: at.id, scrollTop: view.scrollTop }
    }
    view.addEventListener("wheel", restored, { passive: true })
    view.addEventListener("touchmove", restored, { passive: true })
    view.addEventListener("keydown", onKey)
    view.addEventListener("pointerdown", onPointer)
    view.addEventListener("scroll", onScroll, { passive: true })
    // The press can end outside the view, or out of the window with no
    // pointerup.
    window.addEventListener("pointerup", onRelease, true)
    window.addEventListener("pointercancel", onRelease, true)
    window.addEventListener("pointermove", onMove, true)
    return () => {
      view.removeEventListener("wheel", restored)
      view.removeEventListener("touchmove", restored)
      view.removeEventListener("keydown", onKey)
      view.removeEventListener("pointerdown", onPointer)
      view.removeEventListener("scroll", onScroll)
      window.removeEventListener("pointerup", onRelease, true)
      window.removeEventListener("pointercancel", onRelease, true)
      window.removeEventListener("pointermove", onMove, true)
    }
  }, [restoring, restored])
  const [jumping, setJumping] = useSmoothJump(viewport)
  // The place of each scroll, kept when the view closes: the element is out
  // of the page by then. It starts at the kept place, so a view that closes
  // before a scroll (the second mount of React dev) keeps it.
  React.useEffect(() => {
    const view = viewport.current
    if (view === null || threadId === undefined) return
    let anchor: string | null = restore ?? null
    const onScroll = () => {
      // While the view loads the pages up to the kept message, its place
      // is not the owner's: a switch away then keeps the kept message.
      if (restoringNow.current) return
      const gap = view.scrollHeight - view.scrollTop - view.clientHeight
      anchor = gap <= END_SLACK_PX ? null : topMessage(view)
    }
    view.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      view.removeEventListener("scroll", onScroll)
      if (anchor === null) scrollAnchors.delete(threadId)
      else scrollAnchors.set(threadId, anchor)
    }
  }, [threadId, restore])
  // Whether the view shows the last entry, for the seen mark of the shell
  // (protocol 5.16): after each scroll, and after each change of the size
  // of the view or of its messages, as a new entry below the view does.
  React.useEffect(() => {
    const view = viewport.current
    if (view === null || threadId === undefined) return
    const measure = () => {
      const gap = view.scrollHeight - view.scrollTop - view.clientHeight
      setThreadAtEnd(threadId, gap <= END_SLACK_PX)
    }
    measure()
    view.addEventListener("scroll", measure, { passive: true })
    const resize = new ResizeObserver(measure)
    resize.observe(view)
    for (const child of view.children) resize.observe(child)
    return () => {
      view.removeEventListener("scroll", measure)
      resize.disconnect()
      setThreadAtEnd(threadId, false)
    }
  }, [threadId])
  return (
    <ConversationProvider
      autoScroll
      defaultScrollPosition={
        restore === undefined && jump === undefined ? "end" : "start"
      }
    >
      <ThreadAutomationsProvider
        threadId={threadId}
        runner={runner.id}
        runnerName={runner.name}
        provider={provider}
      >
        {/* The view keeps its scrollbar at the side of the window: its
            padding gives the card its room. */}
        <Conversation className="-mr-(--card-room,0px) w-auto">
          <ConversationContent
            className={cn(COLUMN, AT_END)}
            label="Thread"
            ref={content}
            viewportRef={viewport}
            roomRef={room}
            before={
              earlier !== null && (
                <EarlierTurnsSkeleton
                  earlier={earlier}
                  viewport={viewport}
                  paused={restoring || jumping}
                  onRetry={retry}
                />
              )
            }
          >
            <OutputClosedContext value={outputClosed}>
              <OpenPlaceContext value={jump?.place ?? null}>
                {first !== null && branchedAt === 0 && (
                  <BranchedFrom thread={first} />
                )}
                {items.map(({ id, turn, child }, index) => (
                  // The message of the owner in the last turn of a child chat
                  // must not change the key: the chat would close.
                  <ConversationItem
                    key={child === null ? (keys.get(id) ?? id) : id}
                    id={id}
                  >
                    <ThreadTurnView
                      turn={turn}
                      child={child}
                      last={index === items.length - 1}
                      close={answersRowAbove(turn, items[index - 1]?.turn)}
                    />
                    {first !== null && branchedAt === index + 1 && (
                      <BranchedFrom thread={first} afterTurn />
                    )}
                  </ConversationItem>
                ))}
              </OpenPlaceContext>
            </OutputClosedContext>
          </ConversationContent>
          <MessageRail
            turns={turns}
            itemOf={itemOf}
            earlier={earlier}
            paused={restoring || jumping}
            viewport={viewport}
            content={content}
            onJump={(smooth) => {
              restored()
              setJumping(smooth)
            }}
          />
          {covered && (
            <div
              ref={cover}
              data-slot="thread-restore-skeleton"
              aria-hidden
              className="pointer-events-none absolute inset-0 flex flex-col justify-end overflow-hidden pr-(--card-room,0px)"
            >
              <ThreadTurnsSkeleton />
            </div>
          )}
        </Conversation>
      </ThreadAutomationsProvider>
      <SendScroll
        scrollRef={sendScrollRef}
        onSend={restored}
        viewport={viewport}
      />
      {opensAt && restoring && (
        <RestoreScroll
          anchor={itemIdOf(itemOf, jump === undefined ? restore : jump.turn)}
          holds={holdsPlace}
          part={jump?.place.part ?? noPart}
          words={jump?.place.words}
          earlier={earlier}
          itemOf={itemOf}
          viewport={viewport}
          onJump={jumped}
          onDone={restored}
          scrollRef={endScrollRef}
        />
      )}
      {!opensAt && <EndScroll scrollRef={endScrollRef} />}
      <EndInFrame content={content} viewport={viewport} />
      <DockRoom
        dock={dockRef}
        content={content}
        viewport={viewport}
        room={room}
        closed={outputClosed}
      />
      <ThreadFoot viewport={viewport} />
      <KeepChat beside={beside} viewport={viewport} />
    </ConversationProvider>
  )
}

/**
 * The focus goes back to the part that had it when the review closes
 * (review screen spec 3.1): the row or the button that opened it. Gives the
 * ref for the last part of the view that took the focus. `fallback` takes
 * it when that part is gone, as a row of the phone sheet is, and after a
 * cold link to the review. With no fallback, the composer takes it.
 */
function useFocusBack(
  covered: boolean,
  fallback: React.RefObject<HTMLElement | null>,
) {
  const last = React.useRef<HTMLElement | null>(null)
  const wasCovered = React.useRef(covered)
  const composer = useThreadActions()?.field
  React.useLayoutEffect(() => {
    const opens = wasCovered.current && !covered
    wasCovered.current = covered
    if (!opens) return
    const target = last.current?.checkVisibility()
      ? last.current
      : (fallback.current ?? composer?.current)
    target?.focus({ preventScroll: true })
  }, [covered, fallback, composer])
  return last
}

/**
 * The contexts of the view, with the file opener of "Open in" (desktop
 * shell issue 17): a Changes row and a link of a message read it. The
 * stored entries have a context of their own, so a delta keeps its value.
 */
function ViewContexts({
  view,
  entries,
  openPath,
  children,
}: {
  view: React.ComponentProps<typeof ThreadViewProvider>["value"]
  entries: React.ContextType<typeof ThreadEntriesContext>
  openPath: React.ContextType<typeof OpenPathContext>
  children: React.ReactNode
}) {
  return (
    <ThreadViewProvider value={view}>
      <ThreadEntriesContext value={entries}>
        <OpenPathContext value={openPath}>
          <FileLinkContext value={openPath}>{children}</FileLinkContext>
        </OpenPathContext>
      </ThreadEntriesContext>
    </ThreadViewProvider>
  )
}

export function ThreadView({
  source,
  history,
  summary,
  info,
  threadId,
  slots = {},
  openAt,
  saved = null,
  keepIn = null,
}: {
  source: SessionSource
  /** Loads the pages before the tail of the view (thread protocol 5.14). */
  history?: LoadHistory
  /**
   * The summary of the thread: its title and place while the view holds a
   * tail with no `thread.start`.
   */
  summary?: ThreadSummary
  /** The id of the thread, for the open state of its panel. */
  threadId?: string
  /** The source that serves the view, for the details card. */
  info: SourceInfo | null
  slots?: ThreadSlots
  /** The entry to open at, from a hit of the log search, with its history key. */
  openAt?: { seq: number; words?: string; key: string }
  /** The copy of the thread on this device, to draw until the stream runs. */
  saved?: SavedLog | null
  /** Where the view keeps the log on this device, or null to keep none. */
  keepIn?: SavedThreads | null
}) {
  // A thread that the new thread page just started comes with its log,
  // read up to `live`, so the first frame shows the thread and its state.
  // Read in the initializer, which Strict Mode runs twice, and dropped in
  // an effect.
  const [primed] = React.useState(() =>
    threadId === undefined ? null : primedLogOf(threadId),
  )
  React.useEffect(() => {
    if (threadId !== undefined) dropPrimedLog(threadId)
  }, [threadId])
  const machine = useMachineKey()
  const { log, connection, earlier, inStepAt, sureAt } = useThreadLog(
    source,
    history,
    primed,
    saved,
  )
  useKeptThread(keepIn, threadId, log, connection, inStepAt, sureAt)
  // A sent message shows as its turn at once, with "Working", so nothing
  // moves when the stream returns it.
  const [early, showEarly] = React.useState<Outgoing | null>(null)
  const [steers, setSteers] = React.useState<readonly Outgoing[]>([])
  const showSteers = React.useCallback((next: readonly Outgoing[]) => {
    setSteers((all) =>
      all.length === next.length &&
      all.every((o, i) => o.command === next[i]?.command)
        ? all
        : next,
    )
  }, [])
  const { log: shownLog, done } = React.useMemo(() => {
    const view = withEarly(log, early)
    return { ...view, log: withEarlySteers(view.log, steers) }
  }, [log, early, steers])
  if (done) showEarly(null)
  const viewState = shownLog.state
  const working =
    viewState?.state === "running" || viewState?.state === "waiting"
  // A limit line goes at its reset time, and its day changes, also in a thread with no turn
  // that runs (spec 5.3).
  const limitChanges = React.useMemo(
    () => limitChangesOf(log.entries),
    [log.entries],
  )
  // The log can draw: it is whole, or it is the copy of this device.
  const draws = log.live || log.copied
  const clock = useRunnerNow(working, log.clockOffsetMs, limitChanges)
  // The clock of a turn in the copy stops where the copy stops: no one knows
  // if the turn still runs.
  const now = log.live || inStepAt === null ? clock : Math.min(clock, inStepAt)
  const placeFolder = summary?.place.folder ?? null
  // The turns of the last fold, so a new entry folds only its own turn.
  // A turn of another log never matches: the key holds its entry objects.
  const [turnsCache] = React.useState(createThreadTurnsCache)
  // A tail holds no `thread.start` until its oldest page loads, so the
  // summary gives the provider until then (thread protocol 5.13). A new
  // branch has its start before a list names it.
  const start = threadStartOf(log.entries)
  const branchOf = summary?.branchOf ?? start?.branchOf
  const copied = branchOf?.copied ?? 0
  const turns = React.useMemo(
    () => threadTurns({ log: shownLog, now, placeFolder, copied }, turnsCache),
    [shownLog, now, placeFolder, copied, turnsCache],
  )
  // With no pick of the owner, the panel opens once a turn has ended with
  // something to show: a file it changed or a pull request. Never while the
  // turn runs, so the reply does not get narrower as it streams.
  const noGit = outsideGit(log.state, start?.place ?? summary?.place)
  const panelHasWork = turns.some(
    (turn) =>
      !turn.running &&
      (turn.pullRequests.length > 0 ||
        // In no repository, the panel has no changes to show.
        (!noGit &&
          turn.steps.some(
            (step) => step.verb === "Edit" || step.verb === "Delete",
          ))),
  )
  const [panelOpen, togglePanel] = usePanelOpen(threadId, panelHasWork)
  // The phone has no panel: the more menu opens it as a sheet (spec 5.12).
  const phone = useIsPhone()
  const [moreOpen, setMoreOpen] = React.useState(false)
  const moreButton = React.useRef<HTMLButtonElement>(null)
  const reviewing = slots.review !== undefined
  // The drawer of a wide window takes room beside the thread. The thread
  // panel gives it its place, and comes back when the drawer goes.
  const beside = useDrawer((drawer) => drawer.beside) && reviewing && !phone
  const drawerFull = useDrawer((drawer) => drawer.full)
  const covered = reviewing && (phone || drawerFull)
  // The card gives its place to the drawer, as the panel does.
  const { ref: column, fits, holds } = useCardColumn()
  const roomy = fits && slots.family === undefined
  const card = useCardOpen(roomy)
  const cardButton = React.useRef<HTMLButtonElement>(null)
  const hasCard = slots.card !== undefined && !phone && !beside
  // The review opens from the sheet too, and covers it.
  if (reviewing && moreOpen) setMoreOpen(false)
  // A closed review can still hold the app out of reach for a moment.
  const holdsApp = useDrawer(
    (drawer) => drawer.full && drawer.thread === threadId,
  )
  const lastFocusRef = useFocusBack(reviewing || holdsApp, moreButton)
  const sendScrollRef = React.useRef<(() => () => void) | null>(null)
  const toEnd = React.useCallback(
    () => sendScrollRef.current?.() ?? (() => {}),
    [],
  )
  const context = React.useMemo(
    () => ({ log, info, now, turns, toEnd }),
    [log, info, now, turns, toEnd],
  )
  const provider = start?.provider ?? summary?.provider ?? null
  const slotState = React.useMemo(
    () => ({
      log,
      turns,
      toEnd,
      viewState,
      showEarly,
      showSteers,
      provider,
      inStepAt,
    }),
    [log, turns, toEnd, viewState, showEarly, showSteers, provider, inStepAt],
  )
  const endScrollRef = React.useRef<(() => void) | null>(null)
  const dock = React.useRef<HTMLDivElement>(null)
  const [composerDock] = React.useState(createComposerDock)
  // A hit before the first entry of the log is in a page that has not
  // loaded (thread protocol 5.14): the jump has no turn until it does.
  const first = log.entries[0]?.seq
  const beforeLog =
    openAt !== undefined &&
    earlier !== null &&
    first !== undefined &&
    openAt.seq < first
  const jumpTurn =
    openAt === undefined || beforeLog
      ? undefined
      : turnOfSeq(log.entries, openAt.seq)
  const jumpSteer =
    openAt === undefined ? null : steerOfSeq(log.entries, openAt.seq)
  const part = React.useRef<HTMLDivElement>(null)
  const jump = React.useMemo(
    () =>
      openAt === undefined || (jumpTurn === undefined && !beforeLog)
        ? undefined
        : {
            turn: jumpTurn,
            key: openAt.key,
            place: {
              seq: openAt.seq,
              steer: jumpSteer,
              words: openAt.words,
              part,
            },
          },
    [openAt, jumpTurn, jumpSteer, beforeLog],
  )

  // A tail holds no `thread.start` until its first page loads, and its
  // first message is not the first of the thread: the summary has the
  // title and the place (thread protocol 5.13). With no summary, a tail
  // takes a title only from a `thread.update`, never from a message.
  const tail = start === null && log.before !== null
  const title = tail
    ? (plainTitle(summary?.title) ??
      threadTitle(log.entries.filter((e) => e.event.type !== "user.message")) ??
      "Thread")
    : (threadTitle(log.entries, summary) ?? (log.live ? "New thread" : ""))
  const runner = start?.runner ?? summary?.runner
  const threadPlace = start?.place ?? summary?.place
  const place = placeOf(runner, info, machine)
  // "Open in" needs the shell and a folder of a thread of this Mac. The main
  // process takes the folder from the runner again (desktop shell 17).
  const thread = threadId ?? summary?.id
  const openIn =
    shell !== undefined &&
    machine === HOME &&
    place === "This Mac" &&
    thread !== undefined &&
    threadPlace?.folder !== undefined
      ? thread
      : null
  // The terminal needs the shell and a thread of this Mac (issue 17), or of a
  // machine that the owner added.
  const terminalOn =
    shell !== undefined &&
    thread !== undefined &&
    (place === "This Mac" || isOther(machine))
  useOpenInEditorKey(openIn)
  const { openLast } = useOpenInEditor(openIn ?? "")
  const openPath = React.useMemo(
    () =>
      openIn === null
        ? null
        : (target: OpenTarget & { path: string }) =>
            openLast({ base: "folder", ...target }),
    [openIn, openLast],
  )

  const hasChanges =
    log.state !== null &&
    typeof log.state.changes === "object" &&
    (log.state.changes.uncommitted.files.length > 0 ||
      Boolean(log.state.changes.branch?.files.length))
  React.useEffect(() => {
    if (threadId === undefined) return
    setThreadChanged(threadId, hasChanges)
    return () => setThreadChanged(threadId, false)
  }, [threadId, hasChanges])

  if (connection === "not_found") return <ThreadGone />
  if (!log.live && log.entries.length === 0) {
    return slots.down === undefined ? (
      <ThreadViewSkeleton threadId={threadId} slots={slots} />
    ) : (
      <div data-slot="thread-view" className="flex h-full min-h-0 flex-col">
        <header className="flex h-[52px] shrink-0 items-center gap-2.5 border-b pr-4 pl-5">
          <SidebarButton />
          <h1 className="min-w-0 truncate text-sm font-semibold">Thread</h1>
        </header>
        {slots.down}
      </div>
    )
  }
  // The follow subscribes again from its cursor after a drop. Until then
  // the turns stay, with a notice in place of the state pill.
  const reconnecting = connection === "connecting"
  // The summary knows the repository of an old thread and the top folder of
  // its checkout, and the log does not.
  const named = summary?.place ?? threadPlace
  const label = repositoryLabel(named)
  const status = log.state === null ? null : threadStatus(shownLog, turns)

  return (
    <ViewContexts view={context} entries={log.entries} openPath={openPath}>
      <ThreadViewContext value={slotState}>
        <ThreadLogContext value={log}>
          <ComposerDockContext value={composerDock}>
            <DrawerSized
              data-slot="thread-view"
              // The review of a phone covers the view. It keeps its size, so
              // its scroll place, its terminal and its composer stay as they
              // are. The drawer of a wide window takes the whole app out of
              // reach when it covers it.
              inert={reviewing && phone}
              // The composer in the dock of the review sends its focus here
              // too, and the place to go back to stays.
              onFocus={(event) => {
                if (!covered) lastFocusRef.current = event.target
              }}
              className={cn(
                "flex h-full min-h-0 flex-col",
                reviewing && phone && "invisible",
                beside && BESIDE,
              )}
            >
              {phone ? (
                <PhoneHeader
                  title={title}
                  line={
                    <PlaceLine
                      label={label}
                      repository={named?.repository}
                      rest={
                        <>
                          {/* A short place shows whole, as the name gives
                            way first. A long place truncates. */}
                          <span className="min-w-0 truncate">
                            {place ?? "Mac"}
                          </span>
                          <PhoneState
                            status={status}
                            reconnecting={reconnecting}
                          />
                        </>
                      }
                    />
                  }
                  action={
                    slots.panel !== undefined && (
                      <MoreButton
                        ref={moreButton}
                        onClick={() => setMoreOpen(true)}
                      />
                    )
                  }
                />
              ) : (
                <TopBar
                  threadId={threadId}
                  title={title}
                  repository={named?.repository}
                  label={label}
                  setup={setupOf(summary?.worktree)}
                  status={status}
                  reconnecting={reconnecting}
                  card={hasCard ? { ...card, button: cardButton } : null}
                  panel={
                    slots.panel === undefined || beside
                      ? null
                      : { open: panelOpen, toggle: togglePanel }
                  }
                  views={slots.views}
                />
              )}
              {phone && <PhoneViewSwitch views={slots.views} />}
              <div className="flex min-h-0 flex-1">
                <div className="flex min-w-0 flex-1 flex-col">
                  <ChatColumn
                    ref={column}
                    room={card.kept && hasCard && slots.family === undefined}
                    card={
                      hasCard &&
                      card.open &&
                      // oxlint-disable-next-line react/refs -- onClose reads the ref at a press, not in the render
                      slots.card?.({
                        // Under the full review, the keys are of the review.
                        over: card.over && !covered,
                        // The terminal and the sidebar keep their own Escape.
                        holds: (target) =>
                          target === document.body ||
                          cardButton.current?.contains(target) === true ||
                          holds(target),
                        onClose: () => {
                          cardButton.current?.focus()
                          card.toggle()
                        },
                        openIn,
                        place,
                      })
                    }
                  >
                    {slots.family ?? (
                      <>
                        {draws ? (
                          <Turns
                            // A new hit of the log search opens the view again.
                            key={
                              openAt === undefined
                                ? threadId
                                : `${threadId ?? ""} ${openAt.key}`
                            }
                            turns={turns}
                            threadId={threadId}
                            earlier={earlier}
                            endScrollRef={endScrollRef}
                            sendScrollRef={sendScrollRef}
                            jump={jump}
                            dockRef={dock}
                            runner={{ id: runner ?? null, name: place }}
                            provider={provider}
                            beside={beside}
                            first={branchOf?.thread ?? null}
                          />
                        ) : (
                          <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden">
                            <ThreadTurnsSkeleton />
                          </div>
                        )}
                        {/* It shrinks on a short screen, so the composer stays in view. */}
                        <div ref={dock} className="flex min-h-0 flex-col">
                          {slots.cards}
                        </div>
                        {slots.planLine}
                      </>
                    )}
                    {/* The composer stays under the family, out of sight: it holds
                    the files of the draft and the messages on their way. It
                    draws into a box that the review can borrow. */}
                    <div
                      hidden={slots.family !== undefined}
                      className="contents"
                    >
                      <div ref={composerDock.home} className="contents" />
                      {createPortal(slots.composer, composerDock.host)}
                    </div>
                    {draws && slots.family === undefined && (
                      <AfterComposer scrollRef={endScrollRef} />
                    )}
                  </ChatColumn>
                  {terminalOn && slots.terminal}
                </div>
                {!phone && panelOpen && slots.panel !== undefined && (
                  <ThreadPanelSide hidden={beside} onClose={togglePanel}>
                    {slots.panel}
                  </ThreadPanelSide>
                )}
              </div>
              {phone && slots.panel !== undefined && (
                <PhoneSheet
                  open={moreOpen}
                  onOpenChange={setMoreOpen}
                  title="Pull requests and details"
                  hideTitle
                  slot="phone-more-sheet"
                  opener={moreButton}
                >
                  <PanelPlaceContext value="sheet">
                    {slots.panel}
                  </PanelPlaceContext>
                </PhoneSheet>
              )}
            </DrawerSized>
            {slots.review}
          </ComposerDockContext>
        </ThreadLogContext>
      </ThreadViewContext>
    </ViewContexts>
  )
}
