// One turn of a protocol thread, as round 12 draws it (thread screens spec
// 5.3): the message of the owner, the fold of the steps or the live step,
// the answer, and the system lines. The child steps (tools for threads
// spec 5.6 and 5.8) add the child cards, the wait line, the notice row of a
// message that an agent or the watch sent, and the row of a linked pull
// request. The view model (`threadTurns` of
// `chat/client`) gives the data. This file only draws it.
import {
  descriptionOf,
  deviceOf,
  fromLine,
  formatDuration,
  formatLiveDuration,
  formatStepDuration,
  isFileId,
  noticeFromOf,
  shortAge,
  splitAnswer,
  type ChildChats,
  type ChildStep,
  type LineDetail,
  type LiveRow,
  type ThreadEntry,
  type ThreadLine,
  type ThreadRow,
  type ThreadStep,
  type ThreadTurn,
} from "@jrnxf/tiller/chat/client"
import { cutsOf, plainTitle } from "@jrnxf/tiller/chat/protocol"
import {
  BrainIcon,
  CheckIcon,
  ClockIcon,
  FilePenIcon,
  FileTextIcon,
  FolderIcon,
  GaugeIcon,
  GitForkIcon,
  HourglassIcon,
  ListChecksIcon,
  MessageSquareTextIcon,
  MinusIcon,
  RefreshCwIcon,
  SearchIcon,
  SparklesIcon,
  TerminalIcon,
  Trash2Icon,
  WrenchIcon,
  XIcon,
  createLucideIcon,
  type LucideIcon,
} from "lucide-react"
import * as React from "react"

import { useBranchMessage } from "./branch-message"
import { ChildChatCard } from "./child-chat"
import { ChildMark, useChildState } from "./child-mark"
import { holdLive, type LiveHold } from "./live-hold"
import { LiveStepRow, useOpenOutput } from "./live-output"
import { EndRoom, LiveSubagents, useSubagentRows } from "./live-subagents"
import {
  drawnRow,
  liveDraw,
  liveWant,
  sameWords,
  type LiveDraw,
} from "./live-want"
import { LINKS_OVER_AREAS, MessageFoot } from "./message-foot"
import { NoticeRow, useSummaries } from "./notice-row"
import { PullRequestRow } from "./pull-request-row"
import { AnsweredQuestionCard } from "./question-card"
import {
  QuietChevron,
  QuietRow,
  QuietTime,
  TimeText,
  quietButton,
} from "./quiet-row"
import { ReminderRow } from "./reminder-row"
import { useEditMessage } from "./thread-actions"
import { ChildCard } from "./thread-cards"
import { usePlaceRef } from "./thread-context"
import { ShownFiles, ThreadFiles } from "./thread-files"
import { CutTurnLine, FailedTurnLine } from "./thread-lines"
import { ThreadMessage } from "./thread-reference"
import { ThreadCallDetail, useWholeText } from "./whole-text"
import { MarkdownText } from "@/components/ai/markdown"
import { Shimmer } from "@/components/ai/shimmer"
import { Receipts } from "@/components/automations/receipt-card"
import { Leaf } from "@/components/brand"
import { CodeSpans } from "@/components/chat/code-spans"
import { MarkerRow } from "@/components/chat/markers"
import { TerminalBlock } from "@/components/chat/terminal-block"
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

/** A small open square: something was stopped. */
const StopIcon = createLucideIcon("stop", [
  ["rect", { x: "6", y: "6", width: "12", height: "12", rx: "1.5", key: "s" }],
])

const lineIcons: Record<ThreadLine["kind"], LucideIcon> = {
  stopped: StopIcon,
  limit: GaugeIcon,
  refusal: XIcon,
  runnerLine: XIcon,
  approved: CheckIcon,
  denied: XIcon,
  unanswered: MinusIcon,
  skipped: MinusIcon,
  taskDone: TerminalIcon,
  taskFailed: XIcon,
  taskStop: StopIcon,
  taskEnd: RefreshCwIcon,
  mergeCancelled: StopIcon,
  restartFailed: XIcon,
}

/** The lines that name a task in the background. */
const taskLines = new Set<ThreadLine["kind"]>([
  "taskDone",
  "taskFailed",
  "taskStop",
  "taskEnd",
])

/** The lines of a failure: their icon is red. */
const failedLines = new Set<ThreadLine["kind"]>(["taskFailed", "restartFailed"])

/**
 * What the row of a step says: "Read sort.ts". A command with words of the
 * agent shows them alone, and the command shows in the open row.
 */
function stepWords({ verb, argument, step }: ThreadStep): string {
  const words = step.toolName === "Bash" ? descriptionOf(step.input) : null
  return words ?? (argument === "" ? verb : `${verb} ${argument}`)
}

/** What the row of a step in the fold shows, before what it opens. */
function stepRow(step: ThreadStep) {
  return {
    slot: "thread-step",
    icon: verbIcons[step.verb] ?? WrenchIcon,
    at: step.step.openedAt ?? step.step.startedAt,
  }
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
  inOrder,
  editable,
  onOpen,
}: {
  turn: ThreadTurn
  /** Null for a turn of text alone, whose line only opens `earlier`. */
  fold: ThreadTurn["fold"]
  /** The turns of the child chat before this one. */
  earlier: readonly ThreadTurn[]
  steps: readonly ThreadStep[]
  /** The live row holds its label: the line says "Working" until it goes. */
  holding: boolean
  /** The open fold shows the texts too, between the steps. */
  inOrder: boolean
  /** The stopped message with a pencil: a steer can stand in the open fold. */
  editable: ThreadTurn["messages"][number] | null
  onOpen: (open: boolean) => void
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
    <Collapsible
      className="-my-0.5 flex flex-col"
      disabled={empty}
      onOpenChange={onOpen}
    >
      <CollapsibleTrigger
        data-slot="thread-fold"
        render={
          // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
          <button
            type="button"
            className={cn(
              quietButton,
              "data-disabled:cursor-default data-disabled:hover:text-muted-foreground",
              // On a touch screen the line takes the room under it: 8px to
              // the text while it is closed (34px in all), and 4px to the
              // first step while it is open (30px). Copy has the room over it.
              "pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:top-0 pointer-coarse:after:-bottom-2 pointer-coarse:aria-expanded:after:-bottom-1",
            )}
          />
        }
      >
        {fold === null ? null : waiting ? (
          // A card waits for the owner: the turn is stopped, so the line is
          // still, and its time holds (the model leaves the wait out of
          // `workMs`). Codex CLI pauses its timer, Gemini CLI holds a still
          // glyph and the time, Claude Code and Cursor change the words.
          <span>
            Waiting for you
            <SaidSpace />
            <span className="ml-1.5 meta-size num">
              {formatLiveDuration(fold.workMs)}
            </span>
          </span>
        ) : fold.live ? (
          <span>
            <Shimmer duration={1.5} strong className="text-muted-foreground">
              Working
            </Shimmer>
            <SaidSpace />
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
        {live ? (
          // While the turn runs, the tiller leaf takes the place of the
          // chevron: it pulses while the agent works and holds still while
          // the turn waits for the owner. The chevron comes back on hover,
          // on focus and while the steps are open, unless nothing opens.
          // The words do not move at the end of the turn. Under reduced
          // motion the leaf holds still.
          <span className="relative flex size-3.5 items-center justify-center">
            {/* The pulse sets the opacity of the leaf, so the hover fade sits on its own box. */}
            <span
              className={cn(
                "flex size-3.5",
                !empty &&
                  "transition-opacity duration-120 group-hover/quiet:opacity-0 group-focus-visible/quiet:opacity-0 group-aria-expanded/quiet:opacity-0 motion-reduce:transition-none",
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
              <span className="absolute inset-0 flex items-center opacity-0 transition-opacity duration-120 group-hover/quiet:opacity-100 group-focus-visible/quiet:opacity-100 group-aria-expanded/quiet:opacity-100 motion-reduce:transition-none">
                <QuietChevron />
              </span>
            )}
          </span>
        ) : (
          // A receipt can take the place of the only step: nothing opens then.
          !empty && <QuietChevron />
        )}
        <QuietTime at={live ? null : turn.endedAt} className="ml-auto" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        {earlier.map((each) => (
          <EarlierTurn key={each.id} turn={each} />
        ))}
        {inOrder ? (
          <FoldInOrder turn={turn} editable={editable} />
        ) : (
          steps.length > 0 && <FoldSteps turn={turn} steps={steps} />
        )}
      </CollapsibleContent>
      <span role="status" className="sr-only">
        {said}
      </span>
    </Collapsible>
  )
}

/**
 * A space for a screen reader only: a margin stands between the words and
 * the time, and without it they read as one word ("Waiting for you3s").
 */
function SaidSpace() {
  return <span className="sr-only"> </span>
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

/** A turn before the last one of a child chat: its steps and texts, in order. */
function EarlierTurn({ turn }: { turn: ThreadTurn }) {
  const rows = [
    ...turn.steps.map((step) => ({
      step: step.step.step,
      row: <FoldStep turn={turn} step={step} />,
    })),
    ...textsOf(turn).map(({ step, text, answer }) => ({
      step,
      row: (
        <div className="flex gap-3 pt-0.75 pb-1.25 pl-5.5">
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
      ),
    })),
  ].toSorted((a, b) => a.step - b.step)
  return (
    <div className="flex flex-col pt-1">
      {rows.map(({ step, row }) => (
        <React.Fragment key={step}>{row}</React.Fragment>
      ))}
    </div>
  )
}

/** How long ago the parent wrote an earlier note. */
function NoteAge({ at }: { at: number | null }) {
  const age = useClockValue((now) => (at === null ? null : shortAge(now - at)))
  return age === null ? null : (
    <time className="meta-size text-muted-foreground num">{age}</time>
  )
}

/** One row of an open fold: a step of the turn. */
function FoldStep({ turn, step }: { turn: ThreadTurn; step: ThreadStep }) {
  const row = stepRow(step)
  const words = stepWords(step)
  // The diff first, since the call detail also matches an Edit or a Write.
  const diff = stepDiff(step.step)
  if (diff !== null) {
    return <StepDiff step={step.step} diff={diff} row={row} words={words} />
  }
  if (opensDetail(step)) {
    return (
      <QuietRow
        {...row}
        // What the call sent and got, as Codex and Claude Code open a
        // tool call: the whole output of a cut shows there (protocol
        // issue 15).
        detail={<ThreadCallDetail step={step.step} foot={ranFor(step)} />}
      >
        {words}
      </QuietRow>
    )
  }
  const thought =
    step.step.kind === "thinking"
      ? thoughtSource(turn.stepEnds.get(step.step.step), step.argument)
      : null
  return thought === null ? (
    <QuietRow {...row} oneLine>
      {words}
    </QuietRow>
  ) : (
    <NoteTarget seq={thought.seq} source={thought.text}>
      <QuietRow {...row} oneLine>
        {step.verb}{" "}
        {thought.pieces.map((piece, index) =>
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
      </QuietRow>
    </NoteTarget>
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
    <div className="flex flex-col pt-1">
      {steps.map((step) => (
        <FoldStep key={step.step.step} turn={turn} step={step} />
      ))}
    </div>
  )
}

/**
 * The steps of an ended turn with its texts between them, as they came. A
 * file that the agent showed, a message that the owner sent and the answer to
 * a card stand where they came too. What comes after the answer stays under it.
 */
function FoldInOrder({
  turn,
  editable,
}: {
  turn: ThreadTurn
  /** The message with the pencil, or null. */
  editable: ThreadTurn["messages"][number] | null
}) {
  const { steps, notes, answerStep } = turn
  const inFold = (one: { after: number | null }) =>
    one.after === null || one.after !== answerStep
  const shown = turn.shown.filter(inFold)
  const steers = turn.steers.filter(inFold)
  const answers = turn.answers.filter(inFold)
  const clears = turn.clears.filter(inFold)
  const after = (step: number | null) => {
    const files = shown.filter((one) => one.afterStep === step)
    const sent = steers.filter((one) => one.afterStep === step)
    const answered = answers.filter((one) => one.afterStep === step)
    const cleared = clears.filter((one) => one.afterStep === step)
    return files.length + sent.length + answered.length + cleared.length ===
      0 ? null : (
      <div className="flex flex-col gap-2 py-1.5">
        {files.length > 0 && <ShownFiles shown={files} />}
        <Between
          steers={sent}
          answers={answered}
          clears={cleared}
          editable={editable}
        />
      </div>
    )
  }
  // A step can have no row, such as a call that a card shows.
  const places = new Set([
    ...steps.map(({ step }) => step.step),
    ...notes.map(({ step }) => step),
    ...[...shown, ...steers, ...answers, ...clears].flatMap(
      ({ afterStep }) => afterStep ?? [],
    ),
  ])
  const rows = new Map(steps.map((step) => [step.step.step, step]))
  const texts = new Map(notes.map((note) => [note.step, note]))
  return (
    <div className="flex flex-col pt-1">
      {after(null)}
      {[...places]
        .toSorted((a, b) => a - b)
        .map((place) => {
          const step = rows.get(place)
          const note = texts.get(place)
          return (
            <React.Fragment key={place}>
              {step !== undefined && <FoldStep turn={turn} step={step} />}
              {note !== undefined && (
                <div className="py-1.5">
                  <NoteText turn={turn} note={note} />
                </div>
              )}
              {after(place)}
            </React.Fragment>
          )
        })}
    </div>
  )
}

/** "Ran for 2s", under what a call of the fold got. */
function ranFor({ step, ms }: ThreadStep): string {
  if (step.status === "running" || ms < 50) return ""
  // Tenths under 1s. Whole seconds from 1s.
  return `Ran for ${ms < 950 ? formatStepDuration(ms) : formatDuration(ms / 1000)}`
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

/** A line of the conversation that is not a message. */
function SystemLine({ line }: { line: ThreadLine }) {
  return (
    <QuietRow
      slot="thread-line"
      kind={line.kind}
      icon={lineIcons[line.kind]}
      iconClass={failedLines.has(line.kind) ? "text-destructive" : undefined}
      at={line.at ?? null}
      detail={
        line.detail === undefined ? undefined : (
          <LineDetailBlock detail={line.detail} />
        )
      }
      // The box is the 22px of a line of text. On a touch screen a line that
      // opens takes the 4px under it too, so its taps have 30px. The room
      // over it belongs to the row or the buttons there.
      className="-my-0.5 [&>button]:pointer-coarse:after:absolute [&>button]:pointer-coarse:after:inset-x-0 [&>button]:pointer-coarse:after:top-0 [&>button]:pointer-coarse:after:-bottom-1"
    >
      <LineText line={line} />
    </QuietRow>
  )
}

/** The text of a line, with its link: "Cancelled merge when green for #421". */
function LineText({ line: { kind, text, link } }: { line: ThreadLine }) {
  const start = link === undefined ? -1 : text.indexOf(link.text)
  if (link === undefined || start === -1) {
    // The name of a task can be a command, whose backticks are its own.
    return taskLines.has(kind) ? text : <CodeSpans text={text} />
  }
  return (
    <>
      {text.slice(0, start)}
      <a
        href={link.url}
        target="_blank"
        rel="noreferrer"
        className="rounded-xs underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {link.text}
      </a>
      {text.slice(start + link.text.length)}
    </>
  )
}

/** What a line opens under itself. */
function LineDetailBlock({ detail }: { detail: LineDetail }) {
  switch (detail.kind) {
    case "terminal":
      return (
        <TerminalBlock
          view={detail.view}
          startedAt={null}
          limitSec={null}
          foot={detail.foot}
        />
      )
    case "call":
      return <ThreadCallDetail step={detail.step} foot={detail.foot} />
    case "list":
      return (
        // The names line up with the text of the row.
        <ul className="flex flex-col gap-1 pl-5.5 text-xs text-muted-foreground">
          {detail.items.map((item, index) => (
            // Two tasks can have one name, and the list never reorders.
            <li key={index} className="wrap-anywhere">
              {item}
            </li>
          ))}
        </ul>
      )
    case "text":
      return (
        <div className="flex flex-col gap-1 pl-5.5 text-xs text-muted-foreground">
          {detail.text !== "" && (
            <p className="wrap-anywhere whitespace-pre-wrap text-soft-foreground">
              {detail.text}
            </p>
          )}
          {detail.foot !== "" && <p>{detail.foot}</p>}
        </div>
      )
  }
}

/**
 * The marker of a turn that the agent started at the end of a task in the
 * background (thread screens issue 13), in a log from before `task.ended`:
 * nothing names the task there.
 */
function TaskTurnMarker() {
  return (
    <QuietRow
      slot="thread-task-marker"
      icon={TerminalIcon}
      at={null}
      className="-my-0.5"
    >
      A background task ended.
    </QuietRow>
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
  return liveDraw(state, want)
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
function LiveStep({
  draw,
  close,
  over,
  steps,
}: {
  draw: LiveDraw
  close: boolean
  /** The turn ended: an open output closes with its last label. */
  over: boolean
  steps: readonly ThreadStep[]
}) {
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
  const output = useOpenOutput(steps, shown, over && !up)
  const hidden = (!up && !closing) || shown === null || output.inOpenRow
  const step = hidden ? null : (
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
        "grid duration-220 ease-out-strong motion-reduce:transition-none",
        // oxlint-disable-next-line shadcn/no-arbitrary-values -- only the height, the gap and the fade of the row move; transition-all also moved its colors on a theme switch
        "transition-[grid-template-rows,margin-top,opacity]",
        !still && "starting:-mt-2 starting:grid-rows-[0fr] starting:opacity-0",
        closing ? "-mt-2 grid-rows-[0fr] opacity-0" : "grid-rows-[1fr]",
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <LiveStepRow
          verb={shown.verb}
          argument={shown.argument}
          ms={shown.ms}
          // In a gap the call that ended stays in its slot, still and with
          // no clock, as Codex keeps a call that ran. The "Working" line
          // above it keeps the shimmer and the clock of the turn.
          quiet={mode === "slot" || closing === "slot"}
          opens={mode === "live" ? output.opens : undefined}
        />
      </div>
    </div>
  )
  // One shape in each state: an open terminal keeps its element, and so the
  // place of its scroll.
  return (
    <>
      {output.rows}
      {step}
    </>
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

/** One child of a wait line: its mark and its title. */
function WaitChild({ child }: { child: ThreadRow | null }) {
  const state = useChildState(child)
  return (
    <span
      data-slot="thread-wait-child"
      className="inline-flex min-w-0 items-center gap-1.5"
    >
      <ChildMark state={state} />
      <span className="truncate">
        {plainTitle(child?.title) ?? "A child thread"}
      </span>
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
      className="flex items-center gap-2 text-xs/[22px] text-muted-foreground"
    >
      <HourglassIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="flex min-w-0 items-center gap-2.5">
        <span className="shrink-0">{live ? "Waits for" : "Waited for"}</span>
        {wait.threads.map((id) => (
          <WaitChild key={id} child={summaries.get(id) ?? null} />
        ))}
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
  const place = usePlaceRef((at) => entry !== undefined && at.seq === entry.seq)
  return (
    <div ref={place} className="flex flex-col gap-1">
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

/** On a touch screen a long press opens the menu, so it selects no text. */
const NO_HOLD_SELECT =
  "pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]"

/** A message of the owner: its device, its files and its bubble. */
function OwnerMessage({
  message,
  steer = null,
  at,
  editable,
  branchAt = null,
  waiting = false,
}: {
  message: ThreadTurn["messages"][number]
  /** The draft id of a message that the owner sent into the turn. */
  steer?: string | null
  at: number | null
  /** The pencil can put it back in the field. */
  editable: boolean
  /** The entry that a new thread can branch from, or null for none. */
  branchAt?: number | null
  /** The agent has not read it yet: it is faded, with a clock beside it. */
  waiting?: boolean
}) {
  const edit = useEditMessage()
  const branch = useBranchMessage(message, branchAt)
  const bubble = React.useRef<HTMLDivElement>(null)
  const place = usePlaceRef((at) => steer !== null && at.steer === steer)
  return (
    <div ref={place} className="group/message isolate flex flex-col gap-2">
      <DeviceLine message={message} />
      {message.attachments !== undefined && message.attachments.length > 0 && (
        <ThreadFiles files={message.attachments} />
      )}
      {/* A message of files alone shows no empty bubble. */}
      {(message.text !== "" ||
        message.notes !== undefined ||
        (message.attachments?.length ?? 0) === 0) && (
        <div
          ref={bubble}
          data-slot="thread-message"
          data-waiting={waiting || undefined}
          className={cn(
            // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
            "relative max-w-[84%] self-end rounded-xl bg-muted px-3 py-2 text-[13.5px]/[21px] wrap-break-word whitespace-pre-wrap",
            branch !== null && NO_HOLD_SELECT,
          )}
        >
          <div
            className={cn(
              "transition-opacity duration-150 ease-out",
              LINKS_OVER_AREAS,
              waiting && "opacity-60",
            )}
          >
            <ThreadMessage
              text={message.text}
              {...(message.attachments === undefined
                ? {}
                : { files: message.attachments })}
            />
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
      <div className="-mt-2 flex flex-col">
        <MessageFoot
          own
          text={message.text}
          at={at}
          edit={editable && edit !== null ? () => edit(message) : undefined}
          menu={branch === null ? undefined : { branch, bubble }}
        />
      </div>
    </div>
  )
}

/**
 * The last message of a turn that the owner stopped, for its pencil. Null
 * when it is not the words of the owner.
 */
function stoppedMessage(
  turn: ThreadTurn,
): ThreadTurn["messages"][number] | null {
  if (turn.running || !turn.lines.some((line) => line.kind === "stopped")) {
    return null
  }
  const message = turn.steers.at(-1)?.message ?? turn.messages.at(-1) ?? null
  return message === null || noticeFromOf(message) !== null ? null : message
}

/** "Context cleared · 5:02 AM": the agent does not know what is above it. */
function ClearLine({ at }: { at: number | null }) {
  return (
    <div data-slot="thread-clear" className="py-1">
      <MarkerRow>
        Context cleared
        {at !== null && (
          <>
            {" · "}
            <TimeText at={at} className="" />
          </>
        )}
      </MarkerRow>
    </div>
  )
}

/**
 * What came into the turn at one place: messages of the owner, clears and
 * what the answered cards left.
 */
function Between({
  steers,
  answers,
  clears,
  editable,
}: {
  steers: ThreadTurn["steers"]
  answers: ThreadTurn["answers"]
  clears: ThreadTurn["clears"]
  /** The message with the pencil, or null. */
  editable: ThreadTurn["messages"][number] | null
}) {
  return [
    ...steers.map((steer) => ({
      place: steer.place,
      row: (
        <OwnerMessage
          key={steer.id}
          message={steer.message}
          steer={steer.id}
          at={steer.at}
          editable={steer.message === editable}
          waiting={steer.waiting}
        />
      ),
    })),
    ...answers.map(({ place, row }) => ({
      place,
      row:
        row.kind === "question" ? (
          <AnsweredQuestionCard key={place} card={row} />
        ) : (
          <SystemLine key={place} line={row} />
        ),
    })),
    ...clears.map(({ place, at }) => ({
      place,
      row: <ClearLine key={place} at={at} />,
    })),
  ]
    .toSorted((a, b) => (a.place < b.place ? -1 : a.place > b.place ? 1 : 0))
    .map(({ row }) => row)
}

/** A text of the turn before its answer. */
function NoteText({
  turn,
  note,
}: {
  turn: ThreadTurn
  note: ThreadTurn["notes"][number]
}) {
  return (
    <ReplyText
      entry={turn.stepEnds.get(note.step)}
      answer={false}
      text={note.text}
      streaming={false}
    />
  )
}

/** What stands after one text of the turn, or before each text at null. */
function After({
  turn,
  step,
  editable,
}: {
  turn: ThreadTurn
  step: number | null
  /** The message with the pencil, or null. */
  editable: ThreadTurn["messages"][number] | null
}) {
  const shown = turn.shown.filter((one) => one.after === step)
  return (
    <>
      {shown.length > 0 && <ShownFiles shown={shown} />}
      <Between
        steers={turn.steers.filter((one) => one.after === step)}
        answers={turn.answers.filter((one) => one.after === step)}
        clears={turn.clears.filter((one) => one.after === step)}
        editable={editable}
      />
    </>
  )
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
  close = false,
}: {
  turn: ThreadTurn
  /** The child chat that the turn ends, or null for any other turn. */
  child?: ChildChats | null
  /** The turn is the last of the thread. */
  last?: boolean
  /** The turn answers the task whose row ends the turn before. */
  close?: boolean
}) {
  const summaries = useSummaries()
  // An open fold of an ended turn holds the texts, in order. One that opened
  // while the turn ran keeps them under it, so nothing moves at the end.
  const [openedAtEnd, setOpenedAtEnd] = React.useState(false)
  const inOrder = openedAtEnd && !turn.running && turn.steps.length > 0
  const earlier = child?.earlier ?? NONE
  const live = useLiveRow(turn)
  // A label that holds past the end of the turn keeps the turn live: the
  // fold says "Worked for" and the end lines show once it goes.
  const holding = live.mode === "live" && (!turn.running || turn.waiting)
  // A message or a card answer stands between the answer and the live row.
  const parted =
    turn.answerStep !== null &&
    [...turn.steers, ...turn.answers].some(
      ({ after }) => after === turn.answerStep,
    )
  // A turn that ends with an end line has the line take the place of the
  // row in one frame. Else the row closes. A system line that showed while
  // the turn ran (a cancelled merge) is no end line: with it, the row left
  // in one frame and the turn moved 30px.
  const ended =
    turn.cut !== null ||
    turn.failed !== null ||
    turn.lineEnds ||
    // The line under the answer takes the place of the row then too.
    (turn.answer !== null && !parted)
  // The live row and the line under the answer have one place, 30px high,
  // so nothing moves when one takes the place of the other.
  const subagents = useSubagentRows(turn, holding)
  const rowUp =
    live.mode === "live" || live.mode === "slot" || subagents.length > 0
  const answerEntry =
    turn.answerStep === null ? undefined : turn.stepEnds.get(turn.answerStep)
  const source =
    turn.answer === null
      ? null
      : answerSource(answerEntry, answerText(turn.answer))
  const reply = source === null ? null : { seq: source.seq, text: source.text }
  const editable = last ? stoppedMessage(turn) : null
  return (
    // 8px between the blocks of the agent, as T3 Code spaces its rows. The
    // answer of a task stands 8px under the row of the task too: 28px
    // between two turns less 20px.
    <div
      data-slot="thread-turn"
      className={cn("flex flex-col gap-2", close && "-mt-5")}
    >
      {turn.marker && <TaskTurnMarker />}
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
        <OwnerMessage
          key={index}
          message={message}
          at={turn.sentAt[index] ?? null}
          editable={message === editable}
          branchAt={turn.branchAt[index] ?? null}
        />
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
          inOrder={inOrder}
          editable={editable}
          onOpen={(open) => setOpenedAtEnd(open && !turn.running && !holding)}
        />
      )}
      <ChildSteps steps={turn.steps} summaries={summaries} />
      {turn.pullRequests.map((line) => (
        <PullRequestRow key={`${line.repository}#${line.number}`} line={line} />
      ))}
      {/* The texts before the answer stay in view, while the turn runs and
          after it ends. An open fold has them between the steps. */}
      {!inOrder && (
        <>
          <After turn={turn} step={null} editable={editable} />
          {turn.notes.map((note) => (
            <React.Fragment key={note.step}>
              <NoteText turn={turn} note={note} />
              <After turn={turn} step={note.step} editable={editable} />
            </React.Fragment>
          ))}
        </>
      )}
      {turn.answer !== null && (
        <div className="group/message isolate flex flex-col">
          {/* The answer has no style of its own, as in the products of the
              streaming survey (0 of 10 set it apart). */}
          <div className={LINKS_OVER_AREAS}>
            <ReplyText
              slot="thread-answer"
              entry={answerEntry}
              answer
              text={answerText(turn.answer)}
              streaming={turn.answer.streaming}
            />
          </div>
          {/* The next text makes this one a note, which has no such line. */}
          {!rowUp && !(parted && turn.running) && (
            <div className="pb-1">
              <MessageFoot
                text={answerText(turn.answer)}
                at={answerEntry?.at ?? null}
                reply={reply}
                hidden={turn.running}
              />
            </div>
          )}
        </div>
      )}
      {turn.answerStep !== null && (
        <After turn={turn} step={turn.answerStep} editable={editable} />
      )}
      <Receipts receipts={turn.receipts} />
      <LiveSubagents subagents={subagents} over={!turn.running} />
      {/* Under the text, where new text comes, as Codex and Claude Code place their live line. */}
      <LiveStep
        draw={live}
        // With the rows of subagents up, no line takes its place.
        close={!ended || subagents.length > 0}
        over={!turn.running}
        steps={turn.steps}
      />
      <EndRoom subagents={subagents} />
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
