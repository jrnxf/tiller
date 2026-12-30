// One turn of a protocol thread, as round 12 draws it (thread screens spec
// 5.3): the message of the owner, the fold of the steps or the live step,
// the answer, and the system lines. The child steps (tools for threads
// spec 5.6 and 5.8) add the child cards, the wait line, the notice row of a
// message that an agent or the watch sent, and the row of a linked pull
// request. The view model (`threadTurns` of
// `chat/client`) gives the data. This file only draws it.
import {
  deviceOf,
  fromLine,
  formatDuration,
  formatLiveDuration,
  formatStepDuration,
  isFileId,
  shortAge,
  splitAnswer,
  type ChildChats,
  type ChildStep,
  type LiveRow,
  type ThreadEntry,
  type ThreadLine,
  type ThreadRow,
  type ThreadStep,
  type ThreadTurn,
} from "@jrnxf/tiller/chat/client"
import { cutsOf } from "@jrnxf/tiller/chat/protocol"
import {
  BanIcon,
  BrainIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleSlashIcon,
  CircleStopIcon,
  CircleHelpIcon,
  ClockIcon,
  FilePenIcon,
  FileTextIcon,
  FolderIcon,
  GaugeIcon,
  GitForkIcon,
  HourglassIcon,
  ListChecksIcon,
  MessageSquareTextIcon,
  RefreshCwIcon,
  SearchIcon,
  SparklesIcon,
  TerminalIcon,
  Trash2Icon,
  WrenchIcon,
  XCircleIcon,
  type LucideIcon,
} from "lucide-react"
import * as React from "react"

import { ChildChatCard } from "./child-chat"
import { ChildMark } from "./child-mark"
import { holdLive, type LiveHold } from "./live-hold"
import {
  drawnRow,
  liveDraw,
  liveWant,
  sameWords,
  type LiveDraw,
} from "./live-want"
import { NoticeRow, useSummaries } from "./notice-row"
import { PullRequestRow } from "./pull-request-row"
import { AnsweredQuestionCard } from "./question-card"
import { ReminderRow } from "./reminder-row"
import { ChildCard } from "./thread-cards"
import { ThreadFiles } from "./thread-files"
import { CutTurnLine, FailedTurnLine } from "./thread-lines"
import { ThreadMessage } from "./thread-reference"
import { ThreadCallDetail, useWholeText } from "./whole-text"
import { MarkdownText } from "@/components/ai/markdown"
import { Shimmer } from "@/components/ai/shimmer"
import { Receipts } from "@/components/automations/receipt-card"
import { Leaf } from "@/components/brand"
import { CodeSpans } from "@/components/chat/code-spans"
import { NoteTarget } from "@/components/notes/add-note-button"
import { NoteList } from "@/components/notes/note-list"
import { StepDiff } from "@/components/notes/step-diff"
import { stepDiff } from "@/components/notes/step-file"
import {
  shownPieces,
  useSourceMap,
  type ShownPiece,
} from "@/components/notes/text-anchor"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { reducedMotion } from "@/hooks/use-media-query"
import { useClockValue } from "@/lib/clock"
import { cn } from "@/lib/utils"

import type { StepToggle } from "@/components/notes/step-diff"

const verbIcons: Record<string, LucideIcon> = {
  Thought: BrainIcon,
  Said: MessageSquareTextIcon,
  Read: FileTextIcon,
  Search: SearchIcon,
  List: FolderIcon,
  Edit: FilePenIcon,
  Delete: Trash2Icon,
  Run: TerminalIcon,
  Plan: ListChecksIcon,
  Skill: SparklesIcon,
  Start: GitForkIcon,
  Wait: HourglassIcon,
}

/** The steps whose argument is prose, not a path or a command. */
const prose = new Set(["Thought", "Said", "Working", "Thinking", "Writing"])

const lineIcons: Record<ThreadLine["kind"], LucideIcon> = {
  stopped: CircleStopIcon,
  limit: GaugeIcon,
  refusal: BanIcon,
  approved: CheckIcon,
  denied: XCircleIcon,
  unanswered: CircleSlashIcon,
  skipped: CircleHelpIcon,
  taskStop: CircleStopIcon,
  taskEnd: RefreshCwIcon,
}

/**
 * A row of a step: its icon, the verb, the argument and the time. The live
 * row has no icon: its verb shimmers, as the Thinking label of the run page.
 * It has the height of a line of text, so the first line of a reply takes
 * its place and nothing under it moves.
 */
function StepRow({
  verb,
  argument,
  ms,
  live = false,
  quiet = false,
  source,
  toggle,
}: {
  verb: string
  argument: string
  ms: number
  live?: boolean
  /** A live row whose step ended: no shimmer and no clock. */
  quiet?: boolean
  /**
   * The parts of the argument with their places in the stored text of its
   * step, for a text note on a thought. Unset when they have no place.
   */
  source?: ShownPiece[]
  /** A step that wrote a file: the row opens its diff (notes issue 05). */
  toggle?: StepToggle
}) {
  const Icon = verbIcons[verb] ?? WrenchIcon
  const Row = toggle === undefined ? "div" : "button"
  return (
    <Row
      data-slot="thread-step"
      data-live={live || undefined}
      {...(toggle !== undefined && {
        type: "button",
        "aria-expanded": toggle.open,
        // The region of the diff exists only while it is open.
        "aria-controls": toggle.open ? toggle.controls : undefined,
        onClick: toggle.onToggle,
      })}
      className={cn(
        "grid items-center gap-2 rounded-lg px-2 text-ui",
        live
          ? // The line height of the reply, so the row and its first line swap in place.
            "h-[22px] grid-cols-[minmax(0,1fr)_auto]"
          : "h-[30px] grid-cols-[20px_minmax(0,1fr)_auto]",
        toggle !== undefined &&
          "group/step w-full cursor-pointer outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:bg-muted",
      )}
    >
      {!live &&
        (toggle === undefined ? (
          <Icon
            aria-hidden
            className="size-3.5 justify-self-center text-muted-foreground"
          />
        ) : (
          // The icon gives way to a chevron on hover and while the diff is open.
          <span className="relative flex size-3.5 justify-self-center">
            <Icon
              aria-hidden
              className="size-3.5 text-muted-foreground transition-opacity group-hover/step:opacity-0 group-aria-expanded/step:opacity-0"
            />
            <ChevronRightIcon
              aria-hidden
              className="absolute inset-0 size-3.5 text-muted-foreground opacity-0 transition group-hover/step:opacity-100 group-aria-expanded/step:rotate-90 group-aria-expanded/step:opacity-100 motion-reduce:transition-none"
            />
          </span>
        ))}
      <span className="min-w-0 truncate text-left text-muted-foreground">
        {live && quiet ? (
          <b className="mr-1 font-medium text-muted-foreground">{verb}</b>
        ) : live ? (
          <Shimmer
            as="b"
            duration={1.5}
            strong
            className="mr-1 font-medium text-muted-foreground"
          >
            {verb}
          </Shimmer>
        ) : (
          <b className="mr-1 font-medium text-foreground">{verb}</b>
        )}
        {/* A space, so the name of the row reads "Edit sort.ts". */}
        {argument !== "" && " "}
        {argument !== "" && (
          <span
            className={cn(
              quiet ? "text-muted-foreground" : "text-foreground/80",
              prose.has(verb) ? "text-ui" : "font-mono meta-size",
            )}
          >
            {source === undefined
              ? argument
              : source.map((piece, index) =>
                  piece.start === null ? (
                    <React.Fragment key={index}>{piece.text}</React.Fragment>
                  ) : (
                    <span
                      key={index}
                      data-src-start={piece.start}
                      data-src-end={piece.start + piece.text.length}
                    >
                      {piece.text}
                    </span>
                  ),
                )}
          </span>
        )}
      </span>
      <span className="flex items-center gap-2.5 meta-size whitespace-nowrap text-muted-foreground num">
        {toggle?.counts}
        {live && quiet
          ? null
          : live
            ? formatLiveDuration(ms)
            : // Tenths under 1s, as round 12 ("0.1s"). Whole seconds from 1s.
              ms < 950
              ? formatStepDuration(ms)
              : formatDuration(ms / 1000)}
      </span>
    </Row>
  )
}

/**
 * The steps of a turn, folded into one line that opens them. While the turn
 * runs the line says "Working 12s" and shimmers. When it ends the same line
 * says "Worked for 13s", so nothing moves (the T3 Code model). Under a child
 * chat the line also holds the turns before this one: "2 earlier notes".
 */
function Fold({
  turn,
  fold,
  earlier,
  steps,
  holding,
}: {
  turn: ThreadTurn
  /** Null for a turn of text alone, whose line only opens `earlier`. */
  fold: ThreadTurn["fold"]
  /** The turns of the child chat before this one. */
  earlier: readonly ThreadTurn[]
  steps: readonly ThreadStep[]
  /** The live row holds its label: the line says "Working" until it goes. */
  holding: boolean
}) {
  const live = fold?.live ?? false
  const before = earlierWords(earlier)
  const empty = steps.length === 0 && before === null
  // While a label holds (up to 600ms after a card shows), the live row
  // still shimmers under the line, so the line shimmers too.
  const waiting = live && turn.waiting && !holding
  // Screen readers hear the change of the line once: the text of a button
  // that changes is not read out. Nothing is said before a first wait.
  const [waited, setWaited] = React.useState(waiting)
  if (waiting && !waited) setWaited(true)
  const said = waiting ? "Waiting for you" : waited && live ? "Working" : ""
  return (
    <Collapsible className="flex flex-col" disabled={empty}>
      <CollapsibleTrigger
        data-slot="thread-fold"
        render={
          // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
          <button
            type="button"
            // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
            className="group/fold -mx-2.5 flex h-[30px] items-center gap-2 rounded-lg px-2.5 text-left text-[12.5px] text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-disabled:hover:bg-transparent data-disabled:hover:text-muted-foreground"
          />
        }
      >
        {live ? (
          // While the turn runs, the tiller leaf takes the place of the
          // chevron: it pulses while the agent works and holds still while
          // the turn waits for the owner. The chevron comes back on hover,
          // on focus and while the steps are open, as a step row swaps its
          // icon for a chevron, unless nothing opens. Under reduced motion
          // the leaf holds still.
          <span className="relative flex size-3.5">
            {/* The pulse sets the opacity of the leaf, so the hover fade sits on its own box. */}
            <span
              className={cn(
                "flex size-3.5",
                !empty &&
                  "transition-opacity duration-120 group-hover/fold:opacity-0 group-focus-visible/fold:opacity-0 group-data-[panel-open]/fold:opacity-0 motion-reduce:transition-none",
              )}
            >
              <Leaf
                className={cn(
                  "size-3.5",
                  !waiting && "animate-leaf-pulse motion-reduce:animate-none",
                )}
              />
            </span>
            {!empty && (
              <ChevronRightIcon
                aria-hidden
                className="absolute inset-0 size-3.5 opacity-0 transition duration-120 ease-out group-hover/fold:opacity-100 group-focus-visible/fold:opacity-100 group-data-[panel-open]/fold:rotate-90 group-data-[panel-open]/fold:opacity-100 motion-reduce:transition-none"
              />
            )}
          </span>
        ) : empty ? (
          // A receipt took the place of the only step, so nothing opens.
          <ClockIcon aria-hidden className="size-3.5" />
        ) : (
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 transition-transform duration-120 ease-out group-data-[panel-open]/fold:rotate-90 motion-reduce:transition-none"
          />
        )}
        {fold === null ? null : waiting ? (
          // A card waits for the owner: the turn is stopped, so the line is
          // still, and its time holds (the model leaves the wait out of
          // `workMs`). Codex CLI pauses its timer, Gemini CLI holds a still
          // glyph and the time, Claude Code and Cursor change the words.
          <span>
            Waiting for you
            <span className="ml-1.5 meta-size num">
              {formatLiveDuration(fold.workMs)}
            </span>
          </span>
        ) : fold.live ? (
          <span>
            <Shimmer duration={1.5} strong className="text-muted-foreground">
              Working
            </Shimmer>
            <span className="ml-1.5 meta-size num">
              {formatLiveDuration(fold.workMs)}
            </span>
          </span>
        ) : (
          // "Worked for 13s", as Codex, T3 Code and Claude Code write it.
          <span>
            Worked
            {/* Whole seconds, as the home list and the panel: no "Worked for 0s". */}
            {fold.workMs >= 500 && (
              <>
                {" for "}
                <span className="meta-size num">
                  {formatDuration(fold.workMs / 1000)}
                </span>
              </>
            )}
          </span>
        )}
        {fold !== null && fold.children > 0 && (
          <>
            <FoldDot />
            <span>
              {fold.children}{" "}
              {fold.children === 1 ? "child thread" : "child threads"}
            </span>
          </>
        )}
        {before !== null && (
          <>
            {fold !== null && <FoldDot />}
            <span>{before}</span>
          </>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent className="-mx-2">
        {earlier.map((each) => (
          <EarlierTurn key={each.id} turn={each} />
        ))}
        {steps.length > 0 && <FoldSteps turn={turn} steps={steps} />}
      </CollapsibleContent>
      <span role="status" className="sr-only">
        {said}
      </span>
    </Collapsible>
  )
}

function FoldDot() {
  return <span aria-hidden className="size-[3px] rounded-full bg-current/50" />
}

/** The texts of a turn, in order: the notes, then the answer. */
function textsOf(
  turn: ThreadTurn,
): { step: number; text: string; answer: boolean }[] {
  return [
    ...turn.notes.map((note) => ({ ...note, answer: false })),
    ...(turn.answer === null || turn.answerStep === null
      ? []
      : [
          {
            step: turn.answerStep,
            text: answerText(turn.answer),
            answer: true,
          },
        ]),
  ]
}

/** "2 earlier notes", or null when the earlier turns left nothing to open. */
function earlierWords(earlier: readonly ThreadTurn[]): string | null {
  const notes = earlier.flatMap(textsOf).length
  if (notes > 0) return `${notes} earlier ${notes === 1 ? "note" : "notes"}`
  const steps = earlier.flatMap((turn) => turn.steps).length
  if (steps > 0) return `${steps} earlier ${steps === 1 ? "step" : "steps"}`
  return null
}

/** A turn before the last one of a child chat: its steps and its texts. */
function EarlierTurn({ turn }: { turn: ThreadTurn }) {
  return (
    <>
      {turn.steps.length > 0 && <FoldSteps turn={turn} steps={turn.steps} />}
      {textsOf(turn).map(({ step, text, answer }) => (
        <div key={step} className="flex gap-3 pt-0.75 pr-2 pb-1.25 pl-7.5">
          <div className="min-w-0 flex-1">
            <ReplyText
              entry={turn.stepEnds.get(step)}
              answer={answer}
              text={text}
              streaming={false}
              small
            />
          </div>
          <NoteAge at={turn.stepEnds.get(step)?.at ?? null} />
        </div>
      ))}
    </>
  )
}

/** How long ago the parent wrote an earlier note. */
function NoteAge({ at }: { at: number | null }) {
  const age = useClockValue((now) => (at === null ? null : shortAge(now - at)))
  return age === null ? null : (
    <time className="meta-size text-muted-foreground num">{age}</time>
  )
}

/**
 * The rows of an open fold. The panel of a closed fold draws no children,
 * so a closed fold reads no diff.
 */
function FoldSteps({
  turn,
  steps,
}: {
  turn: ThreadTurn
  steps: readonly ThreadStep[]
}) {
  return (
    <div className="flex flex-col gap-px pt-1.5">
      {steps.map((step) => {
        const row = (
          <StepRow verb={step.verb} argument={step.argument} ms={step.ms} />
        )
        // The diff first, since the call detail also matches an Edit or a Write.
        const diff = stepDiff(step.step)
        if (diff !== null) {
          return (
            <StepDiff
              key={step.step.step}
              step={step.step}
              diff={diff}
              row={(toggle) => React.cloneElement(row, { toggle })}
            />
          )
        }
        if (opensDetail(step)) {
          return <CallStep key={step.step.step} step={step} row={row} />
        }
        const thought =
          step.step.kind === "thinking"
            ? thoughtSource(turn.stepEnds.get(step.step.step), step.argument)
            : null
        return thought === null ? (
          <React.Fragment key={step.step.step}>{row}</React.Fragment>
        ) : (
          <NoteTarget
            key={step.step.step}
            seq={thought.seq}
            source={thought.text}
          >
            {React.cloneElement(row, { source: thought.pieces })}
          </NoteTarget>
        )
      })}
    </div>
  )
}

/** Whether a step of the fold opens what its call sent and got. */
function opensDetail(step: ThreadStep): boolean {
  const call = step.step
  return (
    call.kind === "tool" &&
    step.child === null &&
    (call.input !== null || call.output !== null)
  )
}

/**
 * A call in the fold. A click opens what it sent and got under its row, as
 * Codex and Claude Code open a tool call: the whole output of a cut shows
 * there (protocol issue 15).
 */
function CallStep({
  step,
  row,
}: {
  step: ThreadStep
  row: React.ReactElement
}) {
  return (
    <Collapsible>
      <CollapsibleTrigger
        data-slot="thread-call"
        nativeButton={false}
        render={
          <div className="rounded-lg outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 data-[panel-open]:bg-muted" />
        }
      >
        {row}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="pt-1 pr-2 pb-2 pl-9">
          <ThreadCallDetail step={step.step} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** A line of the conversation that is not a message. */
function SystemLine({ line }: { line: ThreadLine }) {
  const Icon = lineIcons[line.kind]
  return (
    <p
      data-slot="thread-line"
      data-kind={line.kind}
      className="flex items-start gap-1.5 text-xs text-muted-foreground"
    >
      {/* At the top, so a line that wraps keeps its icon on the first line. */}
      <Icon aria-hidden className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 wrap-break-word">
        <CodeSpans text={line.text} />
      </span>
    </p>
  )
}

/**
 * The marker of a turn that the agent started at the end of a task in the
 * background (thread screens issue 13): one quiet line in place of the
 * bubble, as the turn has no message of the owner.
 */
function TaskTurnMarker() {
  return (
    <p
      data-slot="thread-task-marker"
      className="flex items-start gap-1.5 text-xs text-muted-foreground"
    >
      <TerminalIcon aria-hidden className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0">A background task ended.</span>
    </p>
  )
}

/**
 * The live row by the hold rule of `holdLive`. A timer draws the row again
 * when the state that waits can show. The state changes only when the row
 * changes or a new state waits, so a tick of the clock of the turn draws
 * once.
 */
function useLiveRow(turn: ThreadTurn): LiveDraw {
  // The browser clock of the edge that the last timer woke for, so a timer
  // that fires early still draws past its edge.
  const [clock, setClock] = React.useState(0)
  const [prev, setPrev] = React.useState<LiveHold<LiveRow | null> | null>(null)
  // oxlint-disable-next-line react/purity -- a label stamps the time it first draws, and its hold counts from it
  const now = Math.max(clock, Date.now())
  const want = liveWant(turn)
  const { state, wakeAt } = holdLive(prev, want, now, sameWords)
  if (state !== prev) setPrev(state)
  React.useEffect(() => {
    if (wakeAt === null) return
    // One millisecond late, so the clock is past the edge when it draws.
    const timer = setTimeout(
      () => setClock(Math.max(Date.now(), wakeAt + 1)),
      Math.max(0, wakeAt - Date.now() + 1),
    )
    return () => clearTimeout(timer)
  }, [wakeAt])
  // A label stamps its time at render, and paints a frame or more later, so
  // its hold counted short: 541-552ms on a busy host. The frame that paints
  // it stamps it again, so the hold counts from the paint.
  const { key: shownKey, kind: shownKind } = state.shown
  React.useLayoutEffect(() => {
    if (shownKind !== "label") return
    const frame = requestAnimationFrame(() => {
      const at = Date.now()
      setPrev((p) =>
        p === null || p.shown.key !== shownKey || at <= p.shown.since
          ? p
          : { ...p, shown: { ...p.shown, since: at } },
      )
    })
    return () => cancelAnimationFrame(frame)
  }, [shownKey, shownKind])
  return liveDraw(state, want, turn.workMs)
}

/** How long the live row takes to open or close: its height, gap and fade. */
const LIVE_MOVE_MS = 220

/**
 * The step that runs now, under the text, where new text comes. A text
 * takes its place in one frame. In a quiet gap after a label the row fades
 * out in 180ms and keeps its slot, so the next label takes the slot with no
 * move. The row opens in 220ms at its first label, after a text and after a
 * card, but at once in a thread that opens with a label up (`still`). It
 * closes in 220ms (its height, the 8px gap and a fade) when the turn ends or a
 * card shows with the row up (`close`). Under reduced motion it opens and
 * closes at once. A turn that ends with an end line has `close` unset: the
 * line takes the place of the row in one frame.
 */
function LiveStep({ draw, close }: { draw: LiveDraw; close: boolean }) {
  const { mode, row } = draw
  // The last label, drawn faded in the slot and while the row closes.
  const [last, setLast] = React.useState(row)
  const drawn = drawnRow(last, row)
  if (drawn !== last) setLast(drawn)
  const up = mode === "live" || mode === "slot"
  const [was, setWas] = React.useState(mode)
  // The mode the row closes from. A close from the faded slot keeps its
  // label hidden, so only the empty slot closes.
  const [closing, setClosing] = React.useState<"live" | "slot" | null>(null)
  if (mode !== was) {
    setWas(mode)
    setClosing(
      !up && mode === "end" && close && (was === "live" || was === "slot")
        ? was
        : null,
    )
  }
  // A row in the first draw of the turn, as a thread opens, shows at once.
  const [still, setStill] = React.useState(up)
  if (still && !up) setStill(false)
  // The row goes when its height has closed (`onTransitionEnd`). The timer
  // is the fallback: at once under reduced motion, as no transition runs,
  // and after the close when no end event comes (a hidden tab). A timer of
  // 220ms alone cut the row 152ms after its first closing frame, at 0.28px.
  React.useEffect(() => {
    if (!closing) return
    const timer = setTimeout(
      () => setClosing(null),
      reducedMotion() ? 0 : LIVE_MOVE_MS + 100,
    )
    return () => clearTimeout(timer)
  }, [closing])
  const shown = drawn
  if ((!up && !closing) || shown === null) return null
  return (
    <div
      data-slot="thread-live-step"
      data-mode={closing ? "closing" : mode}
      aria-hidden={mode === "live" ? undefined : true}
      onTransitionEnd={(event) => {
        if (
          closing &&
          event.target === event.currentTarget &&
          event.propertyName === "grid-template-rows"
        ) {
          setClosing(null)
        }
      }}
      className={cn(
        "-mx-2 grid duration-220 ease-out-strong motion-reduce:transition-none",
        // oxlint-disable-next-line shadcn/no-arbitrary-values -- only the height, the gap and the fade of the row move; transition-all also moved its colors on a theme switch
        "transition-[grid-template-rows,margin-top,opacity]",
        !still && "starting:-mt-2 starting:grid-rows-[0fr] starting:opacity-0",
        closing ? "-mt-2 grid-rows-[0fr] opacity-0" : "grid-rows-[1fr]",
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <StepRow
          verb={shown.verb}
          argument={shown.argument}
          ms={shown.ms}
          live
          // In a gap the call that ended stays in its slot, still and with
          // no clock, as Codex keeps a call that ran. The "Working" line
          // above it keeps the shimmer and the clock of the turn.
          quiet={mode === "slot" || closing === "slot"}
        />
      </div>
    </div>
  )
}

/**
 * "From your phone" over a message of another device of the owner. Each
 * device shows it, the Mac too. A message of the Mac has no `from`, so it
 * shows none.
 */
function DeviceLine({ message }: { message: { from?: unknown } }) {
  const device = deviceOf(message)
  if (device === null) return null
  return (
    <span
      data-slot="thread-message-from"
      className="-mb-1 self-end meta-size text-muted-foreground"
    >
      {fromLine(device)}
    </span>
  )
}

/**
 * The wait line of a `thread.wait` step (spec 5.6): one row with a live
 * mark for each child, in the rhythm of a step row.
 */
function WaitLine({
  step,
  wait,
  summaries,
}: {
  step: ThreadStep
  wait: Extract<ChildStep, { kind: "wait" }>
  summaries: ReadonlyMap<string, ThreadRow>
}) {
  const live = step.step.status === "running"
  return (
    <div
      data-slot="thread-wait"
      data-live={live || undefined}
      className="-mx-2 grid h-[30px] grid-cols-[20px_minmax(0,1fr)] items-center gap-2 rounded-lg px-2 text-ui"
    >
      <HourglassIcon
        aria-hidden
        className="size-3.5 justify-self-center text-muted-foreground"
      />
      <span className="flex min-w-0 items-center gap-2.5 text-muted-foreground">
        <b className="shrink-0 font-medium text-foreground">
          {live ? "Waits for" : "Waited for"}
        </b>
        {wait.threads.map((id) => {
          const child = summaries.get(id) ?? null
          return (
            <span
              key={id}
              data-slot="thread-wait-child"
              className="inline-flex min-w-0 items-center gap-1.5"
            >
              <ChildMark state={child?.state ?? null} />
              <span className="truncate text-foreground/80">
                {child?.title ?? "A child thread"}
              </span>
            </span>
          )
        })}
      </span>
    </div>
  )
}

/** The child cards and the wait lines of a turn, in step order. */
function ChildSteps({
  steps,
  summaries,
}: {
  steps: readonly ThreadStep[]
  summaries: ReadonlyMap<string, ThreadRow>
}) {
  const own = steps.filter((step) => step.child !== null)
  if (own.length === 0) return null
  return (
    <div data-slot="thread-children" className="flex flex-col gap-1.5">
      {own.map((step) => {
        const child = step.child
        if (child === null) return null
        return child.kind === "start" ? (
          <ChildCard
            key={step.step.step}
            title={child.title}
            thread={child.thread}
            failed={child.failed}
            summary={
              child.thread === null
                ? null
                : (summaries.get(child.thread) ?? null)
            }
          />
        ) : (
          <WaitLine
            key={step.step.step}
            step={step}
            wait={child}
            summaries={summaries}
          />
        )
      })}
    </div>
  )
}

// The fields of a `step.end` that a text note reads. The log types a
// stored event of a newer runner as `{ type: string }` too, so they are
// read with a check.
type StoredStep = {
  type: string
  step?: unknown
  kind?: unknown
  text?: unknown
}

/**
 * A stored text that a row shows: the entry, its text, and the place of the
 * shown part in it. Text notes count their offsets in this text.
 */
type TextSource = { seq: number; text: string; start: number; shown: string }

/** The stored text of a `step.end` entry of `kind`, or null. */
function storedText(
  entry: ThreadEntry,
  kind: "text" | "thinking",
): string | null {
  const event: StoredStep = entry.event
  if (event.type !== "step.end" || typeof event.text !== "string") return null
  return event.kind === kind ? event.text : null
}

/**
 * The stored text of a step, from its `step.end` entry, with the place of
 * `shown` in it. Null when `shown` is no slice of the text, so a note
 * cannot point at it.
 */
function stepSource(
  entry: ThreadEntry | undefined,
  shown: string,
): TextSource | null {
  const text = entry === undefined ? null : storedText(entry, "text")
  if (entry === undefined || text === null || shown === "") return null
  const start = text.indexOf(shown)
  return start === -1 ? null : { seq: entry.seq, text, start, shown }
}

/**
 * The stored text of a thought, from its `step.end` entry, with the parts
 * of `shown`, its first line with the Markdown marks dropped, mapped to it.
 * Null when the line has words the text does not have (a thread reference).
 */
function thoughtSource(
  entry: ThreadEntry | undefined,
  shown: string,
): { seq: number; text: string; pieces: ShownPiece[] } | null {
  const text = entry === undefined ? null : storedText(entry, "thinking")
  if (entry === undefined || text === null || shown === "") return null
  const pieces = shownPieces(text, shown)
  return pieces === null ? null : { seq: entry.seq, text, pieces }
}

/** The answer as the turn shows it: its lead and its body. */
function answerText(answer: { lead: string; body: string }): string {
  return [answer.lead, answer.body].filter((part) => part !== "").join("\n\n")
}

/**
 * The stored text of the answer, from the `step.end` entry of its step,
 * when its split is the answer. It shows the stored text, trimmed, which
 * draws as the joined answer does.
 */
function answerSource(
  entry: ThreadEntry | undefined,
  shown: string,
): TextSource | null {
  const text = entry === undefined ? null : storedText(entry, "text")
  if (entry === undefined || text === null) return null
  if (answerText(splitAnswer(text)) !== shown) return null
  const trimmed = text.trim()
  return {
    seq: entry.seq,
    text,
    start: text.indexOf(trimmed),
    shown: trimmed,
  }
}

/**
 * The longest whole text, in UTF-8 bytes, that shows as Markdown. Streamdown
 * keeps Markdown for a long message: it parses the text into blocks and
 * renders each block on its own (streamdown.ai/docs/memoization). So this
 * view keeps it too, up to a size where the Markdown blocks the page. Above
 * it, the text shows as plain text in the style of an answer. (Codex goes
 * further for a long tool output: it shows the first lines and a count of
 * the lines it leaves out.) In a production build, the longest task after
 * the click was about 75ms for 90 KiB of Markdown and about 100ms for
 * 128 KiB. As plain text, 129 KiB made no long task and 300 KiB about 210ms,
 * which is the layout of the text alone.
 */
const WHOLE_MARKDOWN_MAX = 128 * 1024

/**
 * A text of the agent in the turn. While it streams, its new words fade in
 * and no caret shows, as in Gemini and T3 Code. Once it ends, its stored
 * text takes text notes.
 */
const ReplyText = React.memo(function ReplyText({
  entry,
  answer,
  text,
  streaming,
  slot = "thread-note",
  small = false,
}: {
  /** The `step.end` entry of the step of the text, with its stored text. */
  entry: ThreadEntry | undefined
  /** The text is the answer of the turn. */
  answer: boolean
  text: string
  streaming: boolean
  slot?: string
  /** A step smaller and softer, for an earlier note in the fold. */
  small?: boolean
}) {
  // A streaming text has no stored text yet.
  const source = React.useMemo(() => {
    if (streaming) return null
    return answer ? answerSource(entry, text) : stepSource(entry, text)
  }, [entry, answer, text, streaming])
  // A stored text over the entry limit is cut, and its file holds the whole
  // text (protocol issue 15).
  const files = React.useMemo(
    () => (source === null || entry === undefined ? null : textFiles(entry)),
    [entry, source],
  )
  const whole = useWholeText(files, "text")
  const wholeText =
    files === null || whole.texts === null
      ? undefined
      : whole.texts.get(files[0] ?? "")
  // The places of the notes are in the stored text, so the whole text takes
  // no text note.
  const noted = wholeText === undefined ? source : null
  const map = useSourceMap(noted?.shown ?? text, noted?.start)
  const className = cn(
    // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
    "flex flex-col gap-2 text-[13.5px]/[22px] text-foreground [&_p]:my-0",
    small && "text-ui leading-5 text-soft-foreground",
  )
  const markdown = (
    <MarkdownText
      text={wholeText?.trim() ?? source?.shown ?? text}
      streaming={streaming}
      caret={false}
      fadeIn
      static={map !== undefined}
      rehypePlugins={map}
    />
  )
  const body =
    wholeText !== undefined &&
    new TextEncoder().encode(wholeText).length > WHOLE_MARKDOWN_MAX ? (
      <div data-slot={slot} className={className}>
        <p className="break-words whitespace-pre-wrap">{wholeText.trim()}</p>
      </div>
    ) : noted === null ? (
      <div data-slot={slot} className={className}>
        {markdown}
      </div>
    ) : (
      <NoteTarget seq={noted.seq} source={noted.text} className={className}>
        <div data-slot={slot} className="contents">
          {markdown}
        </div>
      </NoteTarget>
    )
  return whole.action === null ? (
    body
  ) : (
    <div className="flex flex-col gap-1">
      {body}
      {whole.action}
    </div>
  )
})

/**
 * The file of the cut text of the entry, as a list of one. Null when its
 * text has no cut, or a cut with no file.
 */
function textFiles(entry: ThreadEntry): string[] | null {
  const cuts = cutsOf(entry.event).filter(
    (cut) => cut.path.length === 1 && cut.path[0] === "text",
  )
  const files = cuts.flatMap((cut) => (isFileId(cut.file) ? [cut.file] : []))
  return files.length === 0 ? null : files
}

/**
 * The box of the line that ends a turn. In the last turn it is the 22px of
 * the live row that the line replaces, so the turn does not move. An older
 * turn keeps the line at its own height.
 */
function EndLine({
  last,
  children,
}: {
  last: boolean
  children: React.ReactNode
}) {
  return (
    <div
      data-slot="thread-end-line"
      className={cn("flex flex-col justify-center", last && "min-h-[22px]")}
    >
      {children}
    </div>
  )
}

/** A message of the owner: its device, its files and its bubble. */
function OwnerMessage({
  message,
  waiting = false,
}: {
  message: ThreadTurn["messages"][number]
  /** The agent has not read it yet: it is faded, with a clock beside it. */
  waiting?: boolean
}) {
  return (
    <>
      <DeviceLine message={message} />
      {message.attachments !== undefined && message.attachments.length > 0 && (
        <ThreadFiles files={message.attachments} />
      )}
      {/* A message of files alone shows no empty bubble. */}
      {(message.text !== "" ||
        message.notes !== undefined ||
        (message.attachments?.length ?? 0) === 0) && (
        <div
          data-slot="thread-message"
          data-waiting={waiting || undefined}
          // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
          className="relative mb-1 max-w-[84%] self-end rounded-xl bg-muted px-3 py-2 text-[13.5px]/[21px] wrap-break-word whitespace-pre-wrap"
        >
          <div
            className={cn(
              "transition-opacity duration-150 ease-out",
              waiting && "opacity-60",
            )}
          >
            <ThreadMessage text={message.text} />
            {message.notes !== undefined && (
              <NoteList
                notes={message.notes}
                className={message.text === "" ? undefined : "mt-2"}
              />
            )}
          </div>
          {/* Beside the bubble, so the read moves nothing. */}
          {waiting && (
            <span
              data-slot="thread-message-waiting"
              title="The agent reads this at its next step"
              className="absolute right-full bottom-2.5 mr-2 text-muted-foreground"
            >
              <ClockIcon aria-hidden className="size-3.5" />
              <span className="sr-only">Not read yet</span>
            </span>
          )}
        </div>
      )}
    </>
  )
}

/** The messages that the owner sent into the turn, after one of its texts. */
function Steers({ turn, after }: { turn: ThreadTurn; after: number | null }) {
  return turn.steers
    .filter((steer) => steer.after === after)
    .map((steer) => (
      <OwnerMessage
        key={steer.id}
        message={steer.message}
        waiting={steer.waiting}
      />
    ))
}

const NONE: readonly ThreadTurn[] = []

/**
 * One turn of the thread. It draws again only for a new turn object:
 * `threadTurns` keeps the object of a turn that did not change, so a new
 * entry draws only its own turn, not each turn of a long thread.
 */
export const ThreadTurnView = React.memo(function ThreadTurnView({
  turn,
  child = null,
  last = false,
}: {
  turn: ThreadTurn
  /** The child chat that the turn ends, or null for any other turn. */
  child?: ChildChats | null
  /** The turn is the last of the thread. */
  last?: boolean
}) {
  const summaries = useSummaries()
  const earlier = child?.earlier ?? NONE
  const live = useLiveRow(turn)
  // A label that holds past the end of the turn keeps the turn live: the
  // fold says "Worked for" and the end lines show once it goes.
  const holding = live.mode === "live" && (!turn.running || turn.waiting)
  // A turn that ends with an end line has the line take the place of the
  // row in one frame. Else the row closes. A system line that showed while
  // the turn ran (a cancelled merge) is no end line: with it, the row left
  // in one frame and the turn moved 30px.
  const ended = turn.cut !== null || turn.failed !== null || turn.lineEnds
  return (
    // 8px between the blocks of the agent, as T3 Code spaces its rows.
    <div data-slot="thread-turn" className="flex flex-col gap-2">
      {turn.origin === "task" && turn.messages.length === 0 && (
        <TaskTurnMarker />
      )}
      {child === null
        ? turn.notices.map((notice, index) => (
            <NoticeRow
              // A notice has no id of its own, and the notices never reorder.
              key={index}
              notice={notice}
              summaries={summaries}
            />
          ))
        : child.chats.map((chat) => (
            <ChildChatCard
              key={chat.thread}
              chat={chat}
              summary={summaries.get(chat.thread) ?? null}
            />
          ))}
      {turn.messages.map((message, index) => (
        // A message has no id of its own, and the messages never reorder.
        <OwnerMessage key={index} message={message} />
      ))}
      {turn.startLines.map((line, index) => (
        <SystemLine key={index} line={line} />
      ))}
      {/* A turn that waits on a card has a fold too: the card shows the call. */}
      {(turn.fold !== null || earlierWords(earlier) !== null) && (
        <Fold
          turn={turn}
          earlier={earlier}
          fold={
            holding && turn.fold !== null
              ? { ...turn.fold, live: true }
              : turn.fold
          }
          steps={turn.steps}
          holding={holding}
        />
      )}
      <ChildSteps steps={turn.steps} summaries={summaries} />
      {turn.pullRequests.map((line) => (
        <PullRequestRow key={`${line.repository}#${line.number}`} line={line} />
      ))}
      {/* The answer to a card: above the reply and the live step while the turn runs, below the fold once it ends. */}
      {turn.answers.map((line, index) =>
        line.kind === "question" ? (
          <AnsweredQuestionCard key={index} card={line} />
        ) : (
          <SystemLine key={index} line={line} />
        ),
      )}
      <Steers turn={turn} after={null} />
      {/* The texts before the answer stay in view, while the turn runs and after it ends. */}
      {turn.notes.map((note) => (
        <React.Fragment key={note.step}>
          <ReplyText
            entry={turn.stepEnds.get(note.step)}
            answer={false}
            text={note.text}
            streaming={false}
          />
          <Steers turn={turn} after={note.step} />
        </React.Fragment>
      ))}
      {turn.answer !== null && (
        // The answer has no style of its own, as in the products of the
        // streaming survey (0 of 10 set it apart).
        <ReplyText
          slot="thread-answer"
          entry={
            turn.answerStep === null
              ? undefined
              : turn.stepEnds.get(turn.answerStep)
          }
          answer
          text={answerText(turn.answer)}
          streaming={turn.answer.streaming}
        />
      )}
      {turn.answerStep !== null && (
        <Steers turn={turn} after={turn.answerStep} />
      )}
      <Receipts receipts={turn.receipts} />
      {/* Under the text, where new text comes, as Codex and Claude Code place their live line. */}
      <LiveStep draw={live} close={!ended} />
      {!holding &&
        (turn.cut !== null ||
          turn.lines.length > 0 ||
          turn.failed !== null) && (
          <div data-slot="thread-end-lines" className="flex flex-col gap-2">
            {turn.cut !== null &&
              (turn.lineEnds ? (
                <CutTurnLine turn={turn.id} line={turn.cut} />
              ) : (
                <EndLine last={last}>
                  <CutTurnLine turn={turn.id} line={turn.cut} />
                </EndLine>
              ))}
            {turn.lines.map((line, index) =>
              turn.lineEnds &&
              turn.cut === null &&
              index === turn.lines.length - 1 ? (
                <EndLine key={index} last={last}>
                  <SystemLine line={line} />
                </EndLine>
              ) : (
                <SystemLine key={index} line={line} />
              ),
            )}
            {turn.failed !== null && (
              <EndLine last={last}>
                <FailedTurnLine line={turn.failed} />
              </EndLine>
            )}
          </div>
        )}
      {/* Under the end of the turn: a reminder is no part of its work. */}
      {turn.reminders.map((line) => (
        <ReminderRow key={line.seq} line={line} />
      ))}
    </div>
  )
})
