// The turns of a protocol thread as plain data, for the thread view (thread
// screens spec 5.2 and 5.3). A `ThreadTurn` is one message of the owner and
// the work it started. It is not the `Turn` of ./turns, which is one model
// call: a thread turn holds the model calls of its turn, built by
// `buildTurns`. The entries group by their turn id, not by position, as a
// stopped turn writes its end after the message of the next turn. No React
// and no DOM, so `bun test` covers it.
import {
  isSessionCommand,
  EXIT_PLAN_TOOL,
  askedWords,
  askWords,
  bareAskOf,
  bareAskWords,
  PERMISSIONS_TOOL,
  causeOf,
  copiedOf,
  descriptionOf,
  foldTurn,
  changedPaths,
  pathWords,
  prLinkEventSchema,
  prMergeCancelledEventSchema,
  reminderEventSchema,
  steerEventSchema,
  cutEndOf,
  isCopied,
  isCutWork,
  isRunnerLineId,
  isTimedWork,
  replayQuestions,
  silentTurns,
  runCancelEventSchema,
  restartFailedEventSchema,
  taskEndedEventSchema,
  taskStoppedEventSchema,
  tasksEndedEventSchema,
  turnEndFacts,
  turnEndsOf,
  threadStartEventSchema,
  type ApprovalEvent,
  type Entry,
  type QuestionCard,
  type SessionEvent,
  type ShownImageRef,
  type SessionState,
  type ThreadPlace,
  type PrLinkEvent,
  type TaskEndedEvent,
  type TaskStoppedEvent,
  type TasksEndedEvent,
  type ThreadStartEvent,
  type ThreadSummary,
  type TurnFold,
  type UserMessageEvent,
  plainTitle,
} from "../protocol"
import {
  automationReceiptOf,
  type AutomationReceipt,
} from "./automation-receipts"
import { cutLineOf, type CutLine } from "./cut-turn"
import { formatDuration } from "./duration"
import { failedLineOf, type FailedLine } from "./failed-line"
import { resetLabel, resetLabelChanges } from "./local-time"
import {
  isApprovalEvent,
  isApprovalUpdateEvent,
  openCardOf,
  type OpenCard,
} from "./open-card"
import {
  classifyCall,
  shortPath,
  workFolder,
  type CalledTool,
  type CallKind,
} from "./outline"
import { restOf, type TurnRest } from "./owner-label"
import { limitHolds, limitWindowName } from "./owner-label"
import { closedQuestionOf, type AnsweredQuestion } from "./question-card"
import { noticeFromOf, type NoticeFrom } from "./sender"
import { threadSubagents, type ThreadSubagent } from "./thread-subagents"
import { toolNameOf, toolVerb, toolWords } from "./tool-verbs"
import {
  activeMs,
  buildTurns,
  callArgument,
  firstLine,
  placeSteps,
  type Turn,
  type TurnsCache,
} from "./turns"
import { workedMs } from "./work-time"

import type { RunShown, RunView, StreamStep } from "./run-stream"
import type { TerminalView } from "./steps"
import type { ThreadEntry, ThreadLog } from "./thread-log"

/** A wait for the owner, from its start to its answer. */
type Wait = { from: number; to: number | null }

/**
 * A call of a child thread tool (tools for threads spec 5.6). A
 * `thread.start` shows as a child card, a `thread.wait` as one line with a
 * mark for each child.
 */
export type ChildStep =
  | {
      kind: "start"
      /** The title of the input. The summary of the child has the live one. */
      title: string
      /** The child id, from the JSON of the result. Null until it comes. */
      thread: string | null
      /** The call failed, so no child will start. */
      failed: boolean
    }
  | {
      kind: "wait"
      /** The ids of the children that the call waits for. */
      threads: string[]
    }

/** One row of the steps of a turn: "Run `bun test`", and its time. */
export type ThreadStep = {
  step: StreamStep
  /** "Read", "Edit", "Run", or the name of the tool. */
  verb: string
  /** The path, the command or the first line, as one line. */
  argument: string
  /** The time of the step, waits for the owner left out. */
  ms: number
  /** The child card or the wait line of the step. Null for any other step. */
  child: ChildStep | null
}

/**
 * The live row: "Run `bun test`", or "Thinking", with the time of its step.
 * `key` names what the row shows (`step:<n>` for a call, `thinking`), so a
 * row whose clock or argument changes stays the same row. Two thoughts in a
 * row share a key, and `step` tells whose time `ms` is.
 */
export type LiveRow = {
  key: string
  step: number
  verb: string
  argument: string
  ms: number
}

/** A file that the agent showed to the owner with `chat.show`. */
export type ThreadShown = {
  file: ShownImageRef
  /** The size of the image as it shows. Null when the entry has none. */
  size: { width: number; height: number } | null
  caption: string | null
  /** The text that it comes after, as for a `ThreadSteer`. */
  after: number | null
  /** The step that it comes after, as for a `ThreadSteer`. */
  afterStep: number | null
}

/**
 * A message that the owner sent into the turn while it ran (`steer`). One
 * that the turn ended without reading (`steer.drop`) is left out: it comes
 * again as the `user.message` of a later turn.
 */
export type ThreadSteer = {
  /** The draft id. */
  id: string
  message: UserMessageEvent
  /** When the owner sent it, or null when the log has no time for it. */
  at: number | null
  /** The turn runs, and the agent has not read the message yet. */
  waiting: boolean
  /**
   * The step of the text of the turn that the message comes after, from
   * `notes` or `answer`. Null: it comes before each text. The place is where
   * the agent read it, and the end of the turn until then.
   */
  after: number | null
  /**
   * The last step of any kind that started before the same place, for an open
   * fold, which shows each step. Null: it comes before each step.
   */
  afterStep: number | null
  /** Its place in the log: the `seq` of its read. Infinity while it waits. */
  place: number
}

/**
 * "Context cleared": the agent dropped the conversation (`context.clear`), so
 * it does not know what is above the line.
 */
export type ThreadClear = {
  /** The `seq` of its entry. */
  place: number
  /** When it took effect, or null when the log has no time for it. */
  at: number | null
  /** The text that it comes after, as for a `ThreadSteer`. */
  after: number | null
  /** The step that it comes after, as for a `ThreadSteer`. */
  afterStep: number | null
}

/** A `user.message` with `from`: a notice row, never a message of the owner. */
export type ThreadNotice = {
  from: NoticeFrom
  /** The stored text, as it is. */
  text: string
  /** When it came to the thread. */
  at: number | null
}

/** "Opened #421": a pull request that the turn linked (spec 5.9). */
export type PullRequestLine = {
  how: "opened" | "linked"
  repository: string
  number: number
  title: string
  /** The page of the pull request, or null when it is not an https link. */
  url: string | null
}

/**
 * A line of the conversation that is not a message (spec 5.3). The text
 * sets a tool name in backticks.
 */
export type ThreadLine = {
  kind:
    | "stopped"
    | "limit"
    | "refusal"
    /** The runner answered the agent by itself, or a wish did not hold. */
    | "runnerLine"
    /** The owner approved a card. */
    | "approved"
    /** The owner denied a card. */
    | "denied"
    /** The turn ended before the owner answered a card. */
    | "unanswered"
    /** The owner skipped a question of the agent. */
    | "skipped"
    /** A task in the background ended well (`task.ended`). */
    | "taskDone"
    /** A task in the background failed (`task.ended`). */
    | "taskFailed"
    /** The owner stopped a task in the background (`task.stopped`). */
    | "taskStop"
    /** A new agent process ended tasks in the background (`tasks.ended`). */
    | "taskEnd"
    /** A push cleared the "merge when green" mark. */
    | "mergeCancelled"
    /** The restart check of the thread failed. */
    | "restartFailed"
  /** What happened, then its subject: "Finished: run the full import". */
  text: string
  /** When it happened, or null when the log has no time for it. */
  at?: number | null
  /** The part of the text that is a link: "#421". */
  link?: { text: string; url: string }
  /** What the row opens. Unset for a row that says all there is. */
  detail?: LineDetail
}

/** What a line opens under itself. `foot` says what its row does not. */
export type LineDetail =
  /** A command with the end of its output. */
  | { kind: "terminal"; view: TerminalView; foot: string }
  /** What a call sent and got. */
  | { kind: "call"; step: StreamStep; foot: string }
  /** The names of the tasks that ended together. */
  | { kind: "list"; items: string[] }
  | { kind: "text"; text: string; foot: string }

/**
 * The line of a reminder (automations spec 5.6). It joins the turn before it
 * and shows under it: no model ran for it, and it is no part of the work.
 */
export type ReminderLine = {
  /** The `seq` of its entry. */
  seq: number
  text: string
  /** When it was due. */
  dueAt: number
  /**
   * When it came to the thread, for a line that came more than 1m after its
   * due time, as when the Mac was asleep. Null for a line on time.
   */
  shownAt: number | null
}

/** What a closed card leaves in its turn, or a line that the runner wrote. */
export type ThreadAnswer = {
  /** The place of the answer in the log. */
  place: number
  row: ThreadLine | AnsweredQuestion
  /** The last text and the last step before the answer, as for a steer. */
  after: number | null
  afterStep: number | null
}

export type ThreadTurn = {
  /** The turn id of the runner. */
  id: string
  /**
   * Who started the turn when no message did (runner spec 5.13): `task`
   * for a turn that the agent started at the end of a task in the
   * background. Such a turn has no bubble.
   * Null for a turn of a message, for one that opened for the card of a
   * sub-agent, and for an origin that the app does not know.
   */
  origin: "task" | null
  /**
   * The turn shows "A background task ended." in place of a bubble: a task
   * started it, and its log is from before `task.ended`, whose row names
   * the task.
   */
  marker: boolean
  /**
   * The lines under the message, before the work: a new process that the
   * message started ended tasks in the background (`tasks.ended`).
   */
  startLines: ThreadLine[]
  /** The messages of the owner in the turn, in order. */
  messages: UserMessageEvent[]
  /** The messages that the owner sent into the turn while it ran, in order. */
  steers: ThreadSteer[]
  /** Where the agent dropped the conversation in the turn, in order. */
  clears: ThreadClear[]
  /** The files that the agent showed in the turn, in order. */
  shown: ThreadShown[]
  /** When each of `messages` came, in their order. */
  sentAt: (number | null)[]
  /**
   * The `seq` of each of `messages` that a thread can branch from, in their
   * order. Null for a message with no exact point (`branchable`).
   */
  branchAt: (number | null)[]
  /** The thread is a branch, and the turn is of its first thread. */
  copied: boolean
  /**
   * The messages of the turn that an agent or the watch sent (spec 5.8), in
   * order. A notice starts its turn and never steers, so it comes before
   * each message of the owner in the turn.
   */
  notices: ThreadNotice[]
  /** The model calls of the turn, from `buildTurns`. */
  calls: Turn[]
  /** The steps that the fold opens: each step but the texts in view. */
  steps: ThreadStep[]
  /** The turn has no end yet: no result and no stop. */
  running: boolean
  /**
   * The turn runs and an approval or a question of it waits for the owner.
   * The card shows the call, so the turn draws its fold and its last text,
   * not the live step (round 12 and the question card mock).
   */
  waiting: boolean
  /** The work time of the turn, waits for the owner left out. */
  workMs: number
  /** When the work ended. Null while it runs, and with no time in the log. */
  endedAt: number | null
  /**
   * The line at the top of the work of the turn: "Working 12s" while `live`,
   * then "Worked for 13s · 2 child threads" in the same place, so the end of
   * the turn moves nothing (the T3 Code model of the streaming survey). It
   * shows from the send. A turn of text alone loses it at its first word,
   * so it has no fold once it ends.
   * `children` counts the `thread.start` calls of the turn.
   */
  fold: {
    workMs: number
    steps: number
    children: number
    /** The turn runs, also while a card waits. */
    live: boolean
  } | null
  /**
   * The row under the text while the turn runs: the call that runs, or
   * "Thinking" while a thinking step streams. Null while text streams
   * (`liveText`), in a quiet gap with no step that streams, and when the
   * turn does not run or waits.
   */
  liveStep: LiveRow | null
  /**
   * True while a text with a word streams and no call runs: the text takes
   * the place of the row. With `liveStep` null and this false, the turn is
   * quiet: before its first step, between two steps, or while a call writes
   * its input.
   */
  liveText: boolean
  /**
   * The key of the newest call that runs with no input yet (`step:<n>`), so
   * the row can count its reveal from its open. Null when no call waits for
   * its input, or the turn does not run or waits.
   */
  liveOpening: string | null
  /**
   * The subagents of the turn, in the order of their start, with what each
   * does now. A done one stays, and all go once the turn ends. Empty for an
   * agent whose log has no subagents.
   */
  subagents: ThreadSubagent[]
  /**
   * The main agent has nothing to do until a subagent ends: it waits for its
   * call, or it gave its result. The live row closes, and keeps no slot.
   */
  liveIdle: boolean
  /**
   * The texts of the turn before its answer, in order. They stay in view
   * while the turn runs and after it ends, so nothing folds away at the end.
   */
  notes: { step: number; text: string }[]
  /**
   * The answer: the last text step of the turn, when no call came after it.
   * The lead is its first paragraph, the body the rest. While the turn runs
   * and waits for no card, the text streams here, as a chat reply does, and
   * `streaming` is set: a call that comes after it takes it back into the
   * steps.
   */
  answer: { lead: string; body: string; streaming: boolean } | null
  /** The refusal lines, the merge lines, the limit line and the stop line, in that order. */
  lines: ThreadLine[]
  /**
   * The last of `lines` ends the turn: the limit line or the stop line. The
   * stop line can show before the result comes, and it still ends the turn.
   * A merge line can show while the turn runs, and it does not end it.
   */
  lineEnds: boolean
  /** The pull requests that the turn opened or linked, in log order. */
  pullRequests: PullRequestLine[]
  /** The reminders that came during the turn or after it, in log order. */
  reminders: ReminderLine[]
  /**
   * What the turn did to reminders and automations, in log order. Each one
   * shows as a card in the place of its step, so `steps` leaves that out. A
   * call that failed has no entry, and its step stays.
   */
  receipts: AutomationReceipt[]
  /**
   * What each answered card of the turn left, at the place of its answer
   * (spec 5.4). An open card has none: it shows as a card.
   */
  answers: ThreadAnswer[]
  /**
   * The line of a turn that a restart of the runner cut (spec 5.9), in
   * place of the answer. Null for any other turn.
   */
  cut: CutLine | null
  /**
   * The line of a turn that failed (spec 5.8), at its end: what failed, in
   * the words of the runner. Null for a turn that did not fail, and for a
   * cut turn, whose cut line says it.
   */
  failed: FailedLine | null
  /**
   * The `step.end` entry of each step of the turn, by step: a text or a
   * thought finds its stored text here in one lookup, not in a scan of the
   * log.
   */
  stepEnds: ReadonlyMap<number, ThreadEntry>
  /** The step of `answer`. Null with no answer. */
  answerStep: number | null
}

export type ThreadTurnsInput = {
  /**
   * The log. With `before` (a tail, thread protocol 5.13), a turn whose
   * start the log does not hold yet stays out until its page loads.
   */
  log: Pick<ThreadLog, "entries" | "turns" | "state"> &
    Partial<Pick<ThreadLog, "before">>
  /** The time now, on the clock of the runner. */
  now: number
  /** Formats a reset time at `now`. Unset: `resetLabel`, in the local zone. */
  clock?: (ms: number, now: number) => string
  /**
   * The folder of the place from the summary of the thread, for a tail that
   * holds no `thread.start` yet: the paths of a step stay the same when the
   * last page lands.
   */
  placeFolder?: string | null
  /**
   * The last `seq` that a branch copied, from the summary, for a tail that
   * holds no `thread.start` yet.
   */
  copied?: number
}

const emptyRun: RunView["steps"] = []

function isUserMessage(event: SessionEvent): event is UserMessageEvent {
  return event.type === "user.message"
}

/** Whether a step is a call that sends a message to a thread. */
export function isThreadSend(step: StreamStep): boolean {
  return step.kind === "tool" && toolNameOf(step.toolName) === "thread.send"
}

/** A list of strings, or none. */
function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : []
}

/** The child id in the JSON of a `thread.start` result, or null. */
function startedThread(output: string | null): string | null {
  if (output === null) return null
  try {
    const value: unknown = JSON.parse(output)
    if (typeof value !== "object" || value === null) return null
    const thread = (value as Record<string, unknown>)["thread"]
    return typeof thread === "string" && thread !== "" ? thread : null
  } catch {
    return null
  }
}

/** The child card or the wait line of a step, or null. */
function childStepOf(step: StreamStep): ChildStep | null {
  if (step.kind !== "tool") return null
  const name = toolNameOf(step.toolName)
  const input = step.input ?? {}
  if (name === "thread.start") {
    const title = input["title"]
    return {
      kind: "start",
      title: typeof title === "string" ? title : "",
      thread: step.isError ? null : startedThread(step.output),
      failed: step.isError,
    }
  }
  if (name === "thread.wait") {
    return { kind: "wait", threads: strings(input["threads"]) }
  }
  return null
}

function field(event: SessionEvent, name: string): unknown {
  return (event as Record<string, unknown>)[name]
}

/**
 * The waits of a turn for the owner: from each `approval` to the
 * `approval.update` that answers it, and from each `question` to its
 * `question.update`. The runner holds the call while it
 * waits and writes no deferred result, so the run view has none of these.
 */
function approvalWaits(entries: readonly ThreadEntry[]): Wait[] {
  const waits: Wait[] = []
  const open = new Map<string, Wait>()
  for (const { event, at } of entries) {
    const id = field(event, "id")
    if (typeof id !== "string" || at === null) continue
    if (event.type === "approval" || event.type === "question") {
      const wait = { from: at, to: null }
      open.set(id, wait)
      waits.push(wait)
    } else if (
      event.type === "approval.update" ||
      event.type === "question.update"
    ) {
      const wait = open.get(id)
      if (wait !== undefined && field(event, "state") !== "pending") {
        wait.to = at
        open.delete(id)
      }
    }
  }
  return waits
}

/** The verb of a step: what the row says first. */
function verbOf(step: StreamStep, folder: string | null): string {
  if (step.kind === "thinking") return "Thought"
  if (step.kind === "text") return "Said"
  return callVerb(step, folder)
}

/**
 * The verb of a call. The row of a thread reads it too (./latest-line), so a
 * call has one name in the list and in the thread.
 */
export function callVerb(step: CalledTool, folder: string | null): string {
  const name = step.toolName
  if (name === null) return "Call"
  return (
    kindVerb(classifyCall(step, folder).kind) ??
    toolVerb(name) ??
    toolWords(name)
  )
}

/** The verb of what a call does. Null: the name of the tool says it. */
const KIND_VERBS: Readonly<Record<CallKind, string | null>> = {
  read: "Read",
  search: "Search",
  list: "List",
  edit: "Edit",
  delete: "Delete",
  run: "Run",
  task: "Plan",
  skill: "Skill",
  other: null,
}

/** The verb of a kind, or null for a kind with none or one not known. */
export function kindVerb(kind: string): string | null {
  return Object.hasOwn(KIND_VERBS, kind) ? KIND_VERBS[kind as CallKind] : null
}

function argumentOf(step: StreamStep, folder: string | null): string {
  if (step.kind !== "tool") return firstLine(step.text)
  const child = childStepOf(step)
  if (child?.kind === "start") return child.title
  if (child?.kind === "wait") {
    return child.threads.length === 1
      ? "1 child thread"
      : `${child.threads.length} child threads`
  }
  return calledArgument(step, folder)
}

/** What a call acts on, with each path as the folder of the thread has it. */
function calledArgument(call: CalledTool, folder: string | null): string {
  const changed = changedPaths(call.toolName, call.input)
  if (changed.length > 0) {
    return pathWords(changed.map((path) => shortPath(path, folder)))
  }
  const argument = callArgument(call)
  const { paths } = classifyCall(call, folder)
  const path = paths[0]
  return path !== undefined && argument === path
    ? shortPath(path, folder)
    : argument
}

function stepEnd(step: StreamStep): number | null {
  if (step.startedAt !== null && step.durationMs !== null) {
    return step.startedAt + step.durationMs
  }
  return step.resultAt
}

/**
 * The steps of a turn that ended, where an open step is a stopped one. The
 * runner drops each event of the driver after a stop, so the end of the step
 * never comes, and its command would say "running" for good. Its time ends
 * at `end`.
 */
function stopOpenSteps(steps: RunView["steps"], end: number): RunView["steps"] {
  if (steps.every((s) => s.status !== "running")) return steps
  return steps.map((s) =>
    s.status === "running"
      ? {
          ...s,
          status: "stopped" as const,
          durationMs:
            s.durationMs ??
            (s.startedAt === null ? null : Math.max(0, end - s.startedAt)),
        }
      : s,
  )
}

type StepLabel = Pick<ThreadStep, "verb" | "argument" | "child"> & {
  folder: string | null
}

/**
 * The words of each step, by step object. A step changes by a new object,
 * so a turn that folds again reads the words of each step that did not
 * change, and parses no command twice.
 */
const stepLabels = new WeakMap<StreamStep, StepLabel>()

function stepLabel(step: StreamStep, folder: string | null): StepLabel {
  const kept = stepLabels.get(step)
  if (kept !== undefined && kept.folder === folder) return kept
  const label = {
    folder,
    verb: verbOf(step, folder),
    argument: argumentOf(step, folder),
    child: childStepOf(step),
  }
  stepLabels.set(step, label)
  return label
}

function threadStep(
  step: StreamStep,
  folder: string | null,
  waits: readonly Wait[],
  /** Where an open step ends: now while the turn runs, else its end. */
  end: number,
): ThreadStep {
  const from = step.openedAt ?? step.startedAt
  const to = step.status === "running" ? end : stepEnd(step)
  const { verb, argument, child } = stepLabel(step, folder)
  // A call that waited for another one did not run in that time.
  const { inputAt, beganAt = null } = step
  const held =
    inputAt === null || beganAt === null ? 0 : activeMs(inputAt, beganAt, waits)
  return {
    step,
    verb,
    argument,
    ms:
      from === null || to === null
        ? 0
        : Math.max(0, activeMs(from, to, waits) - held),
    child,
  }
}

const NO_SUBAGENTS: ReturnType<typeof threadSubagents> = {
  subagents: [],
  shown: new Set(),
  waited: false,
  hasTask: () => false,
}

/** `liveStepOf` while a text with a word streams: it takes the row's place. */
const TEXT = "text"

/**
 * The live row of a running turn, with the time of its own step from the
 * start of the step: the header has the time of the turn. A call shows
 * its verb and argument. A thinking step that streams says "Thinking".
 * Nothing else says "Thinking": not the wait from the start to the first
 * step, not a gap between two steps, and not a call that writes its input,
 * so the word never shows only to go away (the owner's pick). The verb and
 * the argument of a call come from its input, which the Claude driver
 * streams after the call opens: 444ms to 6.9s in a stored run. The Codex
 * TUI draws a command only with its begin event, which carries the
 * command. A call that runs with its input comes before a newer call with
 * none, and a call that began comes before a newer one that waits for its
 * turn: Claude Code runs the commands of one message one by one. A text that streams has no row: the text takes its place, and the
 * row stays until its first word, so the two swap in one frame.
 */
function liveStepOf(
  steps: readonly StreamStep[],
  folder: string | null,
  waits: readonly Wait[],
  now: number,
): LiveRow | typeof TEXT | null {
  const calls = steps.filter(
    (s) => s.kind === "tool" && s.status === "running" && s.input !== null,
  )
  const call = calls.findLast((s) => s.beganAt !== undefined) ?? calls.at(-1)
  if (call !== undefined) {
    const { verb, argument, ms } = threadStep(call, folder, waits, now)
    return { key: `step:${call.step}`, step: call.step, verb, argument, ms }
  }
  const open = steps.findLast((s) => s.status === "running")
  if (open?.kind === "thinking") {
    const { ms } = threadStep(open, folder, waits, now)
    return {
      key: "thinking",
      step: open.step,
      verb: "Thinking",
      argument: "",
      ms,
    }
  }
  if (open?.kind === "text" && open.text.trim() !== "") return TEXT
  return null
}

/** The key of the newest call that runs with no input yet, or null. */
function liveOpeningOf(steps: readonly StreamStep[]): string | null {
  const waiting = steps.findLast(
    (s) => s.kind === "tool" && s.status === "running" && s.input === null,
  )
  return waiting === undefined ? null : `step:${waiting.step}`
}

/** The first paragraph of a text, and the rest. */
export function splitAnswer(text: string): { lead: string; body: string } {
  const trimmed = text.trim()
  const cut = /\n[ \t]*\n/.exec(trimmed)
  if (cut === null) return { lead: trimmed, body: "" }
  return {
    lead: trimmed.slice(0, cut.index).trim(),
    body: trimmed.slice(cut.index + cut[0].length).trim(),
  }
}

/** "You hit the 5h limit." A row of a list says it too. */
export function limitHit(window: string | null): string {
  const name = limitWindowName(window)
  return name === null ? "You hit a usage limit." : `You hit the ${name} limit.`
}

/**
 * The limit line of a turn that a usage limit stopped: the last
 * `rate_limit.sample` with the status `rejected` before its `result`, from
 * the fold of the turn.
 */
function limitLine(
  end: TurnFold,
  reset: (ms: number) => string,
  at: number | null,
): ThreadLine | null {
  const sample = end.limit
  if (end.result === null || sample === null) return null
  const when =
    sample.resetsAt === null
      ? ""
      : ` It resets ${reset(sample.resetsAt * 1000)}.`
  return { kind: "limit", text: `${limitHit(sample.window)}${when}`, at }
}

/**
 * The fold of a turn at `now`: a limit holds until its reset time (spec
 * 5.3). After it, "It resets" is false, so the turn reads as if no limit
 * came: it ends with its own line, as the owner label does (spec 5.8).
 */
function foldAt(fold: TurnFold, now: number): TurnFold {
  return fold.limit === null || limitHolds(fold.limit, now)
    ? fold
    : { ...fold, limit: null }
}

/** The line of a turn that the owner stopped. A row of a list says it too. */
export const STOPPED_TURN = "You stopped this turn."

/**
 * "You stopped this turn." after a `run.cancel`. Its `cause` decides
 * (protocol spec 5.19): `stop` shows the line, and `send_now` shows none,
 * because the next turn shows, even when the runner refused its message.
 * With no `cause` (the log of an older runner) or one that this reader does
 * not know, the next entry decides: a `user.message` with no `queuedId`
 * right after it is "Send now", which cuts the turn and sends the message
 * (thread screens spec 5.3).
 */
function stoppedLine(
  turn: readonly ThreadEntry[],
  all: readonly ThreadEntry[],
  notices: readonly ThreadNotice[],
): ThreadLine | null {
  const cancel = turn.find((e) => e.event.type === "run.cancel")
  if (cancel === undefined) return null
  const parsed = runCancelEventSchema.safeParse(cancel.event)
  const cause = parsed.success ? causeOf(parsed.data) : null
  if (cause === "send_now") return null
  const next = entryAfter(all, cancel.seq)?.event
  if (
    cause !== "stop" &&
    next !== undefined &&
    isUserMessage(next) &&
    (next.queuedId === undefined || next.queuedId === "")
  ) {
    return null
  }
  // A turn of the watch is the fix of a failed check (spec 5.9).
  const fix = notices.find((notice) => notice.from.kind === "watch")?.from
  if (fix?.kind === "watch") {
    return {
      kind: "stopped",
      text: `You stopped the fix of #${fix.number}.`,
      at: cancel.at,
    }
  }
  return { kind: "stopped", text: STOPPED_TURN, at: cancel.at }
}

/** The lines of a refusal of the model proxy and of a failed restart. */
function refusalLines(entries: readonly ThreadEntry[]): ThreadLine[] {
  return entries.flatMap(({ event, at }): ThreadLine[] => {
    if ((event.type as string) === "restart.failed") {
      const parsed = restartFailedEventSchema.safeParse(event)
      const reason = parsed.success ? parsed.data.reason : undefined
      const foot = "It stays stopped until the runner starts again."
      return [
        {
          kind: "restartFailed",
          at,
          ...(reason === undefined
            ? { text: `Failed to restart this thread. ${foot}` }
            : {
                text: "Failed to restart this thread",
                detail: { kind: "text", text: reason, foot },
              }),
        },
      ]
    }
    if (event.type !== "model.refusal") return []
    // The message of the proxy is a sentence of its own ("The spend cap
    // of this run is used up."), so it follows a full stop, not a colon.
    const message = String(field(event, "message") ?? "")
      .trim()
      .replace(/\.+$/, "")
    const head = "The model proxy refused a request."
    return [
      {
        kind: "refusal" as const,
        text: message === "" ? head : `${head} ${message}.`,
        at,
      },
    ]
  })
}

/** The last answer of an approval: its state, and the option it chose. */
type ApprovalAnswer = {
  /** The place of the first answer: `not_used` can follow it. */
  seq: number
  state: string
  option: string | null
  /** What the owner wrote with the answer. */
  note: string | null
  at: number | null
}

/**
 * The last answer of each approval id. The update of an answer can come
 * with no turn, so the updates come from the whole log, read once per call.
 */
function approvalStates(
  all: readonly ThreadEntry[],
): Map<string, ApprovalAnswer> {
  const updates = new Map<string, ApprovalAnswer>()
  for (const { event, seq, at } of all) {
    if (!isApprovalUpdateEvent(event)) continue
    const option = field(event, "option")
    const note = field(event, "note")
    updates.set(event.id, {
      seq: updates.get(event.id)?.seq ?? seq,
      state: event.state,
      option: typeof option === "string" ? option : null,
      note: typeof note === "string" && note.trim() !== "" ? note.trim() : null,
      at,
    })
  }
  return updates
}

/**
 * The label of the option that the answer chose, when the option is a
 * lasting grant of the same way as the state: `allow_always` for an
 * approve, `reject_always` for a deny. Null for a once-answer, a plain
 * answer, or an id that the approval does not list (spec 5.2).
 */
function lastingLabel(
  event: ApprovalEvent,
  answer: ApprovalAnswer,
): string | null {
  const option = event.options?.find((o) => o.id === answer.option)
  if (option === undefined) return null
  const kind = answer.state === "denied" ? "reject_always" : "allow_always"
  return option.kind === kind ? option.label : null
}

/**
 * What the owner answered: "run the database migration". The words of the
 * agent come first, then the question of the card, then the row of the call.
 */
function askedStep(
  event: ApprovalEvent,
  step: StreamStep | undefined,
  folder: string | null,
): string {
  const words = askedWords(event)
  if (words !== null) return afterVerb(words)
  // The step is of the command that runs, and the card is of its input.
  const bare = bareAskOf(event.toolName, event.input)
  const asked = bare === null ? null : bareAskWords(bare)
  if (asked !== null) return asked.words
  if (step === undefined) return askedInput(event, folder)
  const { verb, argument } = stepLabel(step, folder)
  return askedCall(event.toolName, verb, argument)
}

/**
 * What the owner answered for a call with no step in the thread: the call of
 * a sub-agent of Codex, whose card alone holds it.
 */
function askedInput(
  { toolName, input: held }: ApprovalEvent,
  folder: string | null,
): string {
  const input = held ?? null
  const call = { toolName, input }
  return askedCall(
    toolName,
    callVerb(call, folder),
    calledArgument(call, folder),
  )
}

/** A call in the line of its answer: "delete rm -rf build". */
export function askedCall(
  tool: string,
  verb: string,
  argument: string,
): string {
  if (tool === PERMISSIONS_TOOL) return askWords(tool).does
  return argument === "" ? afterVerb(verb) : `${afterVerb(verb)} ${argument}`
}

/**
 * The start of the line of an answered approval. The row of a thread reads it
 * too (./latest-line). Null for a state that this app does not know.
 */
export function answerHead(state: string): string | null {
  switch (state) {
    case "approved":
    case "not_used":
      return "Approved"
    case "denied":
      return "Denied"
    case "cancelled":
      return "Closed before you answered"
    default:
      return null
  }
}

/** The line of a plan that the owner did not build yet: it was no refusal. */
export const KEPT_PLANNING = "Kept planning"

/** The line of each answered approval, closed question and runner line of a turn. */
function answerLines(
  turn: readonly ThreadEntry[],
  updates: ReadonlyMap<string, ApprovalAnswer>,
  questions: ReadonlyMap<string, QuestionCard>,
  /** The place of the first update of each question. */
  questionEnds: ReadonlyMap<unknown, number>,
  /** The ids of the questions that an earlier turn showed. */
  shown: Set<string>,
  /** The call of this tool use id, or undefined for a call with no step. */
  callOf: (toolUseId: string) => StreamStep | undefined,
  folder: string | null,
): Pick<ThreadAnswer, "place" | "row">[] {
  return turn.flatMap(({ event, seq, at }) => {
    if (event.type === "question") {
      const id = field(event, "id")
      const card = typeof id === "string" ? questions.get(id) : undefined
      // Only the first entry of an id: a repeat of it opens nothing.
      if (card === undefined || shown.has(card.event.id)) return []
      shown.add(card.event.id)
      const closed = closedQuestionOf(card)
      if (closed === null) return []
      const row = closed.kind === "question" ? closed : { ...closed, at }
      return [{ place: questionEnds.get(card.event.id) ?? seq, row }]
    }
    // The runner denied it with no card, so the row says all there is.
    if (event.type === "approval.refused") {
      const title = String(field(event, "title") ?? "")
      const reason = String(field(event, "reason") ?? "")
      const text = `Denied: ${title} · ${reason}`
      return [{ place: seq, row: { kind: "denied" as const, text, at } }]
    }
    // A line that the runner wrote is stored as a call that failed.
    if (
      event.type === "tool.result" &&
      isRunnerLineId(String(field(event, "toolUseId") ?? ""))
    ) {
      const text = String(field(event, "output") ?? "")
      return [{ place: seq, row: { kind: "runnerLine" as const, text, at } }]
    }
    if (!isApprovalEvent(event)) return []
    const answer = updates.get(event.id)
    if (answer === undefined) return []
    const step = callOf(event.toolUseId)
    const asked = askedStep(event, step, folder)
    // A lasting grant names its option, whose label gives the scope ("for
    // this session", "always"), as Codex CLI says "every time this session"
    // after its session grant.
    const label = lastingLabel(event, answer)
    const lasting = label === null ? "" : ` with “${label}”`
    const head = answerHead(answer.state)
    if (head === null) return []
    const kept = answer.state === "denied" && event.toolName === EXIT_PLAN_TOOL
    const line = (
      kind: ThreadLine["kind"],
      ...facts: (string | null)[]
    ): Pick<ThreadAnswer, "place" | "row">[] => {
      const foot = [
        answer.note === null ? null : `Your note: ${answer.note}`,
        ...facts,
      ]
        .filter((fact) => fact !== null)
        .join(" · ")
      const effect = (event.effect ?? "").trim()
      const detail: LineDetail | null =
        step !== undefined && (step.input !== null || step.output !== null)
          ? { kind: "call", step, foot }
          : effect !== "" || foot !== ""
            ? { kind: "text", text: effect, foot }
            : null
      return [
        {
          place: answer.seq,
          row: {
            kind,
            text: kept ? KEPT_PLANNING : `${head}${lasting}: ${asked}`,
            at: answer.at,
            ...(detail === null ? {} : { detail }),
          },
        },
      ]
    }
    switch (answer.state) {
      case "approved":
        return line("approved")
      case "not_used":
        return line("approved", "The agent did not use it")
      case "denied":
        return kept ? line("unanswered") : line("denied", "Never ran")
      case "cancelled":
        return line("unanswered", "Never ran")
      default:
        return []
    }
  })
}

/**
 * An approval of the turn has no answer yet, or a question of it waits.
 * The update of either can come with no turn, so the states come from the
 * whole log.
 */
function waitsForOwner(
  turn: readonly ThreadEntry[],
  updates: ReadonlyMap<string, ApprovalAnswer>,
  questions: ReadonlyMap<string, QuestionCard>,
): boolean {
  return turn.some(({ event }) => {
    if (isApprovalEvent(event)) return !updates.has(event.id)
    if (event.type !== "question") return false
    const id = field(event, "id")
    return typeof id === "string" && questions.get(id)?.state === "pending"
  })
}

/** The tool use ids of the calls of the turn whose approval waits. */
function pendingApprovalCalls(
  turn: readonly ThreadEntry[],
  updates: ReadonlyMap<string, ApprovalAnswer>,
): Set<string> {
  return new Set(
    turn.flatMap(({ event }) =>
      isApprovalEvent(event) && !updates.has(event.id) ? [event.toolUseId] : [],
    ),
  )
}

/** The question texts of each question of the turn that waits. */
function openQuestionTexts(
  turn: readonly ThreadEntry[],
  questions: ReadonlyMap<string, QuestionCard>,
): string[] {
  return turn.flatMap(({ event }) => {
    if (event.type !== "question") return []
    const id = field(event, "id")
    const card = typeof id === "string" ? questions.get(id) : undefined
    if (card?.state !== "pending") return []
    return card.event.questions.map((item) => item.question)
  })
}

/**
 * The text only says a question of the card again: it holds the question
 * and at most 40 more characters. A question under 12 characters is too
 * short to tell, so it hides no text.
 */
function repeatsQuestion(text: string, questions: readonly string[]): boolean {
  const said = plain(text)
  return questions.some((question) => {
    const asked = plain(question)
    return (
      asked.length >= 12 &&
      said.includes(asked) &&
      said.length - asked.length <= 40
    )
  })
}

/** A text in lower case, with no markdown marks and one space for each gap. */
function plain(text: string): string {
  return text
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
}

/** The row of a `pr.link` entry, or null for an entry that does not parse. */
function pullRequestLineOf(event: SessionEvent): PullRequestLine | null {
  if ((event.type as string) !== "pr.link") return null
  const parsed = prLinkEventSchema.safeParse(event)
  if (!parsed.success) return null
  const link: PrLinkEvent = parsed.data
  return {
    how: link.by === "open" ? "opened" : "linked",
    repository: link.repository,
    number: link.number,
    title: link.title,
    url: httpsUrl(link.url),
  }
}

/**
 * The url as is when it is an https link, or null. A runner writes the url
 * from GitHub, but the log is data, and a `javascript:` link must not be
 * clickable.
 */
function httpsUrl(url: string): string | null {
  try {
    return new URL(url).protocol === "https:" ? url : null
  } catch {
    return null
  }
}

/** A line that comes later than this after its due time shows both times. */
const REMINDER_LATE_MS = 60_000

/** The line of a `reminder` entry, or null for an entry that does not parse. */
function reminderLineOf({ seq, at, event }: ThreadEntry): ReminderLine | null {
  if ((event.type as string) !== "reminder") return null
  const parsed = reminderEventSchema.safeParse(event)
  if (!parsed.success) return null
  const { text, dueAt } = parsed.data
  const late = at !== null && at - dueAt > REMINDER_LATE_MS
  return { seq, text, dueAt, shownAt: late ? at : null }
}

/**
 * The id of the group of the reminders before the first turn of a log. It is
 * no turn: it never runs, and it shows only its lines.
 */
const NO_TURN = "no-turn"

/** The entries of each turn, in the order of the first entry of each. */
function byTurn(entries: readonly ThreadEntry[]): Map<string, ThreadEntry[]> {
  const turns = new Map<string, ThreadEntry[]>()
  let last: string | null = null
  for (const entry of entries) {
    // A watch event between turns shows in the turn before it.
    const type = entry.event.type as string
    const turn: string | null =
      entry.turn ??
      (type === "pr.link" ||
      type === "pr.merge.cancelled" ||
      type === "restart.failed" ||
      type === "task.ended" ||
      type === "task.stopped" ||
      type === "tasks.ended"
        ? last
        : type === "reminder"
          ? (last ?? NO_TURN)
          : null)
    if (turn === null) continue
    if (turn !== NO_TURN) last = turn
    const own = turns.get(turn)
    if (own === undefined) turns.set(turn, [entry])
    else own.push(entry)
  }
  return turns
}

/**
 * The entry is a turn start (thread protocol 5.13): the `user.message` of a
 * turn, or the `run.start` of a resumed turn. A tail can hold the late
 * `result` of a stopped turn whose start is before the gap.
 */
function startsTurn(entry: ThreadEntry | undefined): boolean {
  const type = entry?.event.type
  return type === "user.message" || type === "run.start"
}

/** The `run.start` of a turn that the agent started at the end of a task. */
function isTaskStart(event: { type: string }): boolean {
  return event.type === "run.start" && field(event, "origin") === "task"
}

/** The `run.start` of a turn that opened for the card of a sub-agent. */
function isCardStart(event: { type: string }): boolean {
  return event.type === "run.start" && field(event, "origin") === "approval"
}

/** The turn opened only for the card of a sub-agent, and ended silently. */
function isSilentTurn(entries: readonly ThreadEntry[]): boolean {
  const start = entries.find(({ event }) => event.type === "run.start")
  if (start === undefined || !isCardStart(start.event)) return false
  return silentTurns(entries as readonly Entry[]).size > 0
}

export { descriptionOf }

/** A name of a task or a step as one line. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

/**
 * The text after "Finished: ": a sentence starts with a small letter there.
 * A first word with another capital or a digit (`API`, `README.md`) stays.
 */
export function afterVerb(text: string): string {
  const line = oneLine(text)
  return /^[A-Z][a-z]+(?:\s|$)/.test(line)
    ? line.slice(0, 1).toLowerCase() + line.slice(1)
    : line
}

/** The title of a subagent of an earlier turn, from the end of its task. */
function taskTitle(
  entries: readonly ThreadEntry[],
  task: string,
): string | null {
  for (const { event } of entries) {
    if ((event.type as string) !== "task.ended") continue
    const { data } = taskEndedEventSchema.safeParse(event)
    if (data?.task === task) return oneLine(data.description) || null
  }
  return null
}

/** The name of a task in its row. A task with no words shows its command. */
function taskName({
  description,
  command,
}: Pick<TaskEndedEvent, "description" | "command">): string {
  const name = oneLine(description)
  if (name === "") return oneLine(command ?? "") || "a background task"
  return name === oneLine(command ?? "") ? name : afterVerb(name)
}

/**
 * The turn answers a task, and the row of that task is the last thing that
 * the turn before shows. The answer goes close under the row.
 */
export function answersRowAbove(
  turn: ThreadTurn,
  before: ThreadTurn | undefined,
): boolean {
  if (turn.origin !== "task" || turn.marker || turn.messages.length > 0) {
    return false
  }
  const kind = before?.lines.at(-1)?.kind
  return (
    (kind === "taskDone" || kind === "taskFailed") &&
    before?.failed === null &&
    before.reminders.length === 0
  )
}

/** "25m 40s", or null for a task with no time. */
function taskTime({ durationMs }: Pick<TaskEndedEvent, "durationMs">) {
  return durationMs == null || durationMs < 500
    ? null
    : formatDuration(durationMs / 1000)
}

/** The most characters of a name that a row shows in full, on more lines. */
const LONG_NAME = 80

/**
 * A row with nothing to open shows all its words. A long command would fill
 * the thread there, so the row stays on one line and opens it.
 */
function longName(
  { description }: Pick<TaskEndedEvent, "description">,
  name: string,
): Pick<ThreadLine, "detail"> {
  return name.length <= LONG_NAME
    ? {}
    : { detail: { kind: "text", text: description.trim(), foot: "" } }
}

/** What the row of a task opens, or null when the entry holds no more. */
function taskDetail(
  event: TaskEndedEvent | TaskStoppedEvent,
  end: TerminalView["end"],
  foot: string,
): LineDetail | null {
  const { command = null, output = null } = event
  if (command !== null) {
    return {
      kind: "terminal",
      foot,
      view: {
        command,
        end,
        head: (output ?? "").replace(/\n+$/, ""),
        tail: null,
        cut:
          output === null
            ? { at: "all" }
            : event.outputCut === true
              ? { at: "start" }
              : null,
        text: output ?? "",
      },
    }
  }
  const text = (output ?? "").trim()
  return text === "" && foot === "" ? null : { kind: "text", text, foot }
}

/** "Finished: run the full import": the line of a `task.ended` entry. */
function taskEndLine({ event, at }: ThreadEntry): ThreadLine | null {
  const parsed = taskEndedEventSchema.safeParse(event)
  if (!parsed.success) return null
  const { exitCode, status } = parsed.data
  const time = taskTime(parsed.data)
  const detail = taskDetail(
    parsed.data,
    exitCode === null ? { kind: "unknown" } : { kind: "exit", code: exitCode },
    time === null ? "" : `Ran for ${time}`,
  )
  const failed = status === "failed"
  return {
    kind: failed ? "taskFailed" : "taskDone",
    text: `${failed ? "Failed" : "Finished"}: ${taskName(parsed.data)}`,
    at,
    ...(detail === null ? {} : { detail }),
  }
}

/** "Stopped: start the dev server": the line of a `task.stopped` entry. */
function taskStopLine({ event, at }: ThreadEntry): ThreadLine | null {
  const parsed = taskStoppedEventSchema.safeParse(event)
  if (!parsed.success) return null
  const time = taskTime(parsed.data)
  const detail = taskDetail(
    parsed.data,
    { kind: "stopped" },
    time === null ? "" : `You stopped it after ${time}`,
  )
  const name = taskName(parsed.data)
  return {
    kind: "taskStop",
    text: `Stopped: ${name}`,
    at,
    ...(detail === null ? longName(parsed.data, name) : { detail }),
  }
}

const OPTION_WORDS: Readonly<Record<string, string>> = {
  model: "model",
  mode: "mode",
  effort: "effort",
}

/** Why a new process ended the tasks: "to change the model". */
function tasksEndedWhy(event: TasksEndedEvent): string {
  switch (event.reason) {
    case "option": {
      const words = (event.options ?? []).flatMap((option) => {
        const word = OPTION_WORDS[option]
        return word === undefined ? [] : [word]
      })
      if (words.length === 0) return "to change an option"
      const named =
        words.length === 1
          ? words[0]
          : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`
      return `to change the ${named}`
    }
    case "refused":
      return "because the agent refused an option change"
    case "folder":
      return "because a link took the place of the folder of the copies"
    case "trust":
      return "because you took back the trust of the folder"
    case "resume":
      return "to resume another session"
    case "session":
      return "to start a fresh session"
    default:
      return "to start a new agent process"
  }
}

/**
 * "Ended 5 background tasks to change the model": the line of a
 * `tasks.ended` entry (thread screens issue 13). It opens the names of the
 * tasks. One task has its name in the line.
 */
function tasksEndedLine({ event, at }: ThreadEntry): ThreadLine | null {
  const parsed = tasksEndedEventSchema.safeParse(event)
  if (!parsed.success) return null
  const { tasks } = parsed.data
  const [first] = tasks
  if (first === undefined) return null
  const why = tasksEndedWhy(parsed.data)
  if (tasks.length === 1) {
    const name = taskName(first)
    return {
      kind: "taskEnd",
      text: `Ended ${why}: ${name}`,
      at,
      ...longName(first, name),
    }
  }
  return {
    kind: "taskEnd",
    text: `Ended ${tasks.length} background tasks ${why}`,
    at,
    detail: {
      kind: "list",
      items: tasks.map((task) => oneLine(task.description) || "A task"),
    },
  }
}

/** The line of a "merge when green" mark that a push cleared. */
function mergeCancelledLine(
  { event, at }: ThreadEntry,
  log: readonly ThreadEntry[],
): ThreadLine | null {
  const parsed = prMergeCancelledEventSchema.safeParse(event)
  if (!parsed.success) return null
  const { number } = parsed.data
  const url = log.reduce<string | null>((found, entry) => {
    const link = pullRequestLineOf(entry.event)
    return link?.number === number ? link.url : found
  }, null)
  return {
    kind: "mergeCancelled",
    text: `Cancelled merge when green for #${number}. A new commit was pushed.`,
    at,
    ...(url === null ? {} : { link: { text: `#${number}`, url } }),
  }
}

/** The event ends its turn: a stop, or a result that the runner did not defer. */
function endsTurn(event: { type: string }): boolean {
  return (
    event.type === "run.cancel" ||
    (event.type === "result" && field(event, "status") !== "deferred")
  )
}

/**
 * When a restart of the runner cut the turn, or null for a turn that none
 * cut: the time of the stop, or else of the last work of the turn.
 */
function restartCutAt(entries: readonly ThreadEntry[]): number | null {
  const lastWork =
    entries.findLast((entry) => entry.at !== null && isCutWork(entry))?.at ??
    null
  for (const { event } of entries) {
    const cutAt = cutEndOf(event, lastWork)
    if (cutAt !== undefined) return cutAt
  }
  return null
}

function isEnded(entries: readonly ThreadEntry[]): boolean {
  return entries.some(({ event }) => endsTurn(event))
}

/**
 * The turn that runs now: the turn of the last `user.message`, or of the
 * last start with no message (of a task, or of the card of a sub-agent),
 * while no stop and no result that was not deferred ended it. Null when none
 * runs. A cut turn can write entries (a cost, an approval update) after the
 * next message, so only a message or such a `run.start` starts a turn. The
 * fake source and the thread panel share this rule.
 */
export function runningTurnOf(
  entries: Iterable<{ turn?: string | null; event: { type: string } }>,
): string | null {
  const ended = new Set<string>()
  let last: string | null = null
  for (const { event, turn } of entries) {
    if (turn === undefined || turn === null) continue
    if (
      event.type === "user.message" ||
      isTaskStart(event) ||
      isCardStart(event)
    ) {
      last = turn
    }
    if (endsTurn(event)) ended.add(turn)
  }
  return last !== null && !ended.has(last) ? last : null
}

/**
 * The turns of the last call of `threadTurns` with this cache, by turn id.
 * A turn whose inputs did not change keeps its object, so a view that
 * draws a turn again only for a new object draws only the turns that
 * changed. Without it, each new entry folds each turn of the log again.
 */
export type ThreadTurnsCache = Map<string, CachedTurn>

type CachedTurn = {
  turn: ThreadTurn
  /** What the turn read, compared one by one with `Object.is`. */
  key: readonly unknown[]
  /** The question ids that the turn added to the shown set. */
  shown: readonly string[]
  /** The turn reads the time now: it runs, or a limit holds. */
  usesNow: boolean
  /** The seq of the first stop of the turn: the entry after it decides its stop line. */
  cancel: number | null
  /** The model calls of the turn, so a fold again builds only the calls that changed. */
  calls: TurnsCache
}

export function createThreadTurnsCache(): ThreadTurnsCache {
  return new Map()
}

function sameKey(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
}

/** The entry after the entry `seq`, in a log in seq order. */
function entryAfter(
  all: readonly ThreadEntry[],
  seq: number,
): ThreadEntry | undefined {
  let low = 0
  let high = all.length
  while (low < high) {
    const mid = (low + high) >> 1
    if ((all[mid]?.seq ?? Number.POSITIVE_INFINITY) <= seq) low = mid + 1
    else high = mid
  }
  const at = low - 1
  return all[at]?.seq === seq ? all[at + 1] : undefined
}

/**
 * The state of the approvals and questions of the whole log, as one value.
 * A turn reads them by id, and the first entry of the log decides which
 * turn shows a question, so a change of either folds each turn again.
 * They change far less often than the entries do.
 */
function sharedKey(
  first: ThreadEntry | undefined,
  updates: ReadonlyMap<string, ApprovalAnswer>,
  questions: ReadonlyMap<string, QuestionCard>,
): string {
  return JSON.stringify([
    first?.seq ?? null,
    [...updates],
    [...questions.values()],
  ])
}

/**
 * The turns of a thread, oldest first. With `cache`, a turn whose entries,
 * run view and shared state did not change since the last call keeps its
 * object (see `ThreadTurnsCache`).
 */
export function threadTurns(
  input: ThreadTurnsInput,
  cache?: ThreadTurnsCache,
): ThreadTurn[] {
  const { log, now } = input
  const clock = input.clock ?? resetLabel
  const state = log.state?.state ?? null
  const working = state === null || state === "running" || state === "waiting"
  // The folder of the place, so a step shows a path from the repository.
  const placeFolder =
    threadStartOf(log.entries)?.place.folder ?? input.placeFolder ?? null
  const updates = approvalStates(log.entries)
  // Another agent can name a tool of its own "Agent".
  const tellsSubagents =
    (threadStartOf(log.entries)?.provider ?? "claude") === "claude"
  // The update of a question can come with no turn too.
  const questions = new Map(
    replayQuestions(log.entries.map((e) => e.event)).map((card) => [
      card.event.id,
      card,
    ]),
  )
  const questionEnds = new Map<unknown, number>()
  for (const { event, seq } of log.entries) {
    if ((event.type as string) !== "question.update") continue
    const id = field(event, "id")
    if (!questionEnds.has(id)) questionEnds.set(id, seq)
  }
  const shownQuestions = new Set<string>()
  // The AskUserQuestion call of each question: its card shows it, so no
  // step row repeats it.
  const questionCalls = new Set(
    [...questions.values()].map((card) => card.event.toolUseId),
  )
  const queued = log.state?.queued.length ?? 0
  const tail = (log.before ?? null) !== null
  const grouped = [...byTurn(log.entries)].filter(
    ([id, entries]) => !tail || id === NO_TURN || startsTurn(entries[0]),
  )
  // The turn that a retry starts again. A silent turn after it changes
  // nothing about the thread. A turn that a branch copied is of the first
  // thread: the owner went back before a message to write another one, so the
  // turn before it offers no retry here.
  const copied = Math.max(input.copied ?? 0, copiedOf(log.entries))
  const isOld = (own: readonly ThreadEntry[]) =>
    own.every((entry) => isCopied({ copied }, entry))
  const lastIndex = grouped.findLastIndex(
    ([, own]) => !isSilentTurn(own) && !isOld(own),
  )
  const shared =
    cache === undefined ? "" : sharedKey(log.entries[0], updates, questions)
  // A log from before `task.ended` names no task. A tail can hold the turn
  // and not the row of its task, so its first turn shows no marker.
  const markerOf = (entries: readonly ThreadEntry[], index: number) =>
    !(tail && index === 0) &&
    entries.some((e) => isTaskStart(e.event)) &&
    !entries.some((e) => isUserMessage(e.event)) &&
    !(grouped[index - 1]?.[1] ?? []).some(
      (e) => (e.event.type as string) === "task.ended",
    )
  const keyOf = (
    id: string,
    entries: readonly ThreadEntry[],
    index: number,
    cancel: number | null,
    usesNow: boolean,
  ): unknown[] => {
    const isLast = index === lastIndex
    return [
      entries[0],
      entries.at(-1),
      entries.length,
      log.turns.get(id),
      isLast,
      working,
      isLast ? state : null,
      isLast ? queued : null,
      placeFolder,
      clock,
      shared,
      cancel === null ? null : entryAfter(log.entries, cancel),
      usesNow ? now : null,
      markerOf(entries, index),
      isOld(entries),
    ]
  }
  const seen = new Set<string>()
  const turns = grouped.map(([id, entries], index): ThreadTurn => {
    seen.add(id)
    const kept = cache?.get(id)
    if (
      kept !== undefined &&
      sameKey(kept.key, keyOf(id, entries, index, kept.cancel, kept.usesNow))
    ) {
      for (const question of kept.shown) shownQuestions.add(question)
      return kept.turn
    }
    const before = shownQuestions.size
    const calls: TurnsCache | undefined =
      cache === undefined ? undefined : (kept?.calls ?? new Map())
    const { turn, usesNow } = foldTurnOf(id, entries, index, calls)
    if (cache !== undefined) {
      const cancel =
        entries.find((e) => e.event.type === "run.cancel")?.seq ?? null
      cache.set(id, {
        turn,
        key: keyOf(id, entries, index, cancel, usesNow),
        shown: [...shownQuestions].slice(before),
        usesNow,
        cancel,
        calls: calls ?? new Map(),
      })
    }
    return turn
  })
  if (cache !== undefined) {
    for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id)
  }
  return turns

  function foldTurnOf(
    id: string,
    entries: ThreadEntry[],
    index: number,
    callsCache: TurnsCache | undefined,
  ): { turn: ThreadTurn; usesNow: boolean } {
    const view = log.turns.get(id)
    const running = working && id !== NO_TURN && !isEnded(entries)
    const waiting = running && waitsForOwner(entries, updates, questions)
    const waits = [...(view?.waits ?? []), ...approvalWaits(entries)]
    // A stop ends the work at its `run.cancel`. The `result` comes later:
    // after the driver ends, and after the next message for "Send now".
    const stopAt = entries.find((e) => e.event.type === "run.cancel")?.at
    // A stopped turn leaves its call open: its time ends with the stop.
    const cutAt = stopAt ?? restartCutAt(entries)
    const end = running
      ? now
      : (cutAt ??
        entries.findLast((e) => e.at !== null && isTimedWork(e))?.at ??
        now)
    const ran = view?.steps ?? emptyRun
    const placed = placeSteps(running ? ran : stopOpenSteps(ran, end))
    const { subagentOf } = placed
    // A line of the runner is no work of the agent: it stands in view.
    const main = placed.main.filter(
      (s) => s.toolUseId === null || !isRunnerLineId(s.toolUseId),
    )
    const endedAt = running
      ? null
      : (cutAt ??
        entries.findLast((e) => e.event.type === "result")?.at ??
        null)
    // The work of a turn counts from the message that started it, as Claude
    // Code and Codex count from the send. The `run.start` of the agent
    // comes up to about 3s later, while its process starts, so the header
    // and the "Working" line counted 2s behind the thread list.
    const askedAt =
      entries.find((e) => isUserMessage(e.event) && e.at !== null)?.at ?? null
    const ranAt = view?.startedAt ?? null
    const startedAt =
      askedAt !== null && (ranAt === null || askedAt < ranAt) ? askedAt : ranAt
    const calls = buildTurns(
      {
        view: {
          steps: main,
          waits,
          startedAt,
          endedAt: cutAt ?? view?.endedAt ?? endedAt,
        },
        subagentOf,
        live: running,
        now,
        finished: null,
      },
      callsCache,
    )
    // A turn with no step yet has no call to time, but it works from its
    // start: the header and the "Working" line stood at 0s until the first
    // step, about 3s with Claude.
    const workMs =
      calls.length === 0 && running && startedAt !== null
        ? activeMs(startedAt, now, waits)
        : workedMs(
            calls.map((turn) => ({ turn, failedStep: null })),
            now,
            running,
          )
    const folder = placeFolder ?? workFolder(main)
    const cut = cutLineOf(
      entries.map((e) => e.event),
      { last: index === lastIndex, queued },
    )
    // The answer is the last text of the turn, when no call came after it.
    // A cut turn has its line in place of the answer: its last text stays a
    // step of the fold.
    const own = main.filter(
      (s) =>
        !(
          s.kind === "tool" &&
          s.toolUseId !== null &&
          questionCalls.has(s.toolUseId)
        ),
    )
    // While its approval waits, the gated call is no step after the text:
    // the card shows the call, so the text before it shows as for a
    // question. The call stays a step of the fold.
    const gated = waiting
      ? pendingApprovalCalls(entries, updates)
      : new Set<string>()
    const {
      subagents,
      shown: ofSubagents,
      waited,
      hasTask,
    } = running && tellsSubagents
      ? threadSubagents({
          entries,
          steps: ran,
          pending: gated,
          now,
          wordsOf: (step) => stepLabel(step, folder),
          titleOf: (agent) => taskTitle(log.entries, agent),
        })
      : NO_SUBAGENTS
    const works = subagents.some(
      ({ line }) => !["done", "failed", "ended"].includes(line.kind),
    )
    // The rows of the subagents show these steps.
    const mine =
      ofSubagents.size === 0 ? own : own.filter((s) => !ofSubagents.has(s))
    const live =
      running && !waiting ? liveStepOf(mine, folder, waits, now) : null
    const liveOpening = running && !waiting ? liveOpeningOf(mine) : null
    const last = own.findLast(
      (s) =>
        s.kind !== "thinking" &&
        !(s.kind === "tool" && s.toolUseId !== null && gated.has(s.toolUseId)),
    )
    // While a question waits, a text that only says the question again
    // stays in the fold: the card shows the question.
    const repeats =
      waiting &&
      last?.kind === "text" &&
      repeatsQuestion(last.text, openQuestionTexts(entries, questions))
    const answerStep =
      !repeats &&
      cut === null &&
      last?.kind === "text" &&
      last.text.trim() !== ""
        ? last
        : null
    // The texts before the answer stay in view. A text that only says the
    // question of the card again stays in the fold.
    const notes = own.filter(
      (s) =>
        s.kind === "text" &&
        s !== answerStep &&
        s.text.trim() !== "" &&
        !(repeats && s === last),
    )
    const inNotes = new Set(notes)
    const receipts = entries.flatMap((entry) => {
      const receipt = automationReceiptOf(entry)
      return receipt === null ? [] : [receipt]
    })
    const inReceipts = new Set(receipts.map((receipt) => receipt.toolUseId))
    const hasCard = (s: StreamStep) =>
      s.kind === "tool" && s.toolUseId !== null && inReceipts.has(s.toolUseId)
    // A text with no word yet is no step: else a reply of text alone shows
    // a fold for the moment between its start and its first word.
    const shown = own.filter(
      (s) =>
        s !== answerStep &&
        !inNotes.has(s) &&
        !hasCard(s) &&
        !(s.kind === "text" && s.text.trim() === "") &&
        !(s.kind !== "tool" && s.text.trim() === "" && s.status !== "running"),
    )
    const steps = shown.map((s) => threadStep(s, folder, waits, end))
    // The end of the turn, by the fold that the runner sets `failed` with,
    // at the time now.
    const folded = foldTurn(entries.map((e) => e.event))
    const turnEnd = foldAt(folded, now)
    const refusals = refusalLines(entries)
    const limit = limitLine(turnEnd, (ms) => clock(ms, now), endedAt)
    const sent = entries.flatMap(({ event, at, seq }) =>
      isUserMessage(event) && noticeFromOf(event) === null
        ? [{ event, at, seq }]
        : [],
    )
    const notices = entries.flatMap(({ event, at }): ThreadNotice[] => {
      if (!isUserMessage(event)) return []
      const from = noticeFromOf(event)
      return from === null ? [] : [{ from, text: event.text, at }]
    })
    const stopped = turnEnd.cancelled
      ? stoppedLine(entries, log.entries, notices)
      : null
    // The stored text of each step, so a text finds it in one lookup.
    const stepEnds = new Map<number, ThreadEntry>()
    for (const entry of entries) {
      const step = field(entry.event, "step")
      if (entry.event.type === "step.end" && typeof step === "number") {
        stepEnds.set(step, entry)
      }
    }
    // A `tasks.ended` before the end of the turn came with its message: it
    // shows under the message. One after the end shows at the end, as a
    // task turn that could not run ended the live query then.
    const endSeq =
      entries.find(({ event }) => endsTurn(event))?.seq ??
      Number.POSITIVE_INFINITY
    const startLines: ThreadLine[] = []
    const taskLines: ThreadLine[] = []
    for (const entry of entries) {
      const type = entry.event.type as string
      if (type === "task.ended" || type === "task.stopped") {
        // Its row says so while the turn runs. The entry of a stop has no
        // kind, and comes before its row changes, so its id tells it.
        if (
          type === "task.ended"
            ? field(entry.event, "kind") === "agent" && subagents.length > 0
            : hasTask(String(field(entry.event, "task") ?? ""))
        ) {
          continue
        }
        const line =
          type === "task.ended" ? taskEndLine(entry) : taskStopLine(entry)
        if (line !== null) taskLines.push(line)
      } else if (type === "tasks.ended") {
        const line = tasksEndedLine(entry)
        if (line === null) continue
        if (entry.seq < endSeq) startLines.push(line)
        else taskLines.push(line)
      }
    }
    const lines = [
      ...refusals,
      ...taskLines,
      ...entries.map((entry) =>
        (entry.event.type as string) === "pr.merge.cancelled"
          ? mergeCancelledLine(entry, log.entries)
          : null,
      ),
      limit,
      stopped,
    ].filter((line): line is ThreadLine => line !== null)
    // The text of the failed line comes from the newest `result` that the
    // runner did not defer, the newest-result rule of the fold.
    const final = entries.findLast(
      (e) =>
        e.event.type === "result" && field(e.event, "status") !== "deferred",
    )?.event
    const facts = turnEndFacts(turnEnd)
    // A cut turn and a refusal of the proxy say what happened already.
    const failed =
      final === undefined ||
      facts === null ||
      cut !== null ||
      refusals.length > 0
        ? null
        : failedLineOf(
            {
              ...facts,
              errors: field(final, "errors"),
              text: field(final, "text"),
              apiErrorStatus: field(final, "apiErrorStatus"),
            },
            {
              retry:
                index === lastIndex && (state === "idle" || state === "failed"),
            },
          )
    const texts = [...notes, ...(answerStep === null ? [] : [answerStep])]
    const starts = stepStarts(entries)
    const answers = answerLines(
      entries,
      updates,
      questions,
      questionEnds,
      shownQuestions,
      // The call of a subagent is no step of `main`, so look in all steps.
      (toolUseId) => view?.steps.find((s) => s.toolUseId === toolUseId),
      folder,
    ).map((answer) => ({
      ...answer,
      ...placeAfter(starts, texts, answer.place),
    }))
    const turn: ThreadTurn = {
      id,
      origin: entries.some((e) => isTaskStart(e.event)) ? "task" : null,
      startLines,
      steers: steersOf(entries, { texts, running }),
      clears: entries.flatMap(({ event, seq, at }) =>
        (event.type as string) === "context.clear"
          ? [{ place: seq, at, ...placeAfter(starts, texts, seq) }]
          : [],
      ),
      shown: (view?.shown ?? []).map((one) => shownOf(one, texts)),
      marker: markerOf(entries, index),
      messages: sent.map((entry) => entry.event),
      sentAt: sent.map((entry) => entry.at),
      branchAt: sent.map(({ event, seq }) =>
        event.branchable === true ? seq : null,
      ),
      copied: isOld(entries),
      notices,
      calls,
      steps,
      running,
      waiting,
      workMs,
      endedAt,
      // The line says "Working" from the send, so the turn has a live mark
      // before its first step (the streaming survey: 8 of 10 show a word at
      // once). The first step takes the line in place. A turn of text alone
      // has nothing to open: its first word takes the place of the line,
      // and it has no fold once it ends.
      fold:
        steps.length === 0 &&
        // The card took the place of the only step: the time stays.
        !own.some(hasCard) &&
        !(running && answerStep === null && notes.length === 0)
          ? null
          : {
              workMs,
              steps: steps.length,
              // A failed start made no child, so only a start with a child
              // id counts.
              children: steps.filter(
                (step) =>
                  step.child?.kind === "start" && step.child.thread !== null,
              ).length,
              live: running,
            },
      liveStep: live === TEXT ? null : live,
      liveText: live === TEXT,
      liveOpening,
      subagents,
      liveIdle:
        live === null &&
        liveOpening === null &&
        works &&
        (waited || view?.resultEnded === true),
      notes: notes.map((s) => ({ step: s.step, text: s.text })),
      answer:
        answerStep === null
          ? null
          : {
              ...splitAnswer(answerStep.text),
              streaming: running && !waiting,
            },
      lines,
      lineEnds: limit !== null || stopped !== null,
      pullRequests: entries.flatMap(({ event }) => {
        const line = pullRequestLineOf(event)
        return line === null ? [] : [line]
      }),
      reminders: entries.flatMap((entry) => {
        const line = reminderLineOf(entry)
        return line === null ? [] : [line]
      }),
      receipts,
      answers,
      cut,
      failed,
      stepEnds,
      answerStep: answerStep?.step ?? null,
    }
    return {
      turn,
      // A turn reads the time now while it runs, while a limit of it can
      // still reset, and when no entry has a time to end its steps.
      usesNow:
        running ||
        folded.limit !== null ||
        (stopAt === undefined &&
          entries.every((e) => e.at === null || e.turn === null)),
    }
  }
}

/** A shown file after the last text in view before its call. */
function shownOf(
  { file, caption, afterStep }: RunShown,
  texts: readonly StreamStep[],
): ThreadShown {
  const { width = 0, height = 0 }: ShownImageRef = file
  return {
    file,
    size: width > 0 && height > 0 ? { width, height } : null,
    caption,
    afterStep,
    after:
      afterStep === null
        ? null
        : (texts.findLast(({ step }) => step <= afterStep)?.step ?? null),
  }
}

/**
 * The `seq` of the start of each step. Codex takes a message while it still
 * writes a text, and that text stays above the message.
 */
function stepStarts(entries: readonly ThreadEntry[]): Map<number, number> {
  const starts = new Map<number, number>()
  for (const { event, seq } of entries) {
    const step = field(event, "step")
    if (event.type === "step.start" && typeof step === "number") {
      starts.set(step, seq)
    }
  }
  return starts
}

/** The last text and the last step that started before a place in the log. */
function placeAfter(
  starts: ReadonlyMap<number, number>,
  /** The texts in view, in order. */
  texts: readonly StreamStep[],
  place: number,
): { after: number | null; afterStep: number | null } {
  const before = (step: number) =>
    (starts.get(step) ?? Number.POSITIVE_INFINITY) < place
  return {
    after: texts.findLast(({ step }) => before(step))?.step ?? null,
    afterStep: [...starts.keys()].findLast(before) ?? null,
  }
}

/** The steers of a turn, each after the last text before its read. */
function steersOf(
  entries: readonly ThreadEntry[],
  turn: {
    /** The texts in view, in order. */
    texts: readonly StreamStep[]
    running: boolean
  },
): ThreadSteer[] {
  const starts = stepStarts(entries)
  const read = new Map<unknown, number>()
  const gone = new Set<unknown>()
  for (const { event, seq } of entries) {
    const type = event.type as string
    if (type === "steer.read") read.set(field(event, "id"), seq)
    else if (type === "steer.drop" || type === "steer.remove") {
      gone.add(field(event, "id"))
    }
  }
  return entries.flatMap(({ event, seq, at }): ThreadSteer[] => {
    if ((event.type as string) !== "steer") return []
    const parsed = steerEventSchema.safeParse(event)
    if (!parsed.success || gone.has(parsed.data.id)) return []
    const { id, text, attachments, notes, from } = parsed.data
    const waiting = turn.running && !read.has(id)
    const place = waiting ? Number.POSITIVE_INFINITY : (read.get(id) ?? seq)
    const { after, afterStep } = placeAfter(starts, turn.texts, place)
    return [
      {
        id,
        message: {
          type: "user.message",
          text,
          draftId: id,
          ...(attachments === undefined ? {} : { attachments }),
          ...(notes === undefined ? {} : { notes }),
          ...(from === undefined ? {} : { from }),
        },
        at,
        waiting,
        // A text of a waiting turn can have no start in the log yet.
        after: waiting ? (turn.texts.at(-1)?.step ?? null) : after,
        afterStep,
        place,
      },
    ]
  })
}

/**
 * The times when a limit line of a log changes, in ms on the clock of the
 * runner, in order: the view draws again at each one. The line goes at the
 * reset, and its day ("tomorrow at 6:00 PM") changes at midnight.
 */
export function limitChangesOf(entries: readonly ThreadEntry[]): number[] {
  const changes = new Set<number>()
  for (const fold of turnEndsOf(entries).turns.values()) {
    const at = fold.result === null ? null : fold.limit?.resetsAt
    if (at == null) continue
    for (const change of [...resetLabelChanges(at * 1000), at * 1000]) {
      changes.add(change)
    }
  }
  return [...changes].toSorted((a, b) => a - b)
}

/** The `thread.start` of the log: the first entry of a thread. */
export function threadStartOf(
  entries: readonly ThreadEntry[],
): ThreadStartEvent | null {
  for (const { event } of entries) {
    if (event.type !== "thread.start") continue
    const parsed = threadStartEventSchema.safeParse(event)
    return parsed.success ? parsed.data : null
  }
  return null
}

/**
 * The title of a thread: the newest `title` of `thread.start` and
 * `thread.update`. When it is empty, the title of the summary: the runner
 * writes the title of the agent there, and never in the log (spec 5.2). With
 * no summary, the first line of the first message of the owner. As plain text
 * (`plainTitle`). Null when the thread has none of them.
 */
export function threadTitle(
  entries: readonly ThreadEntry[],
  summary?: Pick<ThreadSummary, "title"> | null,
): string | null {
  let title: string | null = null
  for (const { event } of entries) {
    if (event.type !== "thread.start" && event.type !== "thread.update") {
      continue
    }
    const value = field(event, "title")
    if (typeof value === "string") title = plainTitle(value)
  }
  title ??= plainTitle(summary?.title)
  if (title !== null) return title
  const texts = entries.flatMap(({ event }) =>
    isUserMessage(event) ? [event.text] : [],
  )
  const first = texts.find((text) => !isSessionCommand(text)) ?? texts[0]
  return plainTitle(firstLine(first ?? ""))
}

/**
 * The folder of the project of a place: the main checkout of a worktree, else
 * the folder itself. A worktree is no project of its own.
 */
export function projectFolder(
  place: ThreadPlace | undefined,
): string | undefined {
  return place?.worktree?.main ?? place?.folder
}

/**
 * The folder that names the project of a place: the top of its repository, so
 * a thread in a folder below it is no project of its own. A new thread starts
 * in `projectFolder`: the owner may trust only the folder below.
 */
export function projectTop(place: ThreadPlace | undefined): string | undefined {
  return place?.worktree?.main ?? place?.checkout ?? place?.folder
}

/**
 * A place with the name of its project folder, when another project has a
 * folder of the same name: "one/api" (`folderNames`). The list of the app
 * adds it. No source sends it.
 */
export type NamedPlace = ThreadPlace & { name?: string }

/**
 * The repository label of a place: its `repository`, else its `name`, else the
 * last part of the path of its project. A thread that "Choose a folder" started has
 * no repository (spec 5.2 and 5.13). Null when the place names neither.
 */
export function repositoryLabel(place: NamedPlace | undefined): string | null {
  const repository = place?.repository?.trim()
  if (repository !== undefined && repository !== "") return repository
  if (place?.name !== undefined) return place.name
  const parts = (projectTop(place) ?? "").split(/[\\/]/).filter((p) => p !== "")
  return parts.at(-1) ?? null
}

/** The state pill of the top bar (spec 5.2). */
export type ThreadStatus =
  | { kind: "working"; ms: number | null }
  | { kind: "approval" }
  | { kind: "question" }
  /** The session waits for the owner, and the log holds no open card. */
  | { kind: "waiting" }
  | { kind: "done" }
  /** The owner stopped the last turn. */
  | { kind: "stopped" }
  /** A restart of the runner cut the last turn, and it waits for the owner. */
  | { kind: "cut" }
  /** A usage limit stopped the last turn, and it holds. */
  | { kind: "limit" }
  | { kind: "failed" }

/** The tool of a question to the owner. */
const QUESTION_TOOL = "AskUserQuestion"

/** The state pill while a card waits. */
function cardStatus(card: OpenCard): ThreadStatus {
  return card.kind === "question" || card.toolName === QUESTION_TOOL
    ? { kind: "question" }
    : { kind: "approval" }
}

/**
 * The state pill of a thread from its summary in the list, for the top bar
 * before the log of the thread loads: the word of `threadStatus`, with no
 * time, because the summary names no turn. `openCard` is the card that the
 * list knows for the thread. Null for a thread that waits on a card that the
 * list does not know: the word is "Approval" or "Question", but not which.
 * `rest`: how the last turn left the thread (`restOf`).
 */
export function summaryStatus(
  state: SessionState,
  openCard: OpenCard | null,
  rest: TurnRest,
): ThreadStatus | null {
  if (openCard !== null) return cardStatus(openCard)
  switch (state) {
    case "running":
      return { kind: "working", ms: null }
    case "waiting":
      return null
    case "failed":
      return { kind: "failed" }
    case "idle":
      return { kind: rest }
    case "ended":
      return { kind: "done" }
  }
}

/**
 * The state pill: "Approval" or "Question" while a card waits, "Waiting"
 * while the session state is `waiting` with no open card in the log (as the
 * thin row says "Waiting"), "Working" while it is `running`, else "Done",
 * "Stopped", "Cut", "Limit" or "Failed". The live state decides, not the
 * entries: the state can say `running` before the entry of the turn comes, or after its `result`.
 * With no state yet, a turn with no end gives "Working".
 */
export function threadStatus(
  log: Pick<ThreadLog, "entries" | "state">,
  turns: readonly ThreadTurn[],
): ThreadStatus {
  // The same open card as the owner label and the cards (spec 5.4).
  const card = openCardOf(log.entries)
  if (card !== null) return cardStatus(card)
  const state = log.state?.state
  // The runner sends a card entry before the state that waits on it, so a
  // wait with no card here is one whose card the log does not hold.
  if (state === "waiting") return { kind: "waiting" }
  const running = turns.findLast((t) => t.running)
  // With no state yet, the entries are all the view has.
  const working =
    state === undefined ? running !== undefined : state === "running"
  // With no live turn (the state runs before the entry of the turn, or after
  // its `result`), the pill shows no time: a "0s" would be false.
  if (working) return { kind: "working", ms: running?.workMs ?? null }
  if (state === "failed") return { kind: "failed" }
  // After a limit resets, the runner state stays `idle`, and the last turn
  // ends with its failed line or its cut line with Retry (spec 5.8).
  // Grouped once: many silent turns in a row must not each read the whole log.
  const grouped = byTurn(log.entries)
  const last = turns.findLast(({ id }) => !isSilentTurn(grouped.get(id) ?? []))
  // A branch did nothing yet: the end of a copied turn is of its first thread.
  if (last?.copied === true) return { kind: "done" }
  const limited = last?.lines.some((line) => line.kind === "limit") === true
  if (last?.failed != null || (last?.cut?.action === "retry" && !limited)) {
    return { kind: "failed" }
  }
  if (state === "ended") return { kind: "done" }
  // The lines of the turn say it, by the words of `restOf`.
  const cancelled = last?.lines.some((line) => line.kind === "stopped") === true
  const lastResult = { subtype: last?.cut?.subtype ?? "", cancelled }
  // A turn has the line only while its limit holds.
  const limit = limited ? { resetsAt: null } : null
  return { kind: restOf({ lastResult, limit }, 0) }
}
