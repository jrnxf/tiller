import {
  buildOutline,
  callArgument,
  callPhase,
  commandLine,
  commandOf,
  foldLine,
  formatDuration,
  formatStepDuration,
  replyOf,
  shortPath,
  type ApprovalCardState,
  type Outline,
  type OutlineCall,
  type OutlineChapter,
  type OutlineSection,
  type ReplyTurn,
  type StreamStep,
  shownWorkMs,
  type Turn,
  workedMs,
  writesUnseen,
} from "@jrnxf/tiller/chat/client"
import { FLIP_BACK_HOLD_MS } from "@jrnxf/tiller/chat/client"
import {
  ChevronRightIcon,
  ListChecksIcon,
  ShieldQuestionIcon,
} from "lucide-react"
import * as React from "react"

import { useAnchorRef, type AnchorRef, type RegisterAnchor } from "./anchors"
import { ApprovalCard, AnswerError } from "./approval-card"
import { callDiff } from "./call-detail"
import { opensInSheet } from "./call-sheet"
import { STEP_ROW_GRID, StepClock, StepIcon, StepRow } from "./chat-tool"
import { CopyAction } from "./copy-action"
import {
  emptySlot,
  pickSlot,
  replySlot,
  sameState,
  type SlotState,
} from "./live-slot"
import { kindIcon } from "./steps"
import {
  ChainOfThought,
  ChainOfThoughtContent,
} from "@/components/ai/chain-of-thought"
import {
  Message,
  MessageActions,
  MessageContent,
  MessageResponse,
} from "@/components/ai/message"
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "@/components/ai/reasoning"
import { Collapsible, CollapsibleTrigger } from "@/components/ui/collapsible"
import { MessageScrollerItem } from "@/components/ui/message-scroller"
import { ClockOffsetContext } from "@/hooks/use-elapsed-ms"
import { cn } from "@/lib/utils"

/**
 * What the host shows at the step that failed. The host knows why the
 * session failed and what the user can do about it.
 */
export type TurnFailure = {
  /** The error line of the failed call, for its row. Null for none. */
  call(step: StreamStep): { error: string | null }
  /**
   * The card under the work: why the run stopped at the failed step, what
   * to do, and the retry. `anchorRef` receives its buttons, for a pinned bar.
   */
  after(step: StreamStep, anchorRef: AnchorRef): React.ReactNode
}

/** What the rows of the work need from the reply around it. */
type Context = {
  cards: ReadonlyMap<number, ApprovalCardState>
  failure: TurnFailure | null
  registerAnchor?: RegisterAnchor
  folder: string | null
  /** The runner clock less the browser clock, for the hover times. */
  offset: number
  /**
   * A running call outside the live slot shows: it revealed (spec 4.3). Once
   * the run ended, a call shows while it runs, with no delay.
   */
  shows(call: OutlineCall): boolean
}

/* ------------------------------------------------------------------
   Clock
------------------------------------------------------------------ */

/**
 * The ticking clock of the page that holds the transcript, on the runner
 * clock. A page that also shows a clock of its own, as the header of a run,
 * gives its time here, so both read the same time in the same draw.
 */
export const LiveNowContext = React.createContext<number | null>(null)

/**
 * The time now on the runner clock. It ticks each second while the reply
 * is live, and stays still once it ended. It reads `LiveNowContext` while
 * live, when the page gives it.
 */
function useServiceNow(live: boolean): number {
  const offset = React.use(ClockOffsetContext)
  const shared = React.use(LiveNowContext)
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (!live || shared !== null) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live, shared])
  return live && shared !== null ? shared : now + offset
}

/**
 * The runner clock for a live state, read at each draw, and the timer that
 * draws again at the next edge of the state: pass that edge to `useWakeAt`
 * with `setClock`. A state that a new event starts gets the time it draws,
 * not the last tick of the reply, which can be a second old.
 */
function useEdgeClock(): {
  now: number
  setClock: React.Dispatch<React.SetStateAction<number>>
} {
  const offset = React.use(ClockOffsetContext)
  // The browser clock of the edge that the last timer woke for, so a timer
  // that fires early still draws past its edge.
  const [clock, setClock] = React.useState(0)
  // oxlint-disable-next-line react/purity -- a live state stamps the time it draws, and a hold counts from it
  const now = Math.max(clock, Date.now()) + offset
  return { now, setClock }
}

/** Draws again at `at` on the runner clock (see `useEdgeClock`). */
function useWakeAt(
  at: number | null,
  setClock: React.Dispatch<React.SetStateAction<number>>,
): void {
  const offset = React.use(ClockOffsetContext)
  React.useEffect(() => {
    if (at === null) return
    // One millisecond late, so the clock is past the edge when it draws,
    // even when the timer fires early or the wall clock steps back.
    const timer = setTimeout(
      () => setClock(Math.max(Date.now(), at - offset + 1)),
      Math.max(0, at - offset - Date.now() + 1),
    )
    return () => clearTimeout(timer)
  }, [at, offset, setClock])
}

/** True while the runner clock is before `at`. It draws again at `at`. */
function useBefore(at: number | null): boolean {
  const { now, setClock } = useEdgeClock()
  const before = at !== null && now < at
  useWakeAt(before ? at : null, setClock)
  return before
}

/** The start of a step on the runner clock, for its hover time. */
function stepAt(step: StreamStep): number | null {
  return step.openedAt ?? step.startedAt ?? step.inputAt
}

/* ------------------------------------------------------------------
   The reply
------------------------------------------------------------------ */

/**
 * The turn of the model as an item of the scroller, so the pinned bar can
 * jump to it. It carries the number and the steps of the turn.
 */
function TurnItem({
  turn,
  className,
  children,
}: {
  turn: Turn
  className?: string
  children: React.ReactNode
}) {
  return (
    <MessageScrollerItem
      messageId={turn.id}
      className={cn("[content-visibility:visible]", className)}
    >
      <div
        data-turn={turn.index}
        data-first-step={turn.steps[0]?.step}
        data-last-step={turn.steps.at(-1)?.step}
        aria-label={`Turn ${turn.index}`}
        className="flex flex-col gap-3"
      >
        {children}
      </div>
    </MessageScrollerItem>
  )
}

/** True while the model writes the text of the turn. */
function writes(turn: Turn): boolean {
  return turn.steps.some((s) => s.kind === "text" && s.status === "running")
}

/**
 * The first paragraph of a long summary, and the rest. A text of one
 * paragraph has no rest.
 */
function firstParagraph(text: string): { head: string; more: boolean } {
  const trimmed = text.trim()
  const cut = trimmed.search(/\n\s*\n/)
  return cut === -1
    ? { head: trimmed, more: false }
    : { head: trimmed.slice(0, cut), more: true }
}

/**
 * The text of the reply. A summary at the end of a long run shows its first
 * paragraph, and opens to the whole of it.
 */
function ReplyText({
  text,
  streaming = false,
  clamp,
}: {
  text: string
  streaming?: boolean
  clamp: boolean
}) {
  const [full, setFull] = React.useState(false)
  const { head, more } = firstParagraph(text)
  const short = clamp && more && !full
  return (
    <>
      <MessageContent>
        <MessageResponse
          data-slot="turn-text"
          text={short ? head : text}
          streaming={streaming}
        />
      </MessageContent>
      {clamp && more && (
        <button
          type="button"
          onClick={() => setFull((value) => !value)}
          className="-mx-1.5 -mt-1 w-fit rounded-md px-1.5 text-ui leading-6 text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {full ? "Show less" : "Show the full summary"}
        </button>
      )}
    </>
  )
}

/** "Worked 1m 12s", or "Worked" with no time. */
function workedLine(ms: number): string {
  return ms > 0 ? `Worked ${formatStepDuration(ms)}` : "Worked"
}

/**
 * The work time that the header shows (see `shownWorkMs`). The high mark
 * moves only while the reply runs, so a page that opens on an ended run
 * shows the time of the runner.
 */
function useRisingMs(ms: number, running: boolean): number {
  const [high, setHigh] = React.useState(0)
  const shown = shownWorkMs(ms, high, running)
  if (running && shown !== high) setHigh(shown)
  return shown
}

/**
 * The replies that this tab mounts, by `replyKey`: how many mounts hold
 * each, and whether the tab showed it while its run was live. The work of
 * a watched reply stays open when its run ends, so nothing moves under the
 * eyes of the owner (owner decision 2026-12-14). A page that opens on a run
 * that ended shows its work closed, so a key goes when the last reply with
 * it unmounts. A follow-up mounts the run page again: the key stays when a
 * new mount takes it in the same task, as in one commit of React.
 */
const replyMarks = new Map<string, { mounts: number; watched: boolean }>()

/**
 * The first step of the reply and when it opened, for `replyMarks`. Not the
 * turn id: the page of a follow-up gives the turns of an earlier run ids of
 * their own, and each run of a thread counts its steps from 1. Null for a
 * step from before the runner named its open time: such a run is not live.
 */
function replyKey(turns: readonly ReplyTurn[]): string | null {
  const step = turns[0]?.turn.steps[0]
  if (step === undefined || step.openedAt === null) return null
  return `${step.step}@${step.openedAt}`
}

/** True when this tab showed the reply while its run was live. */
function useWatchedLive(
  turns: readonly ReplyTurn[],
  running: boolean,
): boolean {
  const key = replyKey(turns)
  React.useEffect(() => {
    if (key === null) return
    const mark = replyMarks.get(key) ?? { mounts: 0, watched: false }
    mark.mounts += 1
    replyMarks.set(key, mark)
    return () => {
      mark.mounts -= 1
      queueMicrotask(() => {
        if (mark.mounts === 0 && replyMarks.get(key) === mark) {
          replyMarks.delete(key)
        }
      })
    }
  }, [key])
  React.useEffect(() => {
    const mark = key === null ? undefined : replyMarks.get(key)
    if (running && mark !== undefined) mark.watched = true
  }, [running, key])
  return running || (key !== null && replyMarks.get(key)?.watched === true)
}

function count(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`
}

/** The reply has ended: no turn runs, and the run waits for nothing. */
export function replyEnded(
  turns: readonly ReplyTurn[],
  thinking: boolean,
  active: boolean,
): boolean {
  const live = thinking || turns.some((t) => t.turn.live)
  return !live && !active && replyOf(turns, thinking).reply !== null
}

/** When the reply started on the runner clock: its first step, or the thought. */
function startOf(
  turns: readonly ReplyTurn[],
  thinkingSince: number | null,
): number | null {
  const starts = turns
    .flatMap((t) => t.turn.steps.map(stepAt))
    .filter((at): at is number => at !== null)
  return starts.length > 0 ? Math.min(...starts) : thinkingSince
}

/**
 * The reply of the agent to one message, in one order at all times: the
 * work, the cards that wait for the owner or say why the run stopped, then
 * the answer. While the run is live, the work is open under a status line
 * that says what the agent does now. When it ends, the work stays open if
 * this tab watched it live, so nothing moves. A page that opens on an ended
 * reply shows the work closed to one line, unless the run failed. The owner
 * can open or close it.
 */
export function AgentMessage({
  turns,
  cards,
  failure,
  thinking,
  thinkingSince = null,
  active,
  registerAnchor,
  receipt,
  actions,
}: {
  turns: readonly ReplyTurn[]
  /** The calls of a waiting run that show an approval card, by step. */
  cards: ReadonlyMap<number, ApprovalCardState>
  failure: TurnFailure | null
  /** The model works on its next turn, after the last one here. */
  thinking: boolean
  /** When the model began to work on its next turn, on the runner clock. */
  thinkingSince?: number | null
  /** The run of these turns is live: running, or waiting for an answer. */
  active: boolean
  /** Receives the buttons of each card and of the retry, for the pinned bar. */
  registerAnchor?: RegisterAnchor
  /** What the run made, such as its pull request, under an ended reply. */
  receipt?: React.ReactNode
  /** More buttons beside the copy button, once the reply ends. */
  actions?: React.ReactNode
}) {
  // A reply that ended stays the reply for the flip-back hold after the model
  // goes back to work, as the run most often ends in that time. Else the
  // text goes back into the work for a few frames before the end (spec 4.1).
  const live = thinking || turns.some((t) => t.turn.live)
  const running = active || live
  const now = useServiceNow(running)
  const offset = React.use(ClockOffsetContext)
  const holding = useBefore(
    thinking && thinkingSince !== null
      ? thinkingSince + FLIP_BACK_HOLD_MS
      : null,
  )
  const { work, reply } = replyOf(turns, thinking && !holding)
  const failedStep = turns.find((t) => t.failedStep !== null)?.failedStep
  const outline = buildOutline({
    turns: work,
    now,
    live: running,
    replied: reply !== null,
  })
  const slot = useLiveRows({
    outline,
    cards,
    between: thinking,
    since: thinkingSince,
    // The reply ends the slot: its text shows at once, under the work.
    live: running && reply === null,
    replying: running && reply !== null,
    serviceNow: now,
  })
  const context: Context = {
    cards,
    failure,
    registerAnchor,
    folder: outline.folder,
    offset,
    shows: slot.shows,
  }
  const groups = workGroups(outline, slot.live, context)
  const steps = groups.reduce((n, group) => n + stepCount(group), 0)
  const calls = outline.sections.flatMap((s) =>
    s.entries.flatMap((e) => (e.kind === "call" ? [e.call] : [])),
  )
  const asks = calls.filter((c) => cards.has(c.step.step))
  const waiting = asks.filter((c) => cards.get(c.step.step) === "open").length
  const failedCall = calls.find((c) => isFailed(c, context))
  const watched = useWatchedLive(turns, running)
  const [toggled, setToggled] = React.useState<boolean>()
  const open = toggled ?? (watched || failedStep !== undefined)
  const ended = reply !== null && !running
  const start = startOf(turns, thinkingSince)
  // Before its first turn, the reply counts from the thought.
  const workMs = useRisingMs(
    turns.length > 0
      ? workedMs(turns, now, live)
      : start === null || !running
        ? 0
        : now - start,
    running,
  )
  // The status line shows for the whole of a live reply, from its first
  // frame, so it never blinks out and back between two turns. A reply with
  // no work that the owner watched keeps it at the end, so the answer under
  // it does not move up.
  const head: WorkHead | null =
    waiting > 0
      ? { kind: "waits", count: waiting }
      : running
        ? {
            kind: "live",
            ms: workMs,
            now: nowText(slot.live, outline.folder, open),
          }
        : steps > 0
          ? {
              kind: "ended",
              text: [
                workedLine(workMs),
                count(steps, "step", "steps"),
                failedStep != null && `failed at step ${failedStep}`,
              ]
                .filter(Boolean)
                .join(" · "),
            }
          : watched
            ? { kind: "ended", text: workedLine(workMs) }
            : null
  const clamp = ended && (receipt != null || outline.chapters !== null)
  const replyText =
    reply === null
      ? null
      : reply.kind === "turn"
        ? reply.item.turn.text
        : reply.text
  return (
    <Message from="assistant" data-slot="agent-message" className="group/turn">
      {head !== null && (
        <ChainOfThought
          open={open}
          onOpenChange={setToggled}
          // A line with no work under it opens nothing.
          disabled={steps === 0}
        >
          <WorkHeader head={head} opens={steps > 0} />
          {steps > 0 && (
            <ChainOfThoughtContent className="pt-1 pb-0">
              <div data-slot="work-rows" className="flex flex-col">
                {groups.map((group) =>
                  group.kind === "chapter" ? (
                    <ChapterRow
                      key={group.key}
                      chapter={group.chapter}
                      number={group.number}
                    />
                  ) : (
                    <SectionView
                      key={group.key}
                      group={group}
                      context={context}
                    />
                  ),
                )}
              </div>
            </ChainOfThoughtContent>
          )}
        </ChainOfThought>
      )}
      {asks.length > 0 && <Cards calls={asks} context={context} />}
      {failedCall !== undefined && (
        <RetryPart call={failedCall} context={context} />
      )}
      {reply !== null &&
        (reply.kind === "turn" ? (
          <TurnItem turn={reply.item.turn}>
            {reply.item.turn.thinking !== "" && (
              <Reasoning isStreaming={false}>
                <ReasoningTrigger />
                <ReasoningContent>{reply.item.turn.thinking}</ReasoningContent>
              </Reasoning>
            )}
            <ReplyText
              text={reply.item.turn.text}
              streaming={writes(reply.item.turn)}
              clamp={clamp}
            />
          </TurnItem>
        ) : (
          <ReplyText text={reply.text} clamp={clamp} />
        ))}
      {ended && receipt}
      {ended && replyText !== null && (
        // The actions show on hover, at the end of the turn. A touch screen
        // has no hover, so they always show there.
        <MessageActions className="-mt-1.5 transition-opacity duration-150 group-hover/turn:opacity-100 focus-within:opacity-100 [@media(hover:hover)]:opacity-0">
          <CopyAction text={replyText} label="Copy the reply" />
          {actions}
        </MessageActions>
      )}
    </Message>
  )
}

/* ------------------------------------------------------------------
   The status line
------------------------------------------------------------------ */

type WorkHead =
  | { kind: "live"; ms: number; now: React.ReactNode }
  | { kind: "waits"; count: number }
  | { kind: "ended"; text: string }

const VERBS: Record<OutlineCall["kind"], string> = {
  run: "Running",
  read: "Reading",
  search: "Searching",
  list: "Listing",
  edit: "Editing",
  delete: "Deleting",
  task: "Updating",
  skill: "Using",
  other: "Calling",
}

/**
 * "Running `bun test`": what the run does now, for the status line. A call
 * shows there only while the work is closed.
 */
function nowText(
  live: LiveActivity | null,
  folder: string | null,
  open: boolean,
): React.ReactNode {
  if (live === null) return null
  if (live.kind === "thinking") return "Thinking"
  // The call has a line of its own under the work, so the status line does
  // not say it again while the work is open.
  if (open) return null
  const { call } = live
  const { step } = call
  const [path] = call.paths
  const what =
    call.kind === "other"
      ? step.toolName
      : path !== undefined
        ? shortPath(path, folder)
        : step.toolName === "Bash"
          ? commandLine(commandOf(step.input))
          : callArgument(step) || step.toolName
  return (
    <>
      {VERBS[call.kind]}{" "}
      <code className="font-mono text-ui text-foreground/85">{what}</code>
    </>
  )
}

/**
 * The line at the top of the work. Live: a spinner, "Working for 3s" and
 * what the run does now. Waiting: an amber mark and the count of the calls
 * that need an answer. Ended: "Worked 11s · 5 steps". It opens and
 * closes the work.
 */
function WorkHeader({
  head,
  opens,
}: {
  head: WorkHead
  /** The work has rows to show. With none, the line has no chevron. */
  opens: boolean
}) {
  return (
    <CollapsibleTrigger
      data-slot="chain-of-thought-header"
      data-state={head.kind}
      render={
        // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
        <button
          type="button"
          className={cn(
            "group/cot -mx-1.5 flex h-7 w-fit max-w-full items-center gap-2 rounded-md px-1.5 text-left text-sm text-muted-foreground transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            // A line with no work under it is disabled, and shows no hover.
            opens && "hover:text-foreground",
          )}
        />
      }
    >
      {head.kind === "live" && (
        <>
          <span
            aria-hidden
            className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-live-soft border-t-live motion-reduce:animate-none"
          />
          <span className="shrink-0 font-medium whitespace-nowrap text-foreground num">
            Working for {formatDuration(Math.floor(head.ms / 1000))}
          </span>
          {head.now !== null && (
            <>
              <span aria-hidden className="text-muted-foreground/50">
                ·
              </span>
              <span className="min-w-0 truncate">{head.now}</span>
            </>
          )}
        </>
      )}
      {head.kind === "waits" && (
        <>
          <span
            aria-hidden
            className="size-3.5 shrink-0 rounded-full bg-attn-dot ring-3 ring-attn-soft"
          />
          <span className="shrink-0 font-medium whitespace-nowrap text-foreground">
            Waiting for you
          </span>
          <span aria-hidden className="text-muted-foreground/50">
            ·
          </span>
          <span className="min-w-0 truncate num">
            {head.count === 1
              ? "1 call needs your answer"
              : `${head.count} calls need your answer`}
          </span>
        </>
      )}
      {head.kind === "ended" && (
        <span className="min-w-0 truncate num">{head.text}</span>
      )}
      {opens && (
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 opacity-70 transition-transform duration-200 group-data-[panel-open]/cot:rotate-90"
        />
      )}
    </CollapsibleTrigger>
  )
}

/* ------------------------------------------------------------------
   The rows of the work
------------------------------------------------------------------ */

/** One call of the work, on a line of its own or in a fold. */
type WorkRow = { key: string; call: OutlineCall; live: boolean }

/**
 * One part of a section, in the order of its steps: the line of the model,
 * a thought, the fold of the calls that ended between them, or a call on a
 * line of its own.
 */
type SectionPart =
  | { kind: "text"; key: string; step: StreamStep }
  | { kind: "thought"; key: string; step: StreamStep }
  | { kind: "fold"; key: string; rows: WorkRow[] }
  | { kind: "row"; key: string; row: WorkRow }

/**
 * A chapter head, or one line of the model and the work after it. The
 * section carries its turn and steps, so a jump or a test can find it.
 */
type WorkGroup =
  | { kind: "chapter"; key: string; chapter: OutlineChapter; number: number }
  | {
      kind: "section"
      key: string
      turn?: number
      firstStep?: number
      lastStep?: number
      parts: SectionPart[]
    }

/** The steps that a group shows: its text, thoughts, folds and own lines. */
function stepCount(group: WorkGroup): number {
  if (group.kind === "chapter") return 0
  return group.parts.reduce(
    (n, part) => n + (part.kind === "fold" ? part.rows.length : 1),
    0,
  )
}

function isFailed(call: OutlineCall, context: Context): boolean {
  return (
    context.failure !== null &&
    !call.recovered &&
    (call.step.isError || call.step.status === "error")
  )
}

/**
 * The call that holds the last line of the work: the newest call that
 * shows, running or ended. It keeps its line until the next call shows, so
 * the line never shows and then goes away by itself (owner decision
 * 2026-12-14). A thought after it does not end it either, so the last call
 * of a run stays through the thought that ends the run. A line of the model
 * does not end it: while the model writes, the line can still be the reply,
 * and it goes into the work only when the next call starts. A call that
 * runs and has not revealed yet does not take it.
 */
function tailCall(
  sections: readonly OutlineSection[],
  context: Context,
  live: LiveActivity | null,
): OutlineCall | null {
  for (const section of sections.toReversed()) {
    for (const entry of section.entries.toReversed()) {
      if (entry.kind === "thinking") continue
      const { call } = entry
      if (
        writesUnseen(call.step) ||
        context.cards.get(call.step.step) === "open"
      )
        continue
      // The call in the live slot shows too, so the call before it folds
      // the moment the new one reveals, and two call lines never stand
      // together.
      const now =
        live?.kind === "call" && live.call.step.step === call.step.step
      if (callPhase(call.step) === "finished" || now || context.shows(call))
        return call
    }
  }
  return null
}

/**
 * The calls that a line of the model or a thought with text follows: the
 * last call that shows before each of them, in any section. A call that
 * still writes unseen or has an open card does not count. The kept calls keep their lines for good (owner
 * decision 2026-12-15), so the line or the thought under a call never moves
 * up when the next call shows.
 */
function callsBeforeText(
  sections: readonly OutlineSection[],
  context: Context,
): Set<OutlineCall> {
  const kept = new Set<OutlineCall>()
  // The last call that shows so far with no text after it. A section starts
  // with its line, so the line follows the calls of the sections before.
  let before: OutlineCall | null = null
  for (const section of sections) {
    if (section.text !== null && section.text.step.text.trim() !== "") {
      if (before !== null) kept.add(before)
      before = null
    }
    for (const entry of section.entries) {
      if (entry.kind === "thinking") {
        if (entry.step.text.trim() === "") continue
        if (before !== null) kept.add(before)
        before = null
        continue
      }
      const { call } = entry
      if (
        writesUnseen(call.step) ||
        context.cards.get(call.step.step) === "open"
      )
        continue
      before = call
    }
  }
  return kept
}

/**
 * The work, in order, as T3 Code shows it: each line of the model and each
 * thought as text, and the calls between them folded into one line. A call
 * that runs shows on a line of its own once it revealed (spec 4.3), so a
 * fast call never draws a live line for a frame. The newest call of the run
 * keeps its line (`tailCall`), live and after the end, and so does a call
 * that a line of the model or a thought with text follows
 * (`callsBeforeText`). The call that failed
 * the run never folds.
 * A call that waits for the owner shows only as its card, under the work.
 */
function workGroups(
  outline: Outline,
  live: LiveActivity | null,
  context: Context,
): WorkGroup[] {
  const newest = slotSection(outline)
  const last = outline.sections.at(-1)
  // The tail stays after the end too, so the end moves nothing (spec 2.2)
  // and a reload shows what the owner watched.
  const tail =
    newest === undefined
      ? null
      : tailCall(
          outline.sections.slice(0, outline.sections.indexOf(newest) + 1),
          context,
          live,
        )
  const kept = callsBeforeText(outline.sections, context)
  const ofSection = (section: OutlineSection): WorkGroup[] => {
    // A line of the model with no text yet does not draw: it most often
    // turns into the reply.
    if (section !== newest && section === last) return []
    type Item =
      | { kind: "text"; step: StreamStep }
      | { kind: "thinking"; step: StreamStep }
      | { kind: "call"; step: StreamStep; call: OutlineCall }
    const items: Item[] = section.entries.map((entry) =>
      entry.kind === "thinking"
        ? { kind: "thinking", step: entry.step }
        : { kind: "call", step: entry.call.step, call: entry.call },
    )
    if (section.text !== null && section.text.step.text.trim() !== "") {
      items.push({ kind: "text", step: section.text.step })
    }
    // The thinking that leads a line of the model comes before it.
    items.sort((a, b) => a.step.step - b.step.step)
    const parts: SectionPart[] = []
    for (const item of items) {
      if (item.kind === "text") {
        parts.push({
          kind: "text",
          key: `text-${item.step.step}`,
          step: item.step,
        })
        continue
      }
      if (item.kind === "thinking") {
        // A thought with no text yet draws nothing: the status line says
        // that the model thinks.
        if (item.step.text.trim() !== "") {
          parts.push({
            kind: "thought",
            key: `thinking-${item.step.step}`,
            step: item.step,
          })
        }
        continue
      }
      const { call } = item
      if (writesUnseen(call.step)) continue
      const card = context.cards.get(call.step.step)
      // The card under the work holds a call that waits for the owner.
      if (card === "open") continue
      const finished = callPhase(call.step) === "finished"
      const now =
        live?.kind === "call" && live.call.step.step === call.step.step
      const row: WorkRow = {
        key: call.group.id,
        call,
        live: !finished && card === undefined,
      }
      const alone =
        (card !== undefined && !finished) ||
        now ||
        call === tail ||
        kept.has(call) ||
        context.shows(call) ||
        isFailed(call, context)
      if (alone) {
        parts.push({ kind: "row", key: row.key, row })
      } else if (finished) {
        const prev = parts.at(-1)
        if (prev?.kind === "fold") prev.rows.push(row)
        else
          parts.push({
            kind: "fold",
            key: `fold-${call.step.step}`,
            rows: [row],
          })
      }
    }
    if (parts.length === 0) return []
    const turns = [
      section.text?.turn,
      ...section.entries.map((e) => (e.kind === "call" ? e.call.turn : e.turn)),
    ].filter((turn) => turn !== undefined)
    const steps = parts
      .flatMap((part) =>
        part.kind === "fold"
          ? part.rows.map((row) => row.call.step.step)
          : part.kind === "row"
            ? [part.row.call.step.step]
            : [part.step.step],
      )
      .toSorted((a, b) => a - b)
    return [
      {
        kind: "section",
        key: section.id,
        turn: turns.at(-1)?.index,
        firstStep: steps[0],
        lastStep: steps.at(-1),
        parts,
      },
    ]
  }
  if (outline.chapters === null) return outline.sections.flatMap(ofSection)
  return outline.chapters.flatMap((chapter, index) => [
    {
      kind: "chapter" as const,
      key: chapter.id,
      chapter,
      number: index + 1,
    },
    ...chapter.sections.flatMap(ofSection),
  ])
}

/** One line of the model and the work after it. */
function SectionView({
  group,
  context,
}: {
  group: Extract<WorkGroup, { kind: "section" }>
  context: Context
}) {
  return (
    <div
      data-turn={group.turn}
      data-first-step={group.firstStep}
      data-last-step={group.lastStep}
      className="group/section flex flex-col"
    >
      {group.parts.map((part) => {
        switch (part.kind) {
          case "text":
            return <ModelText key={part.key} step={part.step} />
          case "thought":
            return <ThoughtLine key={part.key} step={part.step} />
          case "fold":
            return <Fold key={part.key} rows={part.rows} context={context} />
          case "row":
            return (
              <CallRow
                key={part.key}
                call={part.row.call}
                live={part.row.live}
                context={context}
                bare
              />
            )
        }
      })}
    </div>
  )
}

/**
 * A line of the model, as body text between the folds. A line that was the
 * reply keeps its place to the pixel when it goes into the work: its top gap
 * is the gap of the message (8px), and the first line of the work takes 4px,
 * as the top padding of the work (4px) gives the rest.
 */
function ModelText({ step }: { step: StreamStep }) {
  return (
    <MessageContent className="mt-2 mb-1.5 first:group-first/section:mt-1">
      <MessageResponse
        data-slot="turn-text"
        data-step={step.step}
        text={step.text}
        streaming={step.status === "running"}
      />
    </MessageContent>
  )
}

/** "+33 −21": the lines that the edits of a fold added and removed. */
function foldDiff(calls: readonly OutlineCall[]): {
  added: number
  removed: number
} {
  let added = 0
  let removed = 0
  for (const call of calls) {
    if (call.kind !== "edit") continue
    const view = callDiff(call.step)?.view
    added += view?.added ?? 0
    removed += view?.removed ?? 0
  }
  return { added, removed }
}

/**
 * The calls between two lines of the model, as one line that sums them up:
 * "Read 1 file, edited `chat.ts` 7 times", the lines changed and the time.
 * A click opens the rows of the calls under it. The rows stay in the page
 * while it is closed, so the find of the browser reaches them.
 */
function Fold({ rows, context }: { rows: WorkRow[]; context: Context }) {
  const [open, setOpen] = React.useState(false)
  const calls = rows.map((row) => row.call)
  const parts = foldLine(calls)
  const { added, removed } = foldDiff(calls)
  const ms = calls.reduce((sum, call) => sum + call.ms, 0)
  const first = calls[0]
  const at = first === undefined ? null : stepAt(first.step)
  return (
    <Collapsible data-slot="fold" open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger
        render={
          // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
          <button
            type="button"
            className={cn(
              STEP_ROW_GRID,
              "group/row -mx-3 w-[calc(100%+1.5rem)] rounded-md text-sm text-muted-foreground outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
            )}
          />
        }
      >
        <StepIcon>
          <ChevronRightIcon className="transition-transform duration-200 group-data-[panel-open]/row:rotate-90" />
        </StepIcon>
        <span className="min-w-0 truncate">
          {parts.map((part, index) => (
            <span
              key={part.lead}
              className={cn(part.quiet === true && "italic")}
            >
              {index > 0 && ", "}
              {part.lead}
              {part.names.map((name, nameIndex) => (
                <React.Fragment key={name}>
                  {nameIndex > 0 ? ", " : " "}
                  <code className="font-mono text-xs text-foreground/85">
                    {name}
                  </code>
                </React.Fragment>
              ))}
              {part.tail !== "" && ` ${part.tail}`}
            </span>
          ))}
        </span>
        {/* The same right edge as a call row, with its hover clock, so the
            times of folds and rows line up. */}
        <span className="flex h-5.5 items-center gap-2.5 text-xs whitespace-nowrap num">
          {(added > 0 || removed > 0) && (
            <span className="inline-flex gap-1 font-mono">
              {added > 0 && <span className="text-pass">+{added}</span>}
              {removed > 0 && (
                <span className="text-destructive">−{removed}</span>
              )}
            </span>
          )}
          {ms >= 1000 && <span>{formatStepDuration(ms)}</span>}
          <StepClock at={at === null ? null : at - context.offset} />
        </span>
      </CollapsibleTrigger>
      <ChainOfThoughtContent className="pt-1 pb-2 sm:pl-7">
        <div className="flex flex-col divide-y overflow-hidden rounded-lg border">
          {rows.map((row) => (
            <CallRow
              key={row.key}
              call={row.call}
              live={row.live}
              context={context}
              bare={false}
            />
          ))}
        </div>
      </ChainOfThoughtContent>
    </Collapsible>
  )
}

/** The head of a chapter of the work: its number, title and counts. */
function ChapterRow({
  chapter,
  number,
}: {
  chapter: OutlineChapter
  number: number
}) {
  const done = chapter.tasks.filter((t) => t.status === "completed").length
  return (
    <div
      data-slot="chapter"
      className={cn(STEP_ROW_GRID, "-mx-3 mt-2 w-auto rounded-md bg-muted/40")}
    >
      <StepIcon>
        <ListChecksIcon />
      </StepIcon>
      <span className="min-w-0 truncate font-medium text-foreground">
        <span className="mr-1.5 text-muted-foreground num">{number}</span>
        {chapter.title}
      </span>
      <span className="flex h-5.5 items-center gap-2.5 text-xs whitespace-nowrap text-muted-foreground num">
        {chapter.tasks.length > 0 && `${done}/${chapter.tasks.length} tasks`}
        <span>{count(chapter.calls, "call", "calls")}</span>
      </span>
    </div>
  )
}

/**
 * A thought of the model, as a quiet italic line between the folds (owner
 * decision 2026-12-14). It streams in place while the model thinks. A long
 * thought shows its first 2 lines, and opens to the rest.
 */
function ThoughtLine({ step }: { step: StreamStep }) {
  const [full, setFull] = React.useState(false)
  const [clamped, setClamped] = React.useState(false)
  const ref = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    const element = ref.current
    if (element === null) return
    // The button shows only when the clamp cuts the text.
    const measure = () => {
      setClamped(element.scrollHeight > element.clientHeight + 1)
    }
    measure()
    // The text inside grows as it streams, while the clamped box keeps its
    // height, and the text can swap its elements as it ends, so the text is
    // watched for each change. A resize watch on the first element missed
    // the swap: the button came late, or never in a replay.
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    const text = new MutationObserver(measure)
    text.observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
    })
    return () => {
      observer.disconnect()
      text.disconnect()
    }
  }, [])
  return (
    <div
      data-slot="thinking"
      data-step={step.step}
      className="my-1.5 flex flex-col items-start gap-0.5"
    >
      <div
        ref={ref}
        className={cn("min-w-0 self-stretch", !full && "line-clamp-2")}
      >
        <MessageResponse
          text={step.text}
          streaming={step.status === "running"}
          className="text-sm leading-6 wrap-break-word text-muted-foreground italic [&_p]:my-0"
        />
      </div>
      {(clamped || full) && (
        <button
          type="button"
          onClick={() => setFull((value) => !value)}
          className="rounded-sm text-xs leading-5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {full ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  )
}

const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit"])

/** "Edit chat.ts": a command that edited a file reads as an edit. */
function callLook(call: OutlineCall, folder: string | null) {
  const [path] = call.paths
  if (path === undefined) return {}
  // A file tool names the file from the folder of the work, not from /.
  if (call.via === null) {
    return FILE_TOOLS.has(call.step.toolName ?? "")
      ? { summary: shortPath(path, folder) }
      : {}
  }
  return {
    title: "Edit",
    summary: `${shortPath(path, folder)} · via ${call.via}`,
  }
}

/** One call of the work, as a row: its kind icon, name, argument and result. */
function CallRow({
  call,
  live,
  context,
  bare,
}: {
  call: OutlineCall
  live: boolean
  context: Context
  /** A line of its own, outside a fold. */
  bare: boolean
}) {
  const { step } = call
  const failed = isFailed(call, context)
  const waits = context.cards.get(step.step) === "open"
  const at = stepAt(step)
  return (
    <div>
      <StepRow
        group={call.group}
        icon={waits ? <ShieldQuestionIcon /> : kindIcon(call.kind, step)}
        tone={failed ? "failed" : waits ? "waits" : "plain"}
        failureMessage={
          failed ? (context.failure?.call(step).error ?? null) : null
        }
        inSheet={opensInSheet(call.group)}
        recovered={call.recovered}
        // From the step start, so a long input that the model wrote counts.
        durationMs={call.ms}
        live={live}
        clockAt={at === null ? null : at - context.offset}
        bare={bare}
        {...callLook(call, context.folder)}
      />
    </div>
  )
}

/* ------------------------------------------------------------------
   Cards under the work
------------------------------------------------------------------ */

/**
 * The approval cards of the calls that wait for the owner, outside the
 * work, so a closed work never hides them. Each turn is an item of the
 * scroller, so the pinned bar can jump to its cards.
 */
function Cards({
  calls,
  context,
}: {
  calls: readonly OutlineCall[]
  context: Context
}) {
  const byTurn = new Map<string, OutlineCall[]>()
  for (const call of calls) {
    byTurn.set(call.turn.id, [...(byTurn.get(call.turn.id) ?? []), call])
  }
  return [...byTurn.entries()].map(([turnId, list]) => (
    <MessageScrollerItem
      key={turnId}
      messageId={turnId}
      className="[content-visibility:visible]"
    >
      <div className="flex flex-col gap-3">
        {list.map((call) => (
          <CardOf key={call.group.id} call={call} context={context} />
        ))}
      </div>
    </MessageScrollerItem>
  ))
}

function CardOf({ call, context }: { call: OutlineCall; context: Context }) {
  const anchorRef = useAnchorRef(
    context.registerAnchor,
    `${call.turn.id}#${call.step.step}`,
  )
  const { step } = call
  return (
    <div data-slot="step-card" data-step={step.step}>
      <ApprovalCard step={step} anchorRef={anchorRef} />
      {step.approval != null && <AnswerError approvalId={step.approval.id} />}
    </div>
  )
}

/** What shows under the work of a failed run: the card of the host. */
function RetryPart({ call, context }: { call: OutlineCall; context: Context }) {
  const retryRef = useAnchorRef(context.registerAnchor, `${call.turn.id}#retry`)
  if (context.failure === null) return null
  return (
    <MessageScrollerItem
      messageId={call.turn.id}
      className="[content-visibility:visible]"
    >
      {context.failure.after(call.step, retryRef)}
    </MessageScrollerItem>
  )
}

/* ------------------------------------------------------------------
   The live slot
------------------------------------------------------------------ */

/**
 * What the run does now: the model thinks, or a call runs. `since` is when
 * the thinking started, on the runner clock.
 */
type LiveActivity =
  | { kind: "thinking"; since: number | null }
  | { kind: "call"; call: OutlineCall }

/**
 * What the status line names and which running calls show (spec 4.3), by
 * the rules of `pickSlot`. The states come from the times of the steps on
 * the runner clock, so a reload does not start them again. A run that is
 * not live skips them: it draws the final states at once.
 *
 * A running call in an older section shows once it revealed. A call with a
 * card is not live work: it waits for the owner.
 *
 * `between` is true while the model thinks between two steps. `since` is the
 * start of the thought of the run (`idleSince`). A thinking step keeps it,
 * so the count does not start again when the wait between steps turns into
 * a thinking step. `serviceNow` is the ticking clock of the outline.
 * `replying` is true while a line of the model is the reply of a live run:
 * the slot is empty then, and keeps its memory for when the line goes back
 * into the work.
 */
function useLiveRows({
  outline,
  cards,
  between,
  since,
  live,
  replying,
  serviceNow,
}: {
  outline: Outline
  cards: Context["cards"]
  between: boolean
  since: number | null
  live: boolean
  replying: boolean
  serviceNow: number
}): { live: LiveActivity | null; shows: (call: OutlineCall) => boolean } {
  // A timer draws the page at the next edge of a state, so each state shows
  // when it starts.
  const { now: drawn, setClock } = useEdgeClock()
  const [prev, setPrev] = React.useState<SlotState>(emptySlot)
  const now = Math.max(drawn, serviceNow)
  const newest = slotSection(outline)
  // A Bash call whose command has no text yet is not live work: the model
  // still thinks, so the call neither takes the slot nor shows.
  const calls = (newest?.entries ?? []).flatMap((e) =>
    e.kind === "call" &&
    !cards.has(e.call.step.step) &&
    !writesUnseen(e.call.step)
      ? [e.call]
      : [],
  )
  const thought = (newest?.entries ?? []).findLast(
    (e) => e.kind === "thinking" && e.step.status === "running",
  )
  // Such a call counts as thinking here too, so the slot does not depend on
  // the caller to say so in `between`.
  const writing = (newest?.entries ?? []).some(
    (e) => e.kind === "call" && writesUnseen(e.call.step),
  )
  const thinking =
    thought?.kind === "thinking"
      ? { since: since ?? thought.step.openedAt }
      : between || writing
        ? { since }
        : null
  // The calls of the older sections show in their places: a running one
  // once it reveals, and one that showed keeps its final state there.
  const others = outline.sections.flatMap((s) =>
    s === newest
      ? []
      : s.entries.flatMap((e) =>
          e.kind === "call" && !writesUnseen(e.call.step) ? [e.call] : [],
        ),
  )
  const slot = live ? pickSlot({ calls, others, thinking, prev, now }) : null
  const state = slot?.state ?? (replying ? replySlot(prev, now) : emptySlot)
  if (!sameState(state, prev)) setPrev(state)
  const { pick } = state
  useWakeAt(slot?.wakeAt ?? null, setClock)
  const call =
    pick?.kind === "call"
      ? calls.find((c) => c.step.step === pick.step)
      : undefined
  return {
    live:
      pick?.kind === "thinking"
        ? { kind: "thinking", since: pick.since }
        : call === undefined
          ? null
          : { kind: "call", call },
    shows: (c) =>
      slot === null
        ? callPhase(c.step) !== "finished"
        : slot.pinned.has(c.step.step),
  }
}

/**
 * The section that holds the live slot: the newest one, unless it is only a
 * line of the model with no text yet. Such a line comes one event before
 * its text, and the reply then takes it out of the work. The slot does not
 * leave its row for that one event.
 */
function slotSection(outline: Outline): OutlineSection | undefined {
  const newest = outline.sections.at(-1)
  const empty =
    newest !== undefined &&
    newest.entries.length === 0 &&
    newest.text?.step.text === ""
  return empty ? (outline.sections.at(-2) ?? newest) : newest
}
