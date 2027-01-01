// The thread host (runner issue 06, runner spec 5.4): it holds one thread,
// with no socket. The server of the runner calls it.
//
// One lane for each thread (rule 3). Each command and each call of the
// driver sink is one job of the lane, in the order in which they came. A
// job stages its entries and commits them with the rest of its step in one
// write (rule 2). Only after the commit do the readers see them (rule 1).
// A failed commit stops the host and the agent of its driver: the runner
// core starts the thread again from the store, as after a crash. A job that
// throws after it staged entries counts as a failed commit. A restart check
// that throws leaves the host stopped: the thread takes no command until the
// next start of the runner, so no turn starts while its cut turn has no
// `result` (rule 6).
import {
  decide,
  effortOption,
  quotedName,
  REFUSAL,
  sameCommands,
  type AttachmentRef,
  type ApprovalEvent,
  type ApprovalUpdateEvent,
  type AutomationFrom,
  type AutomationLinkEvent,
  type AutomationNoteEvent,
  type AutomationQuietEvent,
  type BranchOf,
  type ChatShowEvent,
  type GitDraft,
  type Command,
  type Cut,
  type DeltaEvent,
  type Draft,
  type Entry,
  type QueuedDraft,
  type SteerDropEvent,
  type SteerEvent,
  type KeptCommand,
  type MessageFrom,
  type OpenState,
  type PrLinkEvent,
  type PrMergeCancelledEvent,
  type QuestionEvent,
  type QuestionUpdateEvent,
  type QuestionView,
  type Receipt,
  type Refusal,
  type ResultEvent,
  type RunOrigin,
  type RunCancelEvent,
  type RunStartEvent,
  type SlashCommand,
  type StoredEventBody,
  type ThreadPlace,
  type ThreadStartEvent,
  type ThreadState,
  type RestartFailedEvent,
  type TaskEndedEvent,
  type TaskStoppedEvent,
  type TasksEndedEvent,
  type ThreadTask,
  type ReminderEvent,
  type ThreadUpdateEvent,
  type ThreadSetup,
  type ThreadWorktree,
  type TurnOptions,
  type TurnSetup,
  type UserMessageEvent,
  WORKTREE_FAILED,
  emptySummaryFold,
  endsSilently,
  firstLine,
  isSessionCommand,
  foldQuiet,
  isAutomationFrom,
  isDeviceFrom,
  lastTurnFailed,
  foldPlace,
  placeOf,
  EMPTY_PLACE_FOLD,
  type PlaceFold,
  notesProblem,
  questionItemsSchema,
  raiseSeen,
  seenOfQuiet,
  summaryFacts,
  type SummaryFacts,
  type SummaryFold,
  TASK_STOP_RESEND_MS,
} from "@jrnxf/tiller/chat/protocol"
import { existsSync } from "node:fs"

import {
  attachmentLimits,
  attachmentsCan,
  MIB,
  nameIsValid,
} from "../attachments/limits"
import { scrubSecrets } from "../drivers/scrub"
import { notePlaces, withNotes } from "../notes/prompt"
import { providerModes } from "../providers"
import { makeQueue, setupOf } from "../queue/queue"
import { AskRefused, StartRefused, stoppedResult } from "../queue/types"
import { failureText } from "../repositories/path"
import { privateText } from "../repositories/private-folders"
import { readLog } from "../restart/read-log"
import {
  RESTART_NOTE,
  RESTART_RESULT,
  RESTART_SUBTYPE,
  restartResult,
  restartRule,
  type LogFacts,
  type TurnEnd,
} from "../restart/rule"
import { LinkHeld, NO_SECTION_MARKS } from "../store/store"
import { causeId } from "../tools/ids"
import { placeCheck } from "../worktrees/folder-branch"
import { folderFree, inFolder } from "../worktrees/folder-lane"
import { copyIncluded, INCLUDE_FILE } from "../worktrees/include"
import { lockWorktree, readLock, unlockWorktree } from "../worktrees/lock"
import {
  defaultWorktreeRoot,
  makeWorktree,
  planWorktree,
  readWorktree,
} from "../worktrees/place"
import { logSetupLine, runSetup } from "../worktrees/setup"
import {
  cannotKeep,
  crashSnapshot,
  deleteSnapshot,
  onBranch,
  forgetWorktree,
  putBack,
  removeWorktree,
  restoreSnapshot,
  snapshotParent,
  takeSnapshot,
} from "../worktrees/snapshot"
import { makeChangesWatch, type ChangesTiming } from "./changes"
import { CHOICE_VALUE_MAX, cleanChoices, valueFits } from "./choices"
import {
  cutEvent,
  cutFileName,
  MAX_DEPTH,
  standInResult,
  tooDeep,
  unwritableCall,
  writable,
  type CutOutcome,
  type CutPart,
} from "./cut"
import { endIfSame, type ProcessTable } from "./process"
import { cleanCommands } from "./slash-commands"
import { trackOpen } from "./snapshot"
import { cleanTitle } from "./title"

import type { AttachmentCopies } from "../attachments/copies"
import type { AttachmentStore } from "../attachments/store"
import type {
  ApprovalAsk,
  ApprovalReply,
  Driver,
  DriverChoice,
  DriverData,
  DriverDraft,
  DriverSink,
  QuestionAnswer,
  QuestionAsk,
  QueueCommand,
  QueueState,
  ResumeFrom,
  TurnOutcome,
} from "../queue/types"
import type { Setting } from "../repositories/git-config"
import type { Repositories, Trust } from "../repositories/list"
import type { StoppedRun } from "../store/last-stop"
import type {
  AgentProcess,
  NewWorktree,
  SectionMarks,
  StateMark,
  StepWrite,
  Store,
  StoredWorktree,
} from "../store/store"
import type { OwnerWords } from "../tools/tool"
import type { BranchSource } from "./branch"

type ThreadCreate = Extract<Command, { type: "thread.create" }>

/** The settings of a thread that its driver reads at each turn. */
export type ThreadSettings = {
  model: string
  permissionMode: string
  effort?: string
  /**
   * The mode that the owner set last. It differs from `permissionMode`
   * when the agent took plan mode by itself.
   */
  ownerMode?: string
  /** False when no message of the owner started or steered the turn. */
  ownerAsks?: boolean
}

/** Makes the driver of a thread, for the provider that the thread names. */
export type MakeDriver = (input: {
  thread: string
  provider: string
  place: ThreadPlace
  sink: DriverSink
  /** The saved data of the driver, or null for a new thread. */
  data: DriverData | null
  settings: () => ThreadSettings
  /**
   * True when a trust mark covers the folder of the place now. False for a
   * place with no folder, which runs in the home folder (runner spec 5.11).
   * A driver reads it at each session start, so it loads the settings of a
   * folder only while the folder has a mark.
   */
  trusted: () => boolean
  /**
   * The automation whose message started the turn that runs or starts now,
   * or null (automations spec 5.7). The tools of the turn depend on it.
   */
  automation: () => AutomationFrom | null
}) => Driver

/** The most characters of the error that a `restart.failed` entry keeps. */
const RESTART_REASON_MAX = 500

/** What a reader of the thread gets, in the order of the changes. */
export type HostFrame =
  | { type: "entry"; entry: Entry }
  | { type: "state"; state: ThreadState }
  | { type: "delta"; turn: string; delta: DeltaEvent }
  /** The owner deleted the thread. */
  | { type: "gone" }

export type HostReader = (frame: HostFrame) => void

/** The driver factory cannot serve this provider on this runner. */
export class UnknownProvider extends Error {
  constructor(provider: string, reason?: string) {
    super(reason ?? `This runner does not know the provider "${provider}".`)
  }
}

/** The refusals that only the thread host gives. */
export const HOST_REFUSAL = {
  /**
   * The draft holds attachments, and the driver of the thread takes no
   * files: a queued draft that the driver rejects jams the thread.
   */
  attachments: "attachments_unsupported",
  /** `option.set` names an option that the thread does not have, or a value that it does not take. */
  option: "option_unknown",
  /** `turn.retry` in a thread with no message. */
  nothingToRetry: "nothing_to_retry",
  /** `thread.create` for a thread that the runner holds. */
  threadExists: "thread_exists",
} as const

/**
 * The `reason` of the state of an idle thread whose message waits for "Take
 * new runs" (runner spec 5.14). It is text for the owner, as the reason of a
 * thread that cannot run is.
 */
export const PAUSED_REASON =
  "New runs are paused on the machine that runs the agents."

export type ThreadHost = {
  readonly thread: string
  /** Does one command. A command with a known id gets its first receipt. */
  command(command: Command): Promise<Receipt>
  /**
   * Runs the restart rule (rule 6), as the first job of the lane. A command
   * that comes during it waits. It resolves when the rule has decided.
   * `stop` is the run before this one, when it ended with a normal stop.
   */
  recover(options: {
    resumeCutTurn: boolean
    stop?: StoppedRun | null
  }): Promise<void>
  /**
   * The step of `thread.create` for a new host. A refused create writes
   * nothing, and the host stops.
   */
  create(command: ThreadCreate): Promise<Receipt>
  state(): ThreadState
  /** What is open now, for a reader that joins in a step, or null. */
  open(): OpenState | null
  /** The turn that runs, or null. */
  turn(): string | null
  /**
   * "Pause new runs" changed (runner spec 5.14). Off, the first waiting
   * message starts, as at the end of a turn. Either way the state shows it.
   */
  pauseChanged(): Promise<void>
  /**
   * When the first waiting message began to wait, while no turn runs, or
   * null. "Take new runs" starts the threads by it, the oldest first.
   */
  waitingSince(): number | null
  /**
   * The cut turn waits for the owner after a restart, and each queued
   * message joined the queue before that wait. "Take new runs" then starts
   * nothing in the thread, as no start does without the pause. A message
   * that joins later ends the wait, as it would start the queue then.
   */
  waitsForOwner(): boolean
  /**
   * A queued message starts a turn later: the host is open, runs no turn,
   * holds a queue, and does not wait for the owner. The pause holds it, or
   * "Take new runs" has not reached it yet. A wait of a parent goes on.
   * A queued start that failed does not count: nothing starts it again
   * until a turn starts, a new message joins the queue, "Take new runs"
   * (a pause toggle) runs, or the runner starts again with new runs not
   * paused. A start of the runner skips a thread that waits for the owner.
   */
  startsLater(): boolean
  /**
   * The live tasks of the agent in the background, from the last list of
   * the driver (runner spec 5.13). Empty after the host stopped.
   */
  tasks(): readonly ThreadTask[]
  /**
   * True from the start of a turn to the write that shows it. The thread
   * works in its folder then, and the list does not say so yet.
   */
  starting(): boolean
  /**
   * The changes of the worktree of the place (runner spec 5.12), from the
   * read at the end of the last turn, or null for a place in no worktree
   * or before the first read.
   */
  worktree(): ThreadWorktree | null
  /**
   * The options whose change waits for a new agent process, from the last
   * list of the driver (runner spec 5.13). Empty after the host stopped.
   */
  pending(): readonly string[]
  /**
   * The mode that the agent of `turn` reported last (`DriverSink.mode`), or
   * null when it reported none in that turn.
   */
  agentMode(turn: string): string | null
  /** The mode in which the owner built a plan of this turn, or null. */
  buildMode(turn: string): string | null
  /**
   * Asks the owner about an act of a tool handler of the runner, in this
   * thread, as the driver asks about a tool call (tools for threads spec,
   * rule 5). It rejects when the turn ended, and when the card closed with
   * no answer.
   */
  ask(turn: string, request: ApprovalAsk): Promise<ApprovalReply>
  /** Adds a reader. It gives back the call that removes it. */
  subscribe(reader: HostReader): () => void
  /** What the list of threads shows of this thread (protocol 5.8). */
  facts(): ThreadFacts
  /** What a branch takes from this thread now. Null while a delete runs. */
  branchSource(): BranchSource | null
  /** Another thread of the same worktree changed its row in the store. */
  worktreeChanged(): void
  /** Resolves when the restart rule decided. It never rejects. */
  recovered(): Promise<unknown>
  /**
   * True while a turn runs or starts, or a git command of the owner runs. The
   * folder of the thread must stay then, also when the thread is archived.
   */
  working(): boolean
  /** An approval or a question of the thread waits for the owner. */
  asksOwner(): boolean
  /** Ends the setup steps and the background tasks: the folder goes next. */
  leaveFolder(): Promise<void>
  /** Runs the setup of the worktree that a deleted thread did not finish. */
  finishSetup(): void
  /**
   * Raises the seen mark of the thread to `seq`, no higher than its last
   * entry (protocol 5.16). It gives the mark after the write, or null while
   * a delete stops the host. A write that raises the mark calls `onChange`.
   */
  seen(seq: number): number | null
  /**
   * Ends the snooze of the thread for good, with no command: it raised its
   * hand, or its tree came back. The end calls `onChange`.
   */
  endSnooze(): void
  /**
   * Gives the thread the title that the agent wrote after the first turn. A
   * thread with a name keeps it. A write calls `onChange`.
   */
  writeTitle(title: string): void
  /**
   * Fills the repository of the place of a thread that was made with none,
   * as `owner/name`. A name that the place holds stays.
   */
  nameRepository(repository: string): void
  /**
   * Links a pull request to the thread in one step: the `pr.link` entry and
   * the pull request row (tools for threads spec 5.9). `read` is the first
   * read of the row. A pull request that the thread has gets no second
   * entry, and the call gives false.
   */
  link(event: PrLinkEvent, read: unknown): Promise<boolean>
  /**
   * Writes the `chat.show` entry of a tool call in its turn, and holds the
   * file for the thread, in one step (runner spec 5.10). False when that
   * turn no longer runs: the host then writes nothing.
   */
  show(turn: string, event: ChatShowEvent): Promise<boolean>
  /**
   * Writes the `automation.link` entry of a tool call in its turn
   * (automations spec 5.12). The clock took the change already, so the
   * entry comes also when that turn ended before.
   */
  automation(turn: string, event: AutomationLinkEvent): Promise<boolean>
  /**
   * Writes the `automation.note` entry of a tool call in its turn
   * (automations spec 5.8). False when that turn no longer runs, or when it
   * is no part of the run (`runTurn`): the clock reads the note at the end of
   * the run, so a later one would be lost.
   */
  note(turn: string, event: AutomationNoteEvent): Promise<boolean>
  /**
   * Writes the `automation.quiet` entry of a tool call in its turn
   * (automations spec 5.7). False when that turn no longer runs.
   */
  quiet(turn: string, event: AutomationQuietEvent): Promise<boolean>
  /**
   * The words of the owner that the newest turn works on, or null when
   * something else started it. A turn with no message of its own, such as a
   * resumed turn or the turn of a task that ended, goes on with the message
   * before it.
   */
  asked(): OwnerWords | null
  /**
   * The automation whose message started the newest turn, or null. A turn
   * with no message of its own keeps the one before it, as `asked` does.
   */
  startedBy(): AutomationFrom | null
  mergeCancelled(number: number): Promise<void>
  /**
   * Stops the host and the turn of its driver, then waits for the jobs of
   * the lane, so no job writes after it. Later calls throw. It resolves
   * when the turn stopped and the lane is empty.
   */
  close(): Promise<void>
  /**
   * Ends the tasks that the agent runs in the background: their process
   * outlives the end of a turn (runner issue 15). The core calls it when
   * the owner takes back the mark of the thread's folder, so no session
   * runs on with the hooks that it read at its start.
   */
  endTasks(): Promise<void>
  readonly closed: boolean
  /**
   * A `thread.delete` stops the host. The thread is not failed, so the list
   * shows no change of it until `gone`.
   */
  readonly deleting: boolean
}

/** What the owner can do when the turn ends, for a `turn_running` refusal. */
const TURN_ENDS = {
  "git.draft": "Draft when it ends.",
  "git.commit": "Commit when it ends.",
  "git.push": "Push when it ends.",
  "pr.create": "Create the pull request when it ends.",
} as const

export type HostOptions = {
  pullRequest?: (
    command: Extract<Command, { type: "pr.ready" | "pr.merge" | "pr.fix" }>,
  ) => Promise<Refusal | null>
  /**
   * The owner's git commands (owner git spec 5.2). Left out, the changes
   * leave out `ahead` and `head`, and each git command is refused with
   * `command_unknown`.
   */
  git?: (
    command: Extract<
      Command,
      { type: "git.commit" | "git.push" | "pr.create" }
    >,
    place: ThreadPlace,
  ) => Promise<Refusal | null>
  /**
   * Drafts the commit message or the pull request text of a `git.draft`
   * (owner git spec 5.4). It never throws. Left out, `git.draft` is refused
   * with `command_unknown`.
   */
  draft?: (
    command: Extract<Command, { type: "git.draft" }>,
    place: ThreadPlace,
    /** Aborts the draft: a newer one replaced it, or the host closed. */
    stop: AbortSignal,
  ) => Promise<GitDraft>
  store: Store
  /**
   * The trust rule (runner spec 5.11). `thread.create` in a folder that it
   * does not trust is refused before any write.
   */
  repositories: Pick<Repositories, "trusted" | "note" | "setup" | "nameOf">
  thread: string
  makeDriver: MakeDriver
  processes: ProcessTable
  /**
   * A step failed, and the host stopped. `stopped` resolves when the agent
   * of the driver stopped: a new host of the thread waits for it, so two
   * agents never run on one session. `recovering`: the step was a part of
   * the restart check, so the thread stays stopped. `resume`: false when the
   * thread must open again without its cut turn (a failed delete).
   */
  onFail?: (failure: {
    error: unknown
    stopped: Promise<void>
    recovering: boolean
    resume: boolean
  }) => void
  /** The state or the log changed. */
  onChange?: () => void
  /**
   * "Pause new runs" is on (runner spec 5.14): no new turn starts, and each
   * message that would start one waits in the queue.
   */
  held?: () => boolean
  /**
   * The last slash commands of each provider and folder, kept by the core
   * in memory. A new host shows them until its own driver gives a list, so
   * a thread has a menu before its first turn starts the agent.
   */
  commandCache?: {
    get(
      provider: string,
      folder: string | undefined,
    ): readonly SlashCommand[] | undefined
    set(
      provider: string,
      folder: string | undefined,
      list: readonly SlashCommand[],
    ): void
  }
  /** The clock of the waiting messages. */
  now?: () => number
  /**
   * A turn ended with its result, after the commit of that result. It runs
   * before the readers that `onChange` woke get to run, so a wait of a parent
   * that reads the end still covers the child here (tools for threads spec
   * 5.6). A cut turn that the restart rule ends does not call it.
   */
  onTurnEnded?: (turn: string, result: ResultEvent) => void
  /**
   * The first turn that succeeded ended, and the thread has no name and no
   * title of its agent (thread screens spec 5.2). It comes one time at most.
   */
  onUntitled?: (turn: string) => void
  /**
   * The host changed the row of its worktree, which the store changed for
   * each of these threads too (`Store.worktreeSharers`).
   */
  onWorktree?: (sharers: readonly string[]) => void
  /**
   * The other threads whose place is in a folder, archived ones and children
   * too. It waits for the restart rule of each one.
   */
  hostsIn?: (folder: string) => Promise<ThreadHost[]>
  /**
   * The threads that work, or start to, in the checkout of a folder now
   * (`place_moved`). With none, no thread counts.
   */
  working?: (folder: string) => number
  /** The title of a thread, for the heading of a message that it sent. */
  titleOf?: (thread: string) => string | undefined
  /** The times of the reads of the changes of the place. A test makes them short. */
  changesTiming?: Partial<ChangesTiming>
  /** The data folder of the runner, for the fetch of a worktree base. */
  dataFolder: string
  /**
   * The root of new worktrees (runner spec 5.12). With none,
   * `~/.tiller/worktrees`. A test passes a temp folder.
   */
  worktreeRoot?: string
  /**
   * The folder of the logs of the setup steps of new worktrees, one file
   * for each thread, in the data folder (runner issue 30). With none, the
   * output of the steps goes nowhere.
   */
  setupLogs?: string
  /**
   * The copies of the files of a draft, which the driver gets (runner spec
   * 5.9). With none, a driver gets no copy, and the Claude driver refuses a
   * draft with files.
   */
  copies?: AttachmentCopies
  // Protocol issue 08.
  /**
   * The file store that keeps the whole string of each cut of an event over
   * the size limit (spec 5.15). With none, each cut gets `file: null`.
   */
  files?: Pick<AttachmentStore, "put">
}

/**
 * The facts of the log of a thread that its summary shows (protocol 5.8).
 * `seq` is 0 until `thread.start` is in the log.
 */
export type ThreadFacts = {
  title?: string
  archived: boolean
  /** When the thread went to the archive, while it is there. */
  archivedAt?: number
  provider: string
  place: ThreadPlace
  model: string
  parent?: string
  /** The `at` of the first entry, or null for a log with no entry. */
  firstAt: number | null
  /** The automation that sent the first message. */
  startedBy?: { id: string; name: string }
  /** The thread that it is a branch of. */
  branchOf?: BranchOf
  /** The place in the list, for `placeOf`. */
  listPlace: PlaceFold
  /** The last `seq` of the log, or 0. */
  seq: number
  /** The last `seq` that is not the line of a reminder, or 0. */
  workSeq: number
  /** The seen mark (protocol 5.16): the last `seq` that the owner saw. */
  seenSeq: number
  /** The section marks (thread sections spec 4.1). */
  section: SectionMarks
  /**
   * The time in ms that the state got its name, by the runner clock
   * (protocol 5.17). A restart that keeps the name keeps the time.
   */
  stateSince: number
} & SummaryFacts

/** The entry is a message of the owner: no `from`, or that of a device. */
function isOwnerMessage(entry: Entry): boolean {
  const event = entry.event as { type: string; from?: MessageFrom }
  if (event.type !== "user.message" && event.type !== "steer") return false
  return event.from === undefined || isDeviceFrom(event.from)
}

/**
 * The seen mark after the entries of a step (protocol 5.16). The owner wrote
 * their own message, so it is not new. The end of a quiet run is no news
 * (automations spec 5.7).
 */
function seenAfter(facts: Facts, staged: readonly Entry[]): number {
  let seen = facts.seenSeq
  let quiet = facts.summary.quiet
  for (const entry of staged) {
    quiet = foldQuiet(quiet, entry)
    if (isOwnerMessage(entry)) seen = Math.max(seen, entry.seq)
    seen = seenOfQuiet(quiet, seen, entry.seq)
  }
  return seen
}

/**
 * The clean choices of an option (`cleanChoices`: the state goes whole
 * to each view), with the value of the thread first when
 * the driver does not list it (a model that the owner named, or a mode of an
 * older driver), so the choices always hold the value. Its name is the
 * value, as nothing else names it. A value over the cap stays out.
 */
function withValue(
  choices: readonly DriverChoice[],
  value: string,
  from: Parameters<typeof cleanChoices>[1],
): DriverChoice[] {
  const listed = cleanChoices(choices, from)
  if (!listed.some((choice) => choice.value === value))
    listed.unshift(...cleanChoices([{ value, label: value }], from))
  return listed
}

/** A model or mode value over the cap: refused whole, never cut. */
const tooLongRefusal: Refusal = {
  code: HOST_REFUSAL.option,
  message: `The value is longer than ${CHOICE_VALUE_MAX} code points.`,
}

/** The host stopped: after a failed step, a failed restart check, a delete or a close. */
export class HostStopped extends Error {
  constructor(thread: string) {
    super(`The thread host of ${thread} stopped.`)
    this.name = "HostStopped"
  }
}

type Approval = {
  turn: string
  event: ApprovalEvent
  state: "open" | "answered"
  reply?: { resolve(reply: ApprovalReply): void; reject(error: Error): void }
}

type Question = {
  turn: string
  event: QuestionEvent
  state: QuestionView["state"]
  reply?: { resolve(answer: QuestionAnswer): void; reject(error: Error): void }
}

/** The `result` subtypes of a cut turn that waits for the owner. */
const OWNER_WAITS: ReadonlySet<string> = new Set([
  RESTART_SUBTYPE.approval,
  RESTART_SUBTYPE.noSession,
  RESTART_SUBTYPE.limit,
  RESTART_SUBTYPE.setting,
])

/** The facts of the log that the host needs, kept up to date at each commit. */
type Facts = {
  provider: string
  place: ThreadPlace
  title?: string
  /**
   * The first line of the first `user.message`, the title of a thread with
   * none (thread screens spec 5.2). Empty when that message has no words. A
   * session command such as `/model haiku` counts only until another message.
   */
  firstLine?: string
  /** A message came that is no session command. */
  askedWork: boolean
  /** The title that the agent wrote (spec 5.2), or null. */
  written: string | null
  /**
   * The count of turns that succeeded. A turn that failed, or that a stop or
   * a restart of the runner cut, has no work to name the thread by. Neither
   * has a turn before the first message that is no session command, or a turn
   * that opened only for the card of a sub-agent.
   */
  turnsDone: number
  archived: boolean
  /** The time of the entry that archived the thread. Null: not archived. */
  archivedAt: number | null
  parent?: string
  /** Of a branch, which uses a folder that is there already. Null: no branch. */
  branchOf: BranchOf | null
  /** The last entry that a branch copied from its first thread, or 0. */
  copied: number
  /** The automation that sent the first message. Null: another sender. */
  origin?: AutomationFrom | null
  firstAt: number | null
  listPlace: PlaceFold
  seq: number
  workSeq: number
  /** The seen mark that the store holds. */
  seenSeq: number
  /** The section marks that the store holds. */
  section: SectionMarks
  settings: ThreadSettings
  /**
   * The mode that the owner set last: the one of `thread.start`, or of a
   * `thread.update` that the agent did not write. A mode that the agent
   * reports never takes the setting past it.
   */
  ownerMode: string
  /**
   * The fold of the log for the summary (protocol 5.17). Its `ends` hold
   * the fold of each turn with an entry: its `result`, its stop, its deny
   * and its limit, by the shared fold of the thread view and the owner
   * label.
   */
  summary: SummaryFold
  approvals: Map<string, Approval>
  questions: Map<string, Question>
  /**
   * The steers that the agent has not read, by draft id, while their turn
   * has no end in the log. After a crash, they go back to the queue.
   */
  steers: Map<string, { turn: string; queued: QueuedDraft }>
  lastRunStart?: RunStartEvent
  /**
   * The `seq` of the last `result` of a cut turn that waits for the owner
   * after a restart (an approval, no session, the limit or the setting),
   * while no turn ran after it. Null otherwise. A seq, not a time: a clock
   * step must not turn a new message into an old one.
   */
  ownerWaitSeq: number | null
  lastMessage?: Draft
  /**
   * Who sent the last message, when it was not the owner. A retry sends it
   * again with the same mark, so a notice never reads as the owner's words.
   */
  lastFrom?: MessageFrom
  /** How the turn of the last message started. A retry starts the same way. */
  lastSetup: TurnSetup
  /**
   * The last message asked for a fresh session, and its turn has no
   * `run.start` yet. The saved driver data can still name the old session,
   * so a restart must not resume it.
   */
  freshWaits: boolean
  /**
   * The options that the message of the turn that runs gave to it
   * (`TurnOptions`), over those of the thread. Null for any other turn.
   */
  turnOptions: OwnOptions | null
  /**
   * The turn of the last message, and the newest words of the owner in it.
   * No words when each message of that turn came from another sender.
   */
  asked: { turn: string | undefined; words: OwnerWords | null }
  /** The automation that sent the last message, or null. */
  startedBy: AutomationFrom | null
  /**
   * The turn of the run of an automation that the clock still follows, or null.
   * A resume goes on with it. A retry of the owner and a turn that a
   * background task starts are no part of the run.
   */
  runTurn: string | null
}

/** `mode` is the widest mode of the turn, as `ownerMode` is of the thread. */
type OwnOptions = { turn: string; options: TurnOptions; mode?: string }

function ownOptions(
  turn: string | undefined,
  options: TurnOptions | undefined,
): OwnOptions | null {
  if (turn === undefined || options === undefined) return null
  const mode = options.permissionMode
  return {
    turn,
    options: { ...options },
    ...(mode === undefined ? {} : { mode }),
  }
}

/**
 * Whether a receipt is of an accepted command of the owner that starts or
 * continues a turn. An automation, a watch and another agent say who sent
 * their message, and a device speaks for the owner.
 */
function isOwnerTurn(kept: StepWrite["receipt"]): boolean {
  if (kept?.receipt.state !== "accepted") return false
  const { command } = kept
  switch (command.type) {
    case "message.send":
      return command.from === undefined || isDeviceFrom(command.from)
    case "approval.answer":
    case "question.answer":
    case "turn.retry":
      return true
    default:
      return false
  }
}

function emptyFacts(): Facts {
  return {
    provider: "",
    place: {},
    written: null,
    copied: 0,
    branchOf: null,
    askedWork: false,
    turnsDone: 0,
    archived: false,
    archivedAt: null,
    firstAt: null,
    listPlace: EMPTY_PLACE_FOLD,
    seq: 0,
    workSeq: 0,
    seenSeq: 0,
    section: NO_SECTION_MARKS,
    settings: { model: "", permissionMode: "" },
    ownerMode: "",
    summary: emptySummaryFold(),
    approvals: new Map(),
    questions: new Map(),
    steers: new Map(),
    ownerWaitSeq: null,
    lastSetup: {},
    freshWaits: false,
    turnOptions: null,
    asked: { turn: undefined, words: null },
    startedBy: null,
    runTurn: null,
  }
}

const toldSavedValue = new Set<string>()

/**
 * A saved model or mode value as the thread takes it. A value over the cap,
 * saved before the cap, reads as "" (the default of the agent), never cut.
 * The runner logs it once for each thread.
 */
function savedValue(value: string, thread: string): string {
  if (valueFits(value)) return value
  if (!toldSavedValue.has(thread)) {
    toldSavedValue.add(thread)
    console.error(
      `Thread ${thread}: a saved model or mode value is over the cap, so the thread takes the default of the agent.`,
    )
  }
  return ""
}

/**
 * Keeps the words of the owner. A notice that joins a turn of the owner
 * leaves them, and a turn that a notice starts has none.
 */
function keepAsked(
  facts: Facts,
  turn: string | undefined,
  { from, timeZone }: { from?: MessageFrom; timeZone?: string },
) {
  if (from === undefined || isDeviceFrom(from)) {
    facts.asked = { turn, words: { timeZone: timeZone ?? null } }
  } else if (facts.asked.turn !== turn) {
    facts.asked = { turn, words: null }
  }
}

/**
 * The sender of a retry. The owner asks for it, so the owner hears how it
 * ends: the run may not be quiet any more (automations spec 5.7).
 */
function retriedFrom(from: MessageFrom): MessageFrom {
  if (!isAutomationFrom(from)) return from
  const { quiet: _quiet, ...rest } = from
  return rest
}

/** The automation of a message, or null for each other sender. */
function automationOf(from: MessageFrom | undefined): AutomationFrom | null {
  return from !== undefined && isAutomationFrom(from) ? from : null
}

function observe(facts: Facts, entry: Entry, thread: string) {
  const event = entry.event as
    | StoredEventBody
    | PrLinkEvent
    | ThreadStartEvent
    | ThreadUpdateEvent
    | UserMessageEvent
  const { turn } = entry
  const copied = entry.seq <= facts.copied
  summaryFacts(facts.summary, entry)
  facts.firstAt ??= entry.at
  // The runner's own facts keep an idle thread in its place in the sidebar
  // and keep its age, and so does a quiet run.
  facts.listPlace = foldPlace(facts.listPlace, facts.summary.quiet, entry)
  facts.seq = entry.seq
  if (entry.event.type !== "reminder") facts.workSeq = entry.seq
  switch (event.type) {
    case "thread.start":
      facts.provider = event.provider
      facts.place = event.place
      facts.title = event.title
      facts.parent = event.parent
      if (event.branchOf !== undefined) {
        facts.copied = event.branchOf.copied
        facts.branchOf = event.branchOf
        // The owner made the thread, not the automation of the first one.
        facts.origin = null
      }
      facts.settings = {
        model: savedValue(event.model, thread),
        ...(event.effort ? { effort: event.effort } : {}),
        permissionMode: savedValue(event.permissionMode, thread),
      }
      facts.ownerMode = facts.settings.permissionMode
      return
    case "thread.update":
      if (event.title !== undefined) facts.title = event.title
      if (event.archived !== undefined) {
        // A second archive keeps the time of the first one.
        facts.archivedAt = event.archived
          ? (facts.archivedAt ?? entry.at)
          : null
        facts.archived = event.archived
      }
      if (event.model !== undefined)
        facts.settings.model = savedValue(event.model, thread)
      if (event.model !== undefined || event.effort !== undefined) {
        if (event.effort) facts.settings.effort = event.effort
        else delete facts.settings.effort
      }
      if (event.permissionMode !== undefined) {
        facts.settings.permissionMode = savedValue(event.permissionMode, thread)
        if (event.by !== "agent")
          facts.ownerMode = facts.settings.permissionMode
      }
      if (event.by !== "agent") ownerPicks(facts, event)
      return
    case "run.start":
      // A resume copies the model to its own `run.start`.
      facts.lastRunStart = { ...event, model: savedValue(event.model, thread) }
      facts.ownerWaitSeq = null
      facts.freshWaits = false
      // A resume goes on with the cut turn, in the options of that turn.
      if (event.resumed && facts.turnOptions !== null && turn !== undefined) {
        facts.turnOptions.turn = turn
      }
      if (event.resumed && facts.runTurn !== null && turn !== undefined) {
        facts.runTurn = turn
      }
      return
    case "run.cancel":
      endSteers(facts, turn)
      return
    case "result":
      endSteers(facts, turn)
      if (
        event.status === "success" &&
        facts.askedWork &&
        !endsSilently(facts.summary.quiet)
      ) {
        facts.turnsDone += 1
      }
      if (
        facts.turnOptions?.turn === turn &&
        event.subtype !== RESTART_SUBTYPE.resume
      ) {
        facts.turnOptions = null
      }
      if (facts.runTurn === turn && event.subtype !== RESTART_SUBTYPE.resume) {
        facts.runTurn = null
      }
      if (OWNER_WAITS.has(event.subtype)) facts.ownerWaitSeq = entry.seq
      return
    case "user.message":
      if (!facts.askedWork) {
        facts.askedWork = !isSessionCommand(event.text)
        if (facts.askedWork) facts.firstLine = firstLine(event.text)
        else facts.firstLine ??= firstLine(event.text)
      }
      if (facts.origin === undefined) facts.origin = automationOf(event.from)
      facts.lastMessage = {
        id: event.draftId ?? crypto.randomUUID(),
        text: event.text,
        ...(event.attachments ? { attachments: event.attachments } : {}),
        ...(event.notes && event.notes.length > 0
          ? { notes: event.notes }
          : {}),
        ...(event.timeZone ? { timeZone: event.timeZone } : {}),
      }
      keepAsked(facts, turn, event)
      facts.lastFrom = event.from
      facts.startedBy = automationOf(event.from)
      // The id of the run is the id of its command. A retry has another one.
      facts.runTurn =
        facts.startedBy !== null && event.command === facts.startedBy.run
          ? (turn ?? null)
          : null
      // The options of one message are not a setting of the thread. So a
      // retry in a branch does not take the wider mode of a copied message.
      facts.lastSetup = setupOf(
        copied ? { ...event, options: undefined } : event,
      )
      facts.freshWaits = event.session === "fresh"
      facts.turnOptions = copied ? null : ownOptions(turn, event.options)
      return
    case "steer":
      // Only the owner steers (`message.send` of the queue).
      keepAsked(facts, turn, event)
      if (turn !== undefined) {
        facts.steers.set(event.id, { turn, queued: queuedSteer(entry, event) })
      }
      return
    case "steer.read":
    case "steer.drop":
      facts.steers.delete(event.id)
      return
    case "approval":
      if (turn !== undefined) {
        facts.approvals.set(event.id, { turn, event, state: "open" })
      }
      return
    case "approval.update": {
      const approval = facts.approvals.get(event.id)
      if (approval) approval.state = "answered"
      return
    }
    case "question":
      if (turn !== undefined) {
        facts.questions.set(event.id, { turn, event, state: "open" })
      }
      return
    case "question.update": {
      const question = facts.questions.get(event.id)
      if (question) question.state = "closed"
      return
    }
  }
}

function endSteers(facts: Facts, turn: string | undefined) {
  for (const [id, steer] of facts.steers) {
    if (steer.turn === turn) facts.steers.delete(id)
  }
}

/** A steer as a message of the queue, as it was when the owner sent it. */
function queuedSteer(entry: Entry, event: SteerEvent): QueuedDraft {
  const { command } = event as { command?: unknown }
  return {
    id: typeof command === "string" ? command : event.id,
    text: event.text,
    at: entry.at,
    logSeq: entry.seq,
    draftId: event.id,
    ...(event.attachments ? { attachments: event.attachments } : {}),
    ...(event.notes ? { notes: event.notes } : {}),
    ...(event.timeZone ? { timeZone: event.timeZone } : {}),
    ...(event.from ? { from: event.from } : {}),
  }
}

/**
 * A pick of the owner wins over the options of the last message: at once in
 * the turn that runs, and in a retry of the message.
 */
function ownerPicks(facts: Facts, event: TurnOptions) {
  const { model, permissionMode } = event
  const picked: TurnOptions = {
    ...(model === undefined ? {} : { model }),
    ...(model === undefined && event.effort === undefined
      ? {}
      : { effort: event.effort ?? "" }),
    ...(permissionMode === undefined ? {} : { permissionMode }),
  }
  const { lastSetup, turnOptions: own } = facts
  if (lastSetup.options !== undefined) {
    const options = { ...lastSetup.options, ...picked }
    facts.lastSetup = { ...lastSetup, options }
  }
  if (own === null) return
  Object.assign(own.options, picked)
  if (permissionMode !== undefined) own.mode = permissionMode
}

/**
 * The thread has a name: a title in its log, from the owner, an agent or the
 * create. The name wins over each other title.
 */
function hasName(facts: Facts): boolean {
  return facts.title !== undefined && facts.title.trim() !== ""
}

/**
 * The title of a summary: the newest title of `thread.start` and
 * `thread.update`, else the title that the agent wrote, else the first line
 * of the first message, as the header of the thread shows it (thread screens
 * spec 5.2). A thread made in the app has no title in its log. None when the
 * thread has none of them.
 */
function titleOf(facts: Facts): { title?: string } {
  if (hasName(facts)) return { title: facts.title }
  const title = facts.written ?? facts.firstLine
  return title ? { title } : {}
}

/** The turn has an entry in the log. */
function hasTurn(facts: Facts, turn: string): boolean {
  return facts.summary.ends.turns.has(turn)
}

/** The turn has a `result`. */
function hasEnded(facts: Facts, turn: string): boolean {
  return facts.summary.ends.turns.get(turn)?.result != null
}

/** The turn has a `run.cancel`. */
function wasCancelled(facts: Facts, turn: string): boolean {
  return facts.summary.ends.turns.get(turn)?.cancelled === true
}

function refused(command: Command, reason: Refusal): Receipt {
  return { command: command.id, state: "refused", reason }
}

const optionRefusal: Refusal = {
  code: HOST_REFUSAL.option,
  message: "The thread has no such option or value.",
}

const untrustedRefusal: Refusal = {
  code: REFUSAL.folderUntrusted,
  message:
    "This folder is not trusted. Trust it on the machine that runs the agents.",
}

const missingRefusal: Refusal = {
  code: REFUSAL.folderMissing,
  message:
    "The folder of this thread is not on the machine that runs the agents.",
}

/** The words joined as a list: "a", "a and b", "a, b and c". */
function listed(words: readonly string[]): string {
  const last = words.at(-1) ?? ""
  return words.length < 2
    ? last
    : `${words.slice(0, -1).join(", ")} and ${last}`
}

/**
 * The room for the names of the settings in a refusal, in characters. It
 * holds one setting with a file at the longest path that macOS takes
 * (PATH_MAX, 1024 bytes). The text says how many settings it leaves out.
 */
const NAMES_ROOM = 2000

/**
 * The parts of the lines that the owner removes to clear the settings, by
 * config file in the order git reads them: "each core.pager and
 * core.editor line from <file>", "each core.fsmonitor line from <other
 * file>".
 */
function lineParts(settings: readonly Setting[]): string[] {
  const files = new Map<string, string[]>()
  for (const { key, file } of settings) {
    const keys = files.get(file) ?? []
    if (!keys.includes(key)) keys.push(key)
    files.set(file, keys)
  }
  return [...files].map(
    ([file, keys]) =>
      `each ${listed(keys.map(quotedName))} line from ${quotedName(file)}`,
  )
}

/** The unique keys of the settings, quoted, in config order. */
function keysOf(settings: readonly Setting[]): string[] {
  return [...new Set(settings.map((setting) => setting.key))].map(quotedName)
}

/**
 * The first settings whose names fit in `NAMES_ROOM`, in config order. A
 * tracked file that the config includes can hold any count of keys, of any
 * length.
 */
function fitting(settings: readonly Setting[]): Setting[] {
  const shown: Setting[] = []
  for (const one of settings) {
    const next = [...shown, one]
    const size = listed(keysOf(next)).length + listed(lineParts(next)).length
    if (size > NAMES_ROOM) break
    shown.push(one)
  }
  return shown
}

/** The refusal of a folder that the trust rule does not trust. */
function trustRefusal(trust: Exclude<Trust, { kind: "trusted" }>): Refusal {
  if (trust.kind === "missing") return missingRefusal
  if (trust.kind === "untrusted") {
    // A mark covers the folder, and the check names its cause: asking the
    // owner to trust it again would ask for a mark that is there already.
    if (trust.private !== undefined) {
      return {
        code: REFUSAL.folderCheckFailed,
        message: privateText(quotedName(trust.private)),
      }
    }
    if (trust.failed === undefined) return untrustedRefusal
    return {
      code: REFUSAL.folderCheckFailed,
      message: `This folder failed the trust check: ${failureText(trust.failed)}`,
    }
  }
  if (trust.kind === "commands") {
    // The text names each key and its file, never the command or the file it
    // runs. A setting that git can run from a file of the work tree cannot be
    // approved, so those come first.
    const open = trust.settings.filter((one) => one.state !== "approved")
    const blocked = open.filter((one) => one.state === "blocked")
    const changed = open.filter((one) => one.state === "changed")
    const state =
      blocked.length > 0
        ? "blocked"
        : changed.length === open.length
          ? "changed"
          : "new"
    const settings = blocked.length > 0 ? blocked : open
    const shown = fitting(settings)
    const left = settings.length - shown.length
    const keys = keysOf(shown)
    const one = keys.length + left === 1
    const named =
      shown.length === 0
        ? `${left} git ${one ? "setting" : "settings"}`
        : `git ${one ? "setting" : "settings"} ${listed(left === 0 ? keys : [...keys, `${left} more`])}`
    const remove =
      shown.length === 0
        ? `the lines of ${one ? "that setting" : `those ${left} settings`}`
        : listed([
            ...lineParts(shown),
            ...(left === 0
              ? []
              : [
                  `the lines of ${left} more ${left === 1 ? "setting" : "settings"}`,
                ]),
          ])
    const more =
      left === 0
        ? ""
        : " Run git config --show-origin --list to see each line with its file."
    const what =
      state === "blocked"
        ? `The ${named} of this repository cannot be approved. Remove ${remove}.`
        : state === "changed"
          ? `A file that the ${named} of this repository ${one ? "runs" : "run"} changed after your approval. Approve it again on the machine that runs the agents, or remove ${remove}.`
          : `The ${named} of this repository ${one ? "runs a shell command that needs" : "run shell commands that need"} your approval. Approve ${one ? "it" : "them"} on the machine that runs the agents, or remove ${remove}.`
    return { code: REFUSAL.gitCommandUnapproved, message: `${what}${more}` }
  }
  const { settings, file } = trust
  const writer = quotedName(trust.writer)
  const shown = fitting(settings)
  const left = settings.length - shown.length
  const keys = keysOf(shown)
  const one = keys.length + left === 1
  const setting =
    shown.length === 0
      ? `${left} git ${one ? "setting" : "settings"}`
      : `the git ${one ? "setting" : "settings"} ${listed(left === 0 ? keys : [...keys, `${left} more`])}`
  const names = one ? "names" : "name"
  const remove =
    shown.length === 0
      ? `the lines of ${one ? "that setting" : `those ${left} settings`}`
      : listed([
          ...lineParts(shown),
          ...(left === 0
            ? []
            : [
                `the lines of ${left} more ${left === 1 ? "setting" : "settings"}`,
              ]),
        ])
  const more =
    left === 0
      ? ""
      : " Run git config --show-origin --list to see each line with its file."
  if (file !== undefined) {
    return {
      code: REFUSAL.gitFolderExposed,
      message: `A thread in ${writer} can write the repository that ${quotedName(file)} names as a remote. Archive or delete that thread, or remove that file.`,
    }
  }
  if (trust.writer === trust.folder) {
    return {
      code: REFUSAL.gitFolderExposed,
      message:
        settings.length === 0
          ? "This thread can write the git folder of its repository, or one of its config files. Move them out of this folder, or start the thread in a work tree of the repository."
          : `This thread can write a path that ${setting} of its repository ${names}. Remove ${remove}, or start the thread in a folder that does not hold that path.${more}`,
    }
  }
  return {
    code: REFUSAL.gitFolderExposed,
    message:
      settings.length === 0
        ? `A thread in ${writer} can write the git folder of this repository, or one of its config files. Archive or delete that thread, or move the repository and its git files out of that folder.`
        : `A thread in ${writer} can write a path that ${setting} of this repository ${names}. Archive or delete that thread, or remove ${remove}.${more}`,
  }
}

/**
 * The `result` of the turn of a waiting message that the trust check
 * refused: no agent ran, so it holds no spend. Its subtype is the code of
 * the refusal, and its error is the text of the refusal.
 */
/**
 * The end of a cut turn that waits because its folder lost its mark, with
 * the refusal as its reason: the setting "resume a cut turn" is on.
 */
function withTrustReason(
  end: TurnEnd | undefined,
  reason: Refusal,
): TurnEnd | undefined {
  if (end === undefined) return undefined
  return {
    ...end,
    events: end.events.map((event) =>
      event.type === "result"
        ? { ...event, subtype: reason.code, errors: [reason.message] }
        : event,
    ),
  }
}

function trustResult(reason: Refusal): ResultEvent {
  return {
    ...RESTART_RESULT,
    terminalReason: null,
    usage: { ...RESTART_RESULT.usage },
    subtype: reason.code,
    errors: [reason.message],
  }
}

/**
 * The `result` of a first turn whose worktree the runner could not make
 * (runner spec 5.12), with the last line of git.
 */
function worktreeResult(line: string): ResultEvent {
  return {
    ...RESTART_RESULT,
    terminalReason: null,
    usage: { ...RESTART_RESULT.usage },
    subtype: WORKTREE_FAILED,
    errors: [`The worktree of this thread could not be made: ${line}`],
  }
}

/** The cause of a start whose worktree folder was removed after a run. */
function worktreeGone(row: Pick<NewWorktree, "folder">): string {
  return `the folder ${row.folder} is gone. Unarchive the thread to make it again on its branch.`
}

const attachmentsRefusal: Refusal = {
  code: HOST_REFUSAL.attachments,
  message: "The agent of this thread takes no attachments yet.",
}

/** The files of a draft that passed the checks, or why they did not. */
type CheckedFiles =
  | { refs: AttachmentRef[]; refusal?: undefined }
  | { refusal: Refusal }

/**
 * The limits of a message (runner spec 5.9), before the queue sees the
 * draft: at most 100 references, each one a file of the store with a name
 * that the upload takes, and at most 80 MiB in all from the sizes of the
 * rows. The count goes first, so a long list never reaches the store. The
 * refs it gives take `kind` and `bytes` from the rows, never from the app.
 */
function checkFiles(
  store: Store,
  refs: readonly AttachmentRef[],
): CheckedFiles {
  const tooLarge: Refusal = {
    code: REFUSAL.attachmentsTooLarge,
    message: `A message can hold at most ${attachmentLimits.messageFiles} files and ${attachmentLimits.messageBytes / MIB} MiB.`,
  }
  if (refs.length > attachmentLimits.messageFiles) return { refusal: tooLarge }
  const rows = new Map(
    store.attachments
      .many(refs.map((ref) => ref.id))
      .map((row) => [row.id, row]),
  )
  let bytes = 0
  const checked: AttachmentRef[] = []
  for (const ref of refs) {
    const row = rows.get(ref.id)
    if (row === undefined) {
      return {
        refusal: {
          code: REFUSAL.attachmentUnknown,
          message: "An attachment names no file that this runner holds.",
        },
      }
    }
    if (!nameIsValid(ref.name)) {
      return {
        refusal: {
          code: REFUSAL.nameInvalid,
          message: `An attachment name has 1 to ${attachmentLimits.nameLength} characters, with no "/" and no control character, line separator or bidi control.`,
        },
      }
    }
    bytes += row.bytes
    checked.push({
      id: row.id,
      name: ref.name,
      kind: row.kind,
      bytes: row.bytes,
    })
  }
  return bytes > attachmentLimits.messageBytes
    ? { refusal: tooLarge }
    : { refs: checked }
}

/**
 * The draft as the log gets it: the checked refs in place of the ones the
 * app sent, and no `notes` field for an empty list. An empty list is no
 * notes (notes spec 5.2), so the entry leaves the field out.
 */
function withRefs(draft: Draft, refs: readonly AttachmentRef[]): Draft {
  const { notes, ...rest } = draft
  return {
    ...rest,
    ...(refs.length === 0 ? {} : { attachments: [...refs] }),
    ...(notes === undefined || notes.length === 0 ? {} : { notes }),
  }
}

/** One part of a batch of the driver sink, in the order of the calls. */
type SinkItem =
  | { kind: "event"; turn: string; event: StoredEventBody }
  | { kind: "live"; turn: string; delta: DeltaEvent }
  | { kind: "saved"; data: DriverData }

/** The approval update that closes an open approval with no answer. */
function closeApproval(approval: Approval): ApprovalUpdateEvent {
  approval.reply?.reject(new Error("The approval closed with no answer."))
  approval.reply = undefined
  return {
    type: "approval.update",
    id: approval.event.id,
    state: "cancelled",
    note: null,
  }
}

export function makeThreadHost(options: HostOptions): ThreadHost {
  const { store, thread, processes } = options
  const facts = emptyFacts()
  const kept = new Map<string, KeptCommand>()
  const readers = new Set<HostReader>()
  const opened = trackOpen()
  const changes = watchChanges()
  /** The owner pushes and pull requests that run, by command id. */
  const remoteGit = new Map<string, Promise<Receipt>>()
  /** The last draft of the owner, in memory only (owner git spec 6.2.3). */
  let gitDraft: GitDraft | null = null
  // Stops the model call of the draft that runs, when a new one replaces it.
  let draftStop: AbortController | null = null
  let closed = false
  let deleting = false
  let last: Promise<unknown> = Promise.resolve()
  let batch: SinkItem[] | null = null
  /**
   * The agent process that the driver table keeps, and the time that it
   * exited, once the driver told it. A turn runs in a new process, or in
   * the process of the turn before while a task of it lives (runner issue
   * 15). It stays kept after its turn ended while its group can still
   * exist: Claude Code stays open for a shell in the background. The driver
   * tells the end of the group (`exited`), and the row clears then.
   */
  let agent: { process: AgentProcess; exitedAt: number | null } | null = null
  /**
   * The entries that a step stages before the first entry of the queue: the
   * `thread.start` of a create, or the end of the cut turn of a resume. A
   * step whose queue call wrote nothing stages none of them.
   */
  let prelude: {
    turn?: string
    events: readonly { type: string }[]
    entries?: Entry[]
  } | null = null
  /** The stop of the agent, once the host stopped. */
  let halting: Promise<void> | null = null
  /** The restart check runs. */
  let recovering = false
  let recovery: Promise<void> = Promise.resolve()
  /** The last list of tasks of the driver. Not in the store. */
  let tasks: readonly ThreadTask[] = []
  /**
   * The tasks whose stop is out at the driver, by id, with the time it
   * went, until the driver answers or the task leaves the list. Not in the
   * store.
   */
  const stopping = new Map<string, number>()
  /** The options that wait for a new agent process. Not in the store. */
  let pending: readonly string[] = []
  /** The last slash commands of the driver. Not in the store. */
  let commands: readonly SlashCommand[] | null = null
  /** The mode that the agent reported last, and the turn it ran in. */
  let agentMode: { turn: string; mode: string } | null = null
  let buildMode: { turn: string; mode: string } | null = null
  /**
   * The worktree that the runner made, or makes, for this thread (runner
   * spec 5.12): from the store, or from the plan of the create before its
   * step commits the row.
   */
  let ownWorktree: StoredWorktree | null = store.worktree(thread)
  /**
   * The folder of the worktree existed once: a later missing folder was
   * removed (issue 14), not yet made.
   */
  let worktreeMade = ownWorktree !== null && existsSync(ownWorktree.folder)
  /** An archive or an unarchive runs its git steps. */
  let worktreeBusy = false
  /**
   * The lock steps that run beside the lane. A step that removes or makes
   * the worktree waits for them, so a late one cannot lock a folder that
   * goes, or unlock one that came again.
   */
  let lockSteps: Promise<void> = Promise.resolve()
  /** Each wait of an archive for the end of the turn that runs. */
  let turnWaits: (() => void)[] = []
  /** The changes of the worktree of the place, from the last read. */
  let worktreeView: ThreadWorktree | null = null
  /** A read of the changes of the worktree runs. */
  let readingWorktree = false
  /** A read was asked for while one ran. */
  let worktreeAgain = false
  /**
   * The state of the setup steps of the worktree (runner issue 30), or
   * null when the runner ran none since it started.
   */
  let setupState: ThreadSetup | null = null
  /** The setup steps that run, with the stop of their process group. */
  let setupRun: { stop: AbortController; done: Promise<void> } | null = null

  const log = store.log(thread)
  for (const entry of log?.entries ?? []) observe(facts, entry, thread)
  // `thread.start` never changes, so a name that the runner filled later is
  // in the row of the thread only.
  const filled = store.thread(thread)?.place.repository
  if (filled && !facts.place.repository) {
    facts.place = { ...facts.place, repository: filled }
  }
  // A turn that got past the make of the worktree: only a failed make ends
  // a turn with that subtype.
  // A run that started may have made it before a crash: a missing folder
  // then counts as removed, and an unarchive makes it.
  worktreeMade ||=
    ownWorktree !== null &&
    (facts.branchOf !== null ||
      facts.lastRunStart !== undefined ||
      (log?.entries ?? []).some(
        (entry) =>
          entry.event.type === "result" &&
          (entry.event as ResultEvent).subtype !== WORKTREE_FAILED,
      ))
  /**
   * What the restart rule needs of the log that the host read as it
   * opened, and the last seq that it covers. The rule runs first in the
   * lane, so a start with many threads reads each log once. The rule reads
   * the log again when it has a newer entry.
   */
  let openedLog: { id: string; seq: number; facts: LogFacts } | null =
    log === null
      ? null
      : {
          id: log.id,
          seq: log.entries.at(-1)?.seq ?? 0,
          facts: readLog(log.entries),
        }
  facts.seenSeq = store.seenSeq(thread) ?? 0
  facts.written = store.writtenTitle(thread)
  /** The last title that the agent gave its session before a turn succeeded. */
  let sessionTitle: string | null = null
  /**
   * The first good turn ended in this run of the runner, so a title can still
   * come. False for a thread from before: it keeps its title.
   */
  let titleOpen = false
  facts.section = store.sectionMarks(thread)
  /** The state name and the time it began (protocol 5.17). */
  let stateMark: StateMark | null = store.stateMark(thread)
  /** The store holds `stateMark`: a new thread has no row until its create. */
  let markStored = stateMark !== null
  /**
   * The restart rule ran. Until then the queue has no turn, so the name is
   * not yet known: a turn cut by a restart reads idle before its resume.
   */
  let settled = log === null
  for (const one of store.receipts(thread)) kept.set(one.command.id, one)
  const saved = store.driver(thread)

  // The steers that the agent did not read in the turn that ended last. A
  // stop reads them at once: `endTurn` comes after the job that stops.
  let unreadSteers: { turn: string; ids: readonly string[] } | null = null

  const sink: DriverSink = {
    event(turn, event) {
      if (closed) return
      toBatch({ kind: "event", turn, event })
    },
    live(turn, delta) {
      if (closed) return
      toBatch({ kind: "live", turn, delta })
    },
    saved(data) {
      if (closed) return
      toBatch({ kind: "saved", data })
    },
    ended(turn, outcome) {
      if (closed) return
      unreadSteers = { turn, ids: outcome.unread ?? [] }
      void serial(() => endTurn(turn, outcome)).catch(() => undefined)
    },
    approval(turn, request, withdrawn) {
      if (closed) return Promise.reject(new HostStopped(thread))
      return new Promise<ApprovalReply>((resolve, reject) => {
        void serial(async () =>
          ask(turn, request, { resolve, reject }, withdrawn),
        ).catch((error: unknown) => {
          reject(error instanceof Error ? error : new Error(String(error)))
        })
      })
    },
    question(turn, request) {
      if (closed) return Promise.reject(new HostStopped(thread))
      return new Promise<QuestionAnswer>((resolve, reject) => {
        void serial(async () =>
          askQuestion(turn, request, { resolve, reject }),
        ).catch((error: unknown) => {
          reject(error instanceof Error ? error : new Error(String(error)))
        })
      })
    },
    process(turn, pid) {
      if (closed) return
      // The driver names the turn. `queue.turn()` is still null while the
      // first query of a turn spawns its process: the queue records the
      // turn only when `start` resolves, so the host ended each new Claude
      // Code process at once.
      void serial(() => keepProcess(pid, turn)).catch(() => undefined)
    },
    exited(_turn, pid, end) {
      // A driver with a process for each turn tells this exit during the
      // stop of halt(). The host writes nothing after it closed, but the
      // exit still bounds the end of the group.
      if (closed) return exitedWhileHalting(pid, end)
      void serial(async () => processExited(pid, end)).catch(() => undefined)
    },
    begin(turn, model, origin) {
      if (closed) return Promise.resolve(false)
      return serial(() => beginTask(turn, origin, model)).catch(() => false)
    },
    tasks(list) {
      if (closed) return
      tasks = [...list]
      // A task that left the list can take no second stop.
      for (const id of stopping.keys()) {
        if (!tasks.some((task) => task.id === id)) stopping.delete(id)
      }
      options.onChange?.()
    },
    taskEnded(ended) {
      const event: TaskEndedEvent = { type: "task.ended", ...ended }
      tellTask(event)
    },
    taskStopped(stopped) {
      const event: TaskStoppedEvent = { type: "task.stopped", ...stopped }
      tellTask(event)
    },
    tasksEnded(ended) {
      if (closed || ended.tasks.length === 0) return
      void serial(async () => {
        if (facts.seq === 0) return
        const event: TasksEndedEvent = { type: "tasks.ended", ...ended }
        commit({}, [append(undefined, event)])
      }).catch(() => undefined)
    },
    pending(list) {
      if (closed) return
      const next = [...new Set(list)]
      if (
        next.length === pending.length &&
        next.every((option, i) => option === pending[i])
      ) {
        return
      }
      pending = next
      options.onChange?.()
    },
    mode(turn, mode) {
      // At once, not in the lane: the tool server reads it for the next
      // tool call of the same turn.
      if (closed) return
      agentMode = { turn, mode }
    },
    modeChanged(mode) {
      if (closed) return
      void serial(async () => followAgentMode(mode)).catch(() => undefined)
    },
    modelChanged(model) {
      if (closed) return
      void serial(async () => followAgentModel(model)).catch(() => undefined)
    },
    titled(text) {
      if (closed) return
      const title = cleanTitle(text)
      if (title === null) return
      if (facts.turnsDone > 0) writeTitle(title)
      // A title of a session command alone names no work.
      else if (facts.askedWork) sessionTitle = title
    },
    commands(list) {
      if (closed) return
      const next = cleanCommands(list)
      options.commandCache?.set(facts.provider, facts.place.folder, next)
      // Only a new list is news (the ACP agent of Claude does the same).
      if (commands !== null && sameCommands(commands, next)) return
      commands = next
      emit({ type: "state", state: state() })
      options.onChange?.()
    },
  }

  let driver: Driver | null = null
  let unavailable: string | undefined
  function loadDriver() {
    try {
      driver = options.makeDriver({
        thread,
        provider: facts.provider,
        place: facts.place,
        sink,
        data: (saved?.data as DriverData | null | undefined) ?? null,
        settings: settingsNow,
        trusted: folderTrusted,
        automation: () => facts.startedBy,
      })
      unavailable = undefined
    } catch (error) {
      if (!(error instanceof UnknownProvider)) throw error
      unavailable = error.message
    }
  }
  if (log !== null) loadDriver()
  // The list shows the changes of a worktree from the start of the runner.
  if (log !== null) {
    // A folder that the owner removed while the runner was off.
    findGone()
    keepLocked()
    readWorktreeChanges()
  }

  /** The agent in a log line of `cleanChoices`: the driver logs its name. */
  function agentLabel(): string {
    return driver?.agent ?? facts.provider
  }

  function effortFor(model: string, effort = facts.settings.effort) {
    const found = driver?.models.find((m) => m.value === model)
    if (found?.efforts === undefined) return undefined
    // The levels go into each state, as the models and the modes do.
    const levels = cleanChoices(
      found.efforts.map((value) => ({ value, label: value })),
      { agent: agentLabel(), list: "effort" },
    )
    return effortOption(
      { ...found, efforts: levels.map((level) => level.value) },
      effort,
    )
  }

  /**
   * The options that a turn runs in now: those of the thread, under the
   * ones that the message of the turn gave to it.
   */
  function settingsNow(): ThreadSettings & { ownerMode: string } {
    const own = facts.turnOptions
    // The owner sent the message of the turn, or steered the turn.
    const ownerAsks = facts.asked.words !== null
    if (own === null) {
      return { ...facts.settings, ownerMode: facts.ownerMode, ownerAsks }
    }
    const { options, mode } = own
    const model = options.model ?? facts.settings.model
    // A model with no effort takes its default, not the pick of the thread
    // for another model.
    const effort =
      options.model === undefined && options.effort === undefined
        ? facts.settings.effort
        : effortFor(model, options.effort ?? "")?.value
    return {
      model,
      ...(effort ? { effort } : {}),
      permissionMode: options.permissionMode ?? facts.settings.permissionMode,
      ownerMode: mode ?? facts.ownerMode,
      ownerAsks,
    }
  }

  /** Why the thread cannot run a turn in these options, or undefined. */
  function optionsProblem(options: TurnOptions): Refusal | undefined {
    if (driver === null) return undefined
    const { model, effort, permissionMode } = options
    if (![model, permissionMode].every((one) => valueFits(one ?? ""))) {
      return tooLongRefusal
    }
    const offered =
      !effort ||
      effortFor(model ?? facts.settings.model, effort)?.value === effort
    const known =
      permissionMode === undefined ||
      driver.modes.modes.some((one) => one.value === permissionMode)
    return offered && known ? undefined : optionRefusal
  }

  /**
   * Why no turn can start in the folder of the thread now, or null. A
   * thread with no folder runs in the home folder with the user settings
   * only, and needs no mark.
   */
  function untrusted(): Refusal | null {
    const folder = facts.place.folder
    if (folder === undefined) return null
    const trust = options.repositories.trusted(folder, ownWorktree)
    return trust.kind === "trusted" ? null : trustRefusal(trust)
  }

  /**
   * Makes the worktree of the thread before the driver starts a turn, when
   * its folder does not exist yet (runner spec 5.12, step 4). Null when the
   * folder is there, else the last line of git.
   */
  async function placeWorktree(): Promise<string | null> {
    const folder = facts.place.folder
    if (folder === undefined) return null
    if (ownWorktree === null) return borrowedGone()
    if (ownWorktree.removedAt !== null) return worktreeGone(ownWorktree)
    // Only the first run makes the worktree. Later, a missing folder was
    // removed, and a new branch from the old base would hide that.
    if (facts.branchOf !== null || facts.lastRunStart !== undefined) {
      return existsSync(ownWorktree.folder) ? null : worktreeGone(ownWorktree)
    }
    const row = ownWorktree
    let failure: string | null
    try {
      failure = await inFolder(row.folder, () => makeWorktree(row, folder))
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
    if (failure !== null) return failure
    // A retry of a first turn after a crash finds the worktree made: the
    // copy writes over no file, and the setup runs again.
    worktreeMade = true
    await setUpWorktree(ownWorktree)
    return null
  }

  /**
   * A child works in the worktree of its parent and has no row of it. After
   * an archive of the parent, no turn of it starts in the missing folder.
   */
  function borrowedGone(): string | null {
    const { folder, worktree } = facts.place
    if (worktree === undefined || folder === undefined) return null
    if (existsSync(folder)) return null
    return `the folder ${folder} is gone. Unarchive the thread that it belongs to.`
  }

  /** The threads that work in the worktree, this one first. */
  function holders(): string[] {
    return [thread, ...store.worktreeSharers(thread)]
  }

  /** A thread of the worktree that is not archived still needs the folder. */
  function folderInUse(): boolean {
    return store
      .worktreeSharers(thread)
      .some((one) => store.thread(one)?.archived === false)
  }

  /** The other threads in the folder of the worktree. */
  async function othersIn(row: StoredWorktree): Promise<ThreadHost[]> {
    return (await options.hostsIn?.(row.folder)) ?? []
  }

  /** The refusal of a step that removes the folder while `other` works there. */
  function folderWorks(other: ThreadHost, then: string): Refusal {
    const { title } = other.facts()
    const name = `Another thread${title ? ` (${title})` : ""}`
    return {
      code: REFUSAL.turnRunning,
      // A wait for the owner has no end of its own.
      message: other.asksOwner()
        ? `${name} waits for your answer in the worktree folder of this thread. Answer it or stop it, then ${then}.`
        : `${name} works in the worktree folder of this thread. Wait for it or stop it, then ${then}.`,
    }
  }

  /** The refusal of git work of the owner in a worktree that was removed. */
  function folderGone(): Refusal | null {
    const { folder } = facts.place
    if (folder === undefined || existsSync(folder)) return null
    if (ownWorktree === null && facts.place.worktree === undefined) return null
    // The first run did not make the folder yet.
    if (ownWorktree?.removedAt === null && !worktreeMade) return null
    return {
      code: REFUSAL.worktreeGone,
      message: `The worktree folder ${folder} is gone. Unarchive the thread that it belongs to, then try again.`,
    }
  }

  /** The row in the store changed, for this thread and each sharer. */
  function setWorktree(row: StoredWorktree) {
    ownWorktree = row
    options.onWorktree?.(store.worktreeSharers(thread))
    options.onChange?.()
  }

  /**
   * Finds a worktree folder that the owner removed by hand (runner issue
   * 14): the row gets the time, git forgets the worktree, and the summary
   * shows `removed`. A new message then gets `worktree_gone`, and an
   * unarchive makes the folder again.
   */
  function findGone() {
    const row = ownWorktree
    if (row === null || row.removedAt !== null || !worktreeMade) return
    // An archive removes the folder itself, and writes the row after git.
    if (worktreeBusy) return
    if (existsSync(row.folder)) return
    const removedAt = Date.now()
    store.changeWorktree(thread, { removedAt })
    const all = holders()
    lockSteps = lockSteps.then(() =>
      forgetWorktree(row.main, row.folder, all).catch(() => undefined),
    )
    setWorktree({ ...row, removedAt })
  }

  /**
   * Locks the worktree at the start of the runner: one from before the lock,
   * and one whose lock did not come. A lock that is there stays, with its
   * reason. A failure is only logged, as the lock guards the folder and the
   * thread works with none.
   */
  function keepLocked() {
    const row = ownWorktree
    if (row === null || row.removedAt !== null) return
    if (!existsSync(row.folder)) return
    lockSteps = lockWorktree(row.main, row.folder, thread)
      .catch((error: unknown) =>
        error instanceof Error ? error.message : String(error),
      )
      .then((failure) => {
        if (failure === null || closed || ownWorktree?.removedAt != null) return
        console.log(
          `The worktree ${row.folder} of the thread ${thread} has no lock: ${failure}`,
        )
      })
  }

  /**
   * The changes of the worktree for the summary, with `removed` and the
   * state of the setup. A new worktree shows its setup before the first
   * read of its changes, with no change.
   */
  function worktreeSummary(): ThreadWorktree | null {
    if (ownWorktree === null) return null
    const setup = setupState === null ? {} : { setup: setupState }
    if (ownWorktree.removedAt === null) {
      if (worktreeView === null) {
        return setupState === null
          ? null
          : { changed: 0, ahead: null, removed: false, ...setup }
      }
      return { ...worktreeView, ...setup }
    }
    return {
      changed: worktreeView?.changed ?? 0,
      ahead: worktreeView?.ahead ?? null,
      removed: true,
      ...setup,
    }
  }

  function setSetup(state: ThreadSetup) {
    if (setupState === state) return
    setupState = state
    options.onChange?.()
  }

  /**
   * The setup of a worktree that the runner just made (runner issue 30,
   * items 1 to 4): the copy of the ignored files that `.worktreeinclude`
   * names, which the caller awaits, then the setup steps in the background,
   * when the owner approved their hash. A failed copy or step does not stop
   * the thread.
   */
  async function setUpWorktree(row: StoredWorktree): Promise<void> {
    const copy = await copyIncluded(row.main, row.folder).catch(
      (error: unknown) => ({
        kind: "refused" as const,
        reason: error instanceof Error ? error.message : String(error),
      }),
    )
    if (copy.kind === "refused") {
      console.log(
        `The worktree of the thread ${thread} got no copy of the files of ${INCLUDE_FILE}: ${copy.reason}`,
      )
    } else if (copy.kind === "copied" && copy.skipped.length > 0) {
      console.log(
        `The worktree of the thread ${thread} skipped ${copy.skipped.length} files of ${INCLUDE_FILE}: ${copy.skipped.slice(0, 5).join("; ")}`,
      )
    }
    if (closed) return
    startSetup(row)
  }

  /** Starts the setup steps of the worktree, when the owner approved them. */
  function startSetup(row: StoredWorktree) {
    const approval = options.repositories.setup(row.main)
    if (approval.kind !== "approved") {
      const why =
        approval.kind === "none"
          ? null
          : approval.kind === "invalid"
            ? approval.error
            : "The owner has not approved this setup script on the machine that runs the agents."
      if (why !== null)
        logSetupLine(options.setupLogs, thread, `# skipped: ${why}`)
      setSetup("skipped")
      return
    }
    const stop = new AbortController()
    setSetup("running")
    const done = runSetup({
      setup: approval.setup,
      main: row.main,
      worktree: row.folder,
      branch: row.branch,
      thread,
      logs: options.setupLogs,
      signal: stop.signal,
    })
      .catch((error: unknown) => {
        console.error(`The setup of the thread ${thread} failed.`, error)
        return "failed" as const
      })
      .then((end) => {
        if (setupRun?.stop === stop) setupRun = null
        if (closed && end === "stopped") return
        setSetup(end === "done" ? "done" : "failed")
      })
    setupRun = { stop, done }
  }

  /**
   * Stops the setup steps that run, with their process group (runner issue
   * 30, item 4): at an archive, a delete and the stop of the host.
   */
  async function stopSetup(): Promise<void> {
    const running = setupRun
    if (running === null) return
    running.stop.abort()
    await running.done
  }

  /** Resolves when no turn runs, or when the host stops. */
  function noTurn(): Promise<void> {
    if (closed || queueState.turn === null) return Promise.resolve()
    return new Promise((resolve) => turnWaits.push(resolve))
  }

  function endTurnWaits() {
    const waits = turnWaits
    turnWaits = []
    for (const wait of waits) wait()
  }

  /**
   * An archive of a worktree thread (runner issue 14). It waits for the end
   * of the turn that runs outside the lane, as the end of the turn is a job
   * of the lane. Then its job runs when no turn runs: a queued message that
   * started a turn at the end of the last one runs first.
   */
  async function archiveCommand(command: Command): Promise<Receipt> {
    for (;;) {
      // A turn that waits for an answer of the owner would hold the archive
      // with no end, so the owner answers or stops it first.
      if (queueState.turn !== null && asksOwner()) {
        return refused(command, {
          code: REFUSAL.turnRunning,
          message:
            "A turn waits for your answer. Answer it or stop the turn, then archive the thread.",
        })
      }
      await noTurn()
      if (queueState.turn !== null && asksOwner()) continue
      const receipt = await serial(async () =>
        queueState.turn === null ? run(command) : null,
      )
      if (receipt !== null) return receipt
    }
  }

  /** An approval or a question of the thread waits for the owner. */
  function asksOwner(): boolean {
    for (const approval of facts.approvals.values()) {
      if (approval.reply !== undefined) return true
    }
    for (const question of facts.questions.values()) {
      if (question.reply !== undefined) return true
    }
    return false
  }

  /** Runs the git steps of an archive or an unarchive. */
  async function busy<T>(work: () => Promise<T>): Promise<T> {
    worktreeBusy = true
    try {
      return await work()
    } finally {
      worktreeBusy = false
    }
  }

  /**
   * The archive of the worktree (spec 5.12, "The lifetime"): the background
   * tasks end, the changes go into a snapshot, and the folder goes. The
   * branch stays. A worktree with too much untracked data keeps its folder,
   * and the thread is archived. A snapshot that fails keeps the folder and
   * refuses the archive, so the thread stays as it was (spec rule 10).
   */
  function archiveWorktree(
    command: Command,
    event: ThreadUpdateEvent,
    row: StoredWorktree,
  ): Promise<Receipt> {
    return busy(() => archiveSteps(command, event, row))
  }

  async function archiveSteps(
    command: Command,
    event: ThreadUpdateEvent,
    row: StoredWorktree,
  ): Promise<Receipt> {
    // The archive of the last thread that uses the folder takes it, and only
    // when no thread works there: an archived one and a child can too. A turn
    // that starts from here on waits for this job (`folderFree`).
    const keeps = folderInUse()
    const others = keeps ? [] : await othersIn(row)
    const worker = others.find((other) => other.working())
    // A push runs outside the lane, so the archive did not wait for it.
    if (worker !== undefined || (!keeps && gitRuns > 0)) {
      const receipt = refused(
        command,
        worker === undefined
          ? {
              code: REFUSAL.turnRunning,
              message:
                "A push of this thread still runs in its worktree folder. Wait for it, then archive the thread.",
            }
          : folderWorks(worker, "archive the thread"),
      )
      keepReceipt(command, receipt)
      return receipt
    }
    // A dev server never ends by itself.
    await driver?.endTasks().catch(() => undefined)
    if (keeps) return writeEntry(command, event, { archived: true })
    // The setup steps end first, so no process writes the folder.
    await Promise.all([
      stopSetup(),
      ...others.map((other) => other.leaveFolder()),
    ])
    // The checks below run git: a folder that the trust rule refuses keeps
    // its files, with no git run.
    const trust = options.repositories.trusted(row.folder, ownWorktree)
    if (trust.kind !== "trusted") {
      console.log(
        `The worktree ${row.folder} of the thread ${thread} stays: ${trustRefusal(trust).message}`,
      )
      return writeEntry(command, event, { archived: true })
    }
    const tooMuch = await cannotKeep(row.folder).catch((error: unknown) =>
      error instanceof Error ? error.message : String(error),
    )
    if (tooMuch !== null) {
      console.log(
        `The worktree ${row.folder} of the thread ${thread} stays: ${tooMuch}`,
      )
      return writeEntry(command, event, { archived: true })
    }
    await lockSteps
    // The owner locked the folder for a reason of their own: it stays, as at
    // the size limit.
    const all = holders()
    const lock = await readLock(row.main, row.folder, all).catch(() => null)
    if (lock?.kind === "other") {
      console.log(
        `The worktree ${row.folder} of the thread ${thread} stays: another lock holds it (${lock.reason || "no reason"}).`,
      )
      return writeEntry(command, event, { archived: true })
    }
    const snapshot = await takeSnapshot(row.folder, thread, all.slice(1)).catch(
      (error: unknown) => ({
        error: error instanceof Error ? error.message : String(error),
      }),
    )
    if ("error" in snapshot) {
      const receipt = refused(command, {
        code: REFUSAL.worktreeFailed,
        message: `The changes of the worktree could not be kept, so the folder stays. Its background tasks ended. ${snapshot.error}`,
      })
      keepReceipt(command, receipt)
      return receipt
    }
    const removal = await removeWorktree(row.main, row.folder, all).catch(
      (error: unknown) =>
        error instanceof Error ? error.message : String(error),
    )
    if (removal !== null) {
      console.log(
        `The worktree ${row.folder} of the thread ${thread} stays: ${removal}`,
      )
      return keepFolder(command, event, row, snapshot.commit)
    }
    const change = { snapshot: snapshot.commit, removedAt: Date.now() }
    const receipt = writeEntry(command, event, {
      archived: true,
      worktree: change,
    })
    setWorktree({ ...row, ...change })
    return receipt
  }

  /**
   * An archive whose removal failed. A removal that failed half way removed
   * some files, so the snapshot goes back over the whole folder, and the
   * thread is archived with its folder, as at the size limit. A folder that
   * git can no longer read counts as removed: the ref stays, and an
   * unarchive makes the folder again from it. Its lock goes, so nothing but
   * the files stays.
   */
  async function keepFolder(
    command: Command,
    event: ThreadUpdateEvent,
    row: StoredWorktree,
    commit: string | null,
  ): Promise<Receipt> {
    const back =
      commit === null
        ? null
        : await putBack(row.folder, commit).catch((error: unknown) =>
            error instanceof Error ? error.message : String(error),
          )
    if (back === null) {
      if (commit !== null) await dropSnapshots(row.main)
      return writeEntry(command, event, { archived: true })
    }
    console.log(
      `The snapshot ${commit} of the thread ${thread} did not go back over its folder, and its ref stays: ${back}`,
    )
    await unlockWorktree(row.main, row.folder, holders()).catch(() => undefined)
    const change = { snapshot: commit, removedAt: Date.now() }
    const receipt = writeEntry(command, event, {
      archived: true,
      worktree: change,
    })
    setWorktree({ ...row, ...change })
    return receipt
  }

  /**
   * The unarchive of a removed worktree (spec 5.12, "The lifetime"): the
   * folder comes again on its branch, and the paths that the snapshot
   * changed come back. A path that a commit after the archive changed too
   * keeps the file of the branch, and the ref stays for it.
   */
  function unarchiveWorktree(
    command: Command,
    event: ThreadUpdateEvent,
    row: StoredWorktree,
  ): Promise<Receipt> {
    return busy(() => unarchiveSteps(command, event, row))
  }

  async function unarchiveSteps(
    command: Command,
    event: ThreadUpdateEvent,
    row: StoredWorktree,
  ): Promise<Receipt> {
    const place = facts.place.folder ?? row.folder
    // The steps below run git in the main checkout: a repository that the
    // trust rule refuses gets no git run. The rule of a worktree with no
    // folder is the one of its main checkout.
    const trust = options.repositories.trusted(row.folder, row)
    if (trust.kind !== "trusted") {
      const receipt = refused(command, trustRefusal(trust))
      keepReceipt(command, receipt)
      return receipt
    }
    await lockSteps
    // A folder that the owner removed is still listed until a prune.
    await forgetWorktree(row.main, row.folder, holders()).catch(() => undefined)
    // A crash after the removal and before the row write leaves only the
    // ref, on the HEAD of the archive. A ref on another commit is one that
    // an earlier unarchive kept, whose files the owner saw already.
    const snapshot =
      row.snapshot ??
      (await crashSnapshot(row.main, row.branch, thread).catch(() => null))
    // A branch that the owner deleted starts again from the parent of the
    // snapshot, so the commits of the thread stay on it.
    const from =
      snapshot === null
        ? row
        : {
            ...row,
            base: (await snapshotParent(row.main, snapshot)) ?? row.base,
          }
    const failure = await makeWorktree(from, place).catch((error: unknown) =>
      error instanceof Error ? error.message : String(error),
    )
    if (failure !== null) {
      const receipt = refused(command, {
        code: REFUSAL.worktreeFailed,
        message: `The worktree of this thread could not be made again: ${failure}`,
      })
      keepReceipt(command, receipt)
      return receipt
    }
    worktreeMade = true
    let kept: string | null = null
    if (snapshot !== null) {
      const restored = await restoreSnapshot(row.folder, snapshot).catch(
        (error: unknown) => ({
          error: error instanceof Error ? error.message : String(error),
        }),
      )
      if ("error" in restored) {
        kept = snapshot
        console.log(
          `The snapshot ${snapshot} of the thread ${thread} was not put back, and its ref stays: ${restored.error}`,
        )
      } else if (restored.kept.length > 0) {
        kept = snapshot
        console.log(
          `The thread ${thread} keeps the file of its branch for ${restored.kept.join(", ")}: a commit after the archive changed them too. The commit ${snapshot} keeps the archived files.`,
        )
      } else if (!(await onBranch(row.folder, snapshot))) {
        // The branch no longer holds the commit the snapshot started from:
        // the ref is the last one that reaches the commits of the thread.
        kept = snapshot
        console.log(
          `The branch of the thread ${thread} no longer holds the parent of its snapshot, so the ref of the commit ${snapshot} stays.`,
        )
      } else {
        const left = await dropSnapshots(row.main)
        if (left !== null) console.log(`The ref of ${thread} stays: ${left}`)
      }
    }
    // The archive kept no ignored file (issue 14), so the copy and the
    // setup run again (issue 30, item 6). The copy writes over no file of
    // the snapshot.
    const copy = await copyIncluded(row.main, row.folder).catch(() => null)
    if (copy?.kind === "refused") {
      console.log(
        `The worktree of the thread ${thread} got no copy of the files of ${INCLUDE_FILE}: ${copy.reason}`,
      )
    }
    const change = { snapshot: kept, removedAt: null }
    const receipt = writeEntry(command, event, {
      archived: false,
      worktree: change,
    })
    const made = { ...row, ...change }
    setWorktree(made)
    readWorktreeChanges()
    if (!closed) startSetup(made)
    return receipt
  }

  /** Deletes the ref of the snapshot of each thread of the worktree. */
  async function dropSnapshots(main: string): Promise<string | null> {
    let failure: string | null = null
    for (const one of holders()) {
      failure = (await deleteSnapshot(main, one)) ?? failure
    }
    return failure
  }

  /**
   * Removes the folder and the ref of the worktree of a deleted thread
   * (spec 5.12). The branch stays: a pull request may need it. The owner
   * asked for the delete, so a step that fails is logged, and the delete
   * goes on. A folder that stays has no thread any more, so the lock of the
   * thread goes: the owner can remove it by hand. The folder stays for each
   * other thread of the worktree, also for one in the archive.
   */
  async function dropWorktree(row: StoredWorktree) {
    await lockSteps
    const [sharer] = store.worktreeSharers(thread)
    if (sharer !== undefined) {
      // The folder, or its snapshot, is theirs now. Only the lock and the ref
      // of this thread go.
      if (existsSync(row.folder)) {
        await unlockWorktree(row.main, row.folder, thread)
        await lockWorktree(row.main, row.folder, sharer)
      }
      await deleteSnapshot(row.main, thread)
      return
    }
    // One that started since the check of the delete.
    const worker = (await othersIn(row)).find(
      (other) => other.working() && other.facts().parent !== thread,
    )
    const removal = existsSync(row.folder)
      ? worker === undefined
        ? await removeWorktree(row.main, row.folder, thread)
        : `the thread ${worker.thread} works there`
      : (await forgetWorktree(row.main, row.folder, thread), null)
    if (removal !== null) {
      console.log(`The worktree ${row.folder} stays: ${removal}`)
      await unlockWorktree(row.main, row.folder, thread)
    }
    const left = await deleteSnapshot(row.main, thread)
    if (left !== null) console.log(`The ref of ${thread} stays: ${left}`)
  }

  /**
   * Reads the changes of the worktree of the place (runner spec 5.12). It
   * runs beside the lane, one read at a time, and a new count shows in the
   * list. A folder that is gone sets `removed` (issue 14).
   */
  function readWorktreeChanges() {
    const folder = facts.place.folder
    if (facts.place.worktree === undefined || folder === undefined) return
    if (readingWorktree) {
      // A turn ended while a read ran: read once more after it.
      worktreeAgain = true
      return
    }
    readingWorktree = true
    worktreeAgain = false
    void readWorktree(folder)
      .then((read) => {
        if (closed) return
        if (read === null) {
          findGone()
          return
        }
        const next = { ...read, removed: false }
        if (
          worktreeView !== null &&
          worktreeView.changed === next.changed &&
          worktreeView.ahead === next.ahead
        ) {
          return
        }
        worktreeView = next
        options.onChange?.()
      })
      .catch(() => undefined)
      .finally(() => {
        readingWorktree = false
        if (worktreeAgain && !closed) readWorktreeChanges()
      })
  }

  function folderTrusted(): boolean {
    return facts.place.folder !== undefined && untrusted() === null
  }

  function needDriver(): Driver {
    if (driver === null) throw new Error(`The thread ${thread} has no driver.`)
    return driver
  }

  /**
   * The draft as the driver gets it (notes spec 5.8, runner spec 5.9): the
   * notes block after its text, made from its notes and the place of each
   * one in the log, and a copy of each of its files. Every driver gets the
   * same text, after the reference blocks that the queue added. The queue
   * and the log keep the draft without them (notes spec rule 2).
   */
  async function withCopies(message: Draft): Promise<DriverDraft> {
    const notes = message.notes ?? []
    const placed: Draft =
      notes.length === 0
        ? message
        : {
            ...message,
            text: withNotes(
              message.text,
              notes,
              notePlaces(notes, store.log(thread)?.entries ?? []),
            ),
          }
    const refs = message.attachments ?? []
    if (refs.length === 0 || options.copies === undefined) return placed
    return { ...placed, files: await options.copies.files(thread, refs) }
  }

  // The steers that a crash cut before the agent read them go first, as at
  // the end of a turn. `recover` writes their `steer.drop` entries.
  const savedQueue = [
    ...Array.from(facts.steers.values(), (steer) => steer.queued),
    ...(store.queue(thread)?.queued ?? []),
  ]
  /** The git commands of the owner that run in the folder. */
  let gitRuns = 0
  /** See `ThreadHost.starting`. */
  let starting = false
  const queue = makeQueue({
    driver: {
      get modes() {
        return needDriver().modes
      },
      get models() {
        return needDriver().models
      },
      // A job that the close lets drain must start no turn: `halt` read the
      // turn once, so nothing would stop it (issue 07, item 1).
      // A queued message starts its turn after the command that sent it,
      // so the trust check runs again here (runner spec 5.11).
      start: async (turn, message, setup, from) => {
        if (closed) throw new HostStopped(thread)
        starting = true
        const draft = await withCopies(message)
        // An archive or a delete that removes the folder now ends first.
        if (facts.place.folder !== undefined) {
          await folderFree(facts.place.folder)
        }
        if (closed) throw new HostStopped(thread)
        // After the copies, so a mark taken back while they run stops it.
        const reason = untrusted()
        if (reason !== null) throw new StartRefused(reason, trustResult(reason))
        // The worktree comes after the trust check of its main checkout, as
        // its make runs git there. A failure ends the turn that it would
        // start, so `turn.retry` tries again.
        const failure = await placeWorktree()
        if (closed) throw new HostStopped(thread)
        if (failure !== null) {
          sink.ended(turn, { result: worktreeResult(failure) })
          return
        }
        // Again, now that the folder of the worktree exists.
        const after = untrusted()
        if (after !== null) throw new StartRefused(after, trustResult(after))
        // The driver reads its options and its tools as it starts the turn.
        const { turnOptions: before, startedBy } = facts
        facts.turnOptions = ownOptions(turn, setup.options)
        facts.startedBy = automationOf(from)
        try {
          return await needDriver().start(turn, draft, setup)
        } catch (error) {
          facts.turnOptions = before
          facts.startedBy = startedBy
          throw error
        }
      },
      resume: async (turn, data, note) => {
        if (closed) throw new HostStopped(thread)
        const reason = untrusted()
        if (reason !== null) throw new Error(reason.message)
        if (ownWorktree !== null && !existsSync(ownWorktree.folder)) {
          throw new Error(worktreeGone(ownWorktree))
        }
        const gone = ownWorktree === null ? borrowedGone() : null
        if (gone !== null) throw new Error(gone)
        return needDriver().resume(turn, data, note)
      },
      steer: async (turn, message) =>
        needDriver().steer(turn, await withCopies(message)),
      stop: async (turn) => {
        await needDriver().stop(turn)
        return unreadSteers?.turn === turn ? unreadSteers.ids : []
      },
    },
    append(turn, event) {
      // The create stages `thread.start` only when its first message
      // started, so a refused create stages nothing.
      if (prelude !== null && prelude.entries === undefined) {
        const { turn: own, events } = prelude
        prelude.entries = events.map((event) => append(own, event))
      }
      return store.lane(thread).append(turn, event)
    },
    from: {
      // The turn comes from the restart outcome (recover), never from the
      // saved queue.
      turn: null,
      queued: savedQueue,
      kept: [...kept.values()],
    },
    ...(options.titleOf === undefined ? {} : { titleOf: options.titleOf }),
    forks: () => driver?.fork !== undefined,
    held: () => options.held?.() ?? false,
    ...(options.now === undefined ? {} : { now: options.now }),
    logSeq: () => facts.seq,
  })
  let queueState: QueueState = {
    turn: null,
    queued: savedQueue,
  }
  // The ids of the queue at a queued start that failed. Nothing starts it
  // again until a turn starts, a new message joins the queue, "Take new
  // runs" (a pause toggle) runs, or the runner starts again with new runs
  // not paused (not for a thread that waits for the owner). So a wait of a
  // parent does not hold for it, as Codex treats an errored agent as final.
  let failedIds: ReadonlySet<string> | null = null
  function markFailed(queue: QueueState) {
    failedIds = new Set(queue.queued.map((queued) => queued.id))
  }

  // One job at a time, in the order of the calls (rule 3). A job that
  // throws does not stop the jobs after it, unless it staged entries: then
  // the step failed, and the host stops as after a failed commit (rule 2).
  function serial<T>(work: () => Promise<T>): Promise<T> {
    // A job after the open batch closes it: a later sink call goes after
    // this job.
    batch = null
    const result = last.then(async () => {
      if (closed) throw new HostStopped(thread)
      try {
        return await work()
      } catch (error) {
        if (!closed) {
          const lane = store.lane(thread)
          if (lane.staged > 0) {
            lane.abort()
            fail(error)
          }
        }
        throw error
      }
    })
    last = result.catch(() => undefined)
    return result
  }

  function toBatch(item: SinkItem) {
    if (batch !== null) {
      batch.push(item)
      return
    }
    const items: SinkItem[] = [item]
    void serial(() => flush(items)).catch(() => undefined)
    batch = items
  }

  function emit(frame: HostFrame) {
    opened.see(frame)
    for (const reader of readers) reader(frame)
  }

  function stateName(): ThreadState["state"] {
    // A stopped host shows as failed until a new host takes the thread.
    if (closed) return "failed"
    const turn = queueState.turn
    const waiting = [
      ...facts.approvals.values(),
      ...facts.questions.values(),
    ].some((wait) => wait.state === "open" && wait.turn === turn)
    if (turn !== null) return waiting ? "waiting" : "running"
    return unavailable !== undefined || lastTurnFailed(facts.summary.ends)
      ? "failed"
      : "idle"
  }

  /**
   * The time that the state got its name now, by the runner clock. A new
   * name starts a new time, and the store keeps it beside the name, so a
   * restart that keeps the name keeps the time (protocol 5.17). Not an
   * entry: it writes outside the lane, as the seen mark does.
   */
  function stateSince(): number {
    if (!settled && stateMark !== null) return stateMark.since
    const name = stateName()
    if (stateMark?.name !== name) {
      stateMark = { name, since: store.now() }
      markStored = false
    }
    if (!markStored && !closed && !deleting) {
      markStored = store.setStateMark(thread, stateMark)
    }
    return stateMark.since
  }

  function state(): ThreadState {
    // While a turn runs in its own options, the picks show those.
    const now = settingsNow()
    const effort = effortFor(now.model, now.effort)
    const turn = queueState.turn
    const name = stateName()
    stateSince()
    // A message waits for "Take new runs", so the banner can say why
    // nothing runs (runner spec 5.14).
    const paused =
      turn === null &&
      queueState.queued.length > 0 &&
      (options.held?.() ?? false)
    return {
      ...(unavailable !== undefined && { reason: unavailable }),
      ...(unavailable === undefined && paused && { reason: PAUSED_REASON }),
      state: name,
      can: {
        send: {
          whileBusy: driver?.steers === true ? "steer" : "queue",
          interrupt: true,
        },
        cancel: turn !== null,
        approvals: true,
        attachments: driver?.attachments === true ? attachmentsCan : false,
        ...(driver?.fork === undefined ? {} : { branch: true }),
      },
      options: [
        {
          id: "permissionMode",
          label: "Mode",
          value: now.permissionMode,
          choices: withValue(driver?.modes.modes ?? [], now.permissionMode, {
            agent: agentLabel(),
            list: "mode",
          }),
        },
        {
          id: "model",
          label: "Model",
          value: now.model,
          choices: withValue(driver?.models ?? [], now.model, {
            agent: agentLabel(),
            list: "model",
          }),
        },
        ...(effort ? [effort] : []),
      ],
      queued: queueState.queued,
      ...changesField(),
      ...commandsField(),
      ...(gitDraft === null ? {} : { gitDraft }),
    }
  }

  /**
   * The changes of the place (thread protocol spec 5.3). They read beside
   * the lane, and only while a reader has the stream open, so they never
   * hold a turn. A new list sends the state again. Not in the log.
   */
  function watchChanges() {
    return makeChangesWatch({
      folder: () => facts.place.folder,
      changed: () => {
        if (!closed) emit({ type: "state", state: state() })
      },
      ...(options.changesTiming ? { timing: options.changesTiming } : {}),
    })
  }

  function changesField(): Pick<ThreadState, "changes" | "changesError"> {
    const now = changes.current()
    if (now === null) return {}
    // Only next to `changes` (spec 5.3).
    const failure = changes.failure()
    const error = failure === null ? {} : { changesError: { ...failure } }
    // With no owner git, the app shows no git step (owner git spec 5.2).
    if (now === "reading" || options.git !== undefined) {
      return { changes: now, ...error }
    }
    const { ahead: _ahead, head: _head, ...rest } = now
    return { changes: rest, ...error }
  }

  function commandsField(): Pick<ThreadState, "commands"> {
    const list =
      commands ?? options.commandCache?.get(facts.provider, facts.place.folder)
    return list === undefined ? {} : { commands: [...list] }
  }

  /**
   * Stops the host and the agent of its driver: the turn that the driver
   * runs, then the process group that the host keeps. The turn comes from
   * the queue, which knows a turn that a failed commit did not write. The
   * sink takes no call from here on, except the exit of the agent
   * (`exitedWhileHalting`), which the end of its group reads.
   */
  function halt(): Promise<void> {
    closed = true
    endTurnWaits()
    // The setup steps end with the host, and with a delete (issue 30).
    setupRun?.stop.abort()
    draftStop?.abort()
    tasks = []
    stopping.clear()
    pending = []
    // A host that stopped keeps no open state from before the stop.
    opened.clear()
    changes.stop()
    const setupDone = setupRun?.done
    halting ??= (async () => {
      // A delete removes the worktree next: the steps end first.
      await setupDone
      for (const approval of facts.approvals.values()) {
        approval.reply?.reject(new HostStopped(thread))
        approval.reply = undefined
      }
      for (const question of facts.questions.values()) {
        question.reply?.reject(new HostStopped(thread))
        question.reply = undefined
      }
      const running = queue.turn()
      if (running !== null && driver !== null) {
        await driver.stop(running).catch(() => undefined)
      }
      // A task in the background ends with the thread or the runner
      // (runner issue 15): its process outlives the stop of the turn.
      await driver?.endTasks().catch(() => undefined)
      await endKept()
    })()
    return halting
  }

  /**
   * Ends the process group that the host keeps, after the stop of the
   * turn. The stop ends the turn only: a driver with one agent process for
   * the thread keeps it for the next turn, and the process of an ended turn
   * can still run for a shell in the background. No turn of the runner owns
   * it any more, so it ends here, also at a close. A group that the driver
   * told gone is not kept, and its exit bounds the end of what it left.
   * The host writes nothing after it closed, so the row of the driver table
   * stays: the start-time check of the restart check skips a group whose
   * id another process took, and it ends what a failed end here left, with
   * the shell records that the row keeps from the sweep.
   */
  async function endKept() {
    const own = agent
    if (own === null) return
    agent = null
    await endAgent(own).catch(() => false)
  }

  /**
   * Stores the failed mark of a host that the restart check stops, before
   * the halt: the next start that fails again keeps the time of this stop.
   * When the `restart.failed` entry is lost, the "Failed" push keys
   * on that time, so a new time at each start would push "Failed" again.
   */
  function markCheckFailed(error: unknown) {
    // A good start of an idle thread stores the mark `idle` with a new
    // time, which ends a row of failed starts: a failed start after it is a
    // new fact. A mark from before the last `restart.failed` entry, as when
    // its write failed, ends nothing.
    const before = stateMark
    if (stateMark?.name !== "failed") {
      stateMark = { name: "failed", since: store.now() }
    }
    markStored = false
    try {
      markStored = store.setStateMark(thread, stateMark)
    } catch {
      // The mark is lost, and the error of the check still throws.
    }
    // The thread shows why it stopped: one `restart.failed` entry with no
    // turn. The lane writes it, not `commit`, which calls `fail` on an
    // error. When the store is the fault, this write fails too, and the
    // stop stays with no entry.
    try {
      const last = store
        .log(thread)
        ?.entries.findLast(
          (entry) =>
            entry.event.type !== "thread.update" &&
            entry.event.type !== "reminder",
        )
      const rowGoesOn =
        last?.event.type === "restart.failed" &&
        (before === null || before.name === "failed" || before.since <= last.at)
      if (last === undefined || rowGoesOn) return
      let lane = store.lane(thread)
      if (lane.staged > 0) {
        lane.abort()
        lane = store.lane(thread)
      }
      const reason = scrubSecrets(
        (error instanceof Error ? error.message : String(error)).split(
          "\n",
        )[0] ?? "",
        process.env,
      ).slice(0, RESTART_REASON_MAX)
      const failed: RestartFailedEvent = {
        type: "restart.failed",
        ...(reason === "" ? {} : { reason }),
      }
      const entry = lane.append(undefined, failed)
      lane.commit()
      observe(facts, entry, thread)
      emit({ type: "entry", entry })
      options.onChange?.()
    } catch {
      // The entry is lost, and the error of the check still throws.
    }
  }

  function fail(error: unknown, { resume = true } = {}): never {
    console.error(
      `A step of the thread ${thread} failed, so its host stops.`,
      error,
    )
    if (recovering && !closed) markCheckFailed(error)
    const stopped = halt()
    options.onFail?.({ error, stopped, recovering, resume })
    throw error
  }

  /** The last `seq` of news in the thread, as its summary gives it. */
  const newsSeq = () => placeOf(facts.listPlace, stateName()).newsSeq

  /**
   * The section marks that a write changes, or undefined. News after a settle
   * ended it already (`sectionOf`), so the write drops the old mark. A
   * command of the owner that starts or continues a turn ends the snooze.
   */
  function sectionAfter(step: StepWrite): SectionMarks | undefined {
    const { settled, snooze } = facts.section
    const news = settled !== null && newsSeq() > settled.seq
    const awake = snooze !== null && isOwnerTurn(step.receipt)
    if (!news && !awake) return undefined
    return {
      ...facts.section,
      ...(news ? { settled: null } : {}),
      ...(awake ? { snooze: null } : {}),
    }
  }

  /**
   * Commits the staged entries and the rest of the step in one write, then
   * shows them to the readers. A failed commit stops the host.
   */
  function commit(
    step: StepWrite,
    staged: readonly Entry[],
    after: readonly HostFrame[] = [],
  ) {
    const next = seenAfter(facts, staged)
    const seen = next > facts.seenSeq ? next : undefined
    const section = step.section ?? sectionAfter(step)
    try {
      store.lane(thread).commit({
        ...step,
        ...(seen === undefined ? {} : { seen }),
        ...(section === undefined ? {} : { section }),
      })
    } catch (error) {
      // A refused link wrote nothing, and the lane goes on: no failure.
      if (error instanceof LinkHeld) throw error
      fail(error)
    }
    for (const entry of staged) observe(facts, entry, thread)
    if (seen !== undefined) facts.seenSeq = seen
    if (section !== undefined) facts.section = section
    if (staged.some((entry) => entry.event.type === "tool.result")) {
      changes.toolResult()
    }
    if (step.queue) queueState = step.queue
    if (queueState.turn === null) endTurnWaits()
    if (queueState.turn !== null) failedIds = null
    for (const entry of staged) emit({ type: "entry", entry })
    for (const frame of after) emit(frame)
    emit({ type: "state", state: state() })
    options.onChange?.()
    starting = false
  }

  function append(turn: string | undefined, event: { type: string }): Entry {
    return store.lane(thread).append(turn, event)
  }

  /** Writes the entry of a task that ended, with no turn. */
  function tellTask(event: TaskEndedEvent | TaskStoppedEvent) {
    if (closed) return
    void serial(async () => {
      if (facts.seq === 0) return
      // The command and the output can be long: they are cut too.
      const fitted = await fitEvent(event)
      if (fitted === null || closed) return
      const { holds } = fitted
      commit(holds.length > 0 ? { holds } : {}, [
        append(undefined, fitted.event),
      ])
    }).catch(() => undefined)
  }

  /**
   * The trust check refused the queue (`StartRefused`), so each message got a
   * turn that never ran. The last one tells the end of them all.
   */
  function tellRefused(entries: readonly Entry[]) {
    const end = entries.findLast(({ event }) => event.type === "result")
    if (end?.turn === undefined) return
    options.onTurnEnded?.(end.turn, end.event as ResultEvent)
  }

  /** A driver event of a turn that ended or that the owner cancelled is dropped. */
  function turnIsLive(turn: string) {
    return !hasEnded(facts, turn) && !wasCancelled(facts, turn)
  }

  async function flush(items: SinkItem[]) {
    if (batch === items) batch = null
    const staged: Entry[] = []
    const after: HostFrame[] = []
    const holds: string[] = []
    let data: DriverData | undefined
    for (const item of items) {
      if (item.kind === "saved") {
        data = item.data
        continue
      }
      if (!turnIsLive(item.turn)) continue
      if (item.kind === "live") {
        after.push({ type: "delta", turn: item.turn, delta: item.delta })
        continue
      }
      // The result comes through `ended` only.
      if (item.event.type === "result") continue
      const fitted = await fitEvent(item.event)
      if (fitted === null) continue
      holds.push(...fitted.holds)
      staged.push(append(item.turn, fitted.event))
    }
    if (staged.length === 0 && data === undefined && after.length === 0) {
      return
    }
    if (staged.length === 0 && data === undefined) {
      for (const frame of after) emit(frame)
      return
    }
    // A delta goes only to the readers, after the entries before it.
    commit(
      {
        ...(data === undefined ? {} : { driver: { data } }),
        ...(holds.length > 0 ? { holds } : {}),
      },
      staged,
      after,
    )
  }

  /**
   * The event cut to the size limit of an entry (protocol issue 08, spec
   * 5.15), with the whole string of each cut in the file store. The file is
   * written before its entry, and the commit of the entry holds it for the
   * thread. A crash between the two leaves a file that no row holds, and
   * the sweep removes it after 24h. A string over the file limit, a host
   * with no file store, or a write that fails gets `file: null`. Null for
   * an event that the store cannot write: the caller drops it.
   */
  async function fitEvent<T extends { type: string }>(
    event: T,
  ): Promise<{ event: T; holds: string[] } | null> {
    // An event nested deeper than the store takes would halt the host and
    // lose the batch: it is dropped, and the rest of the batch goes on.
    if (tooDeep(event)) {
      console.error(
        `The ${event.type} in the thread ${thread} cannot be stored: it nests more than ${MAX_DEPTH} levels.`,
      )
      return null
    }
    let outcome: CutOutcome<T>
    try {
      outcome = cutEvent(event)
    } catch (error) {
      // A cut that fails keeps the event whole, as an event that does not
      // fit (spec 5.15), when the store can write it. An event that the
      // store cannot write either (a BigInt, a cycle) is dropped.
      if (writable(event)) {
        console.error(
          `The cut of ${event.type} in the thread ${thread} failed.`,
          error,
        )
        return { event, holds: [] }
      }
      console.error(
        `The ${event.type} in the thread ${thread} cannot be stored.`,
        error,
      )
      return null
    }
    const { event: fitted, parts } = outcome
    if (parts.length === 0) return { event, holds: [] }
    const holds: string[] = []
    const cuts: Cut[] = []
    for (const part of parts) {
      const file = await storeWhole(event.type, part)
      if (file !== null) holds.push(file)
      cuts.push({ path: part.path, bytes: part.bytes, file })
    }
    return { event: { ...fitted, cut: cuts }, holds }
  }

  async function storeWhole(
    type: string,
    part: CutPart,
  ): Promise<string | null> {
    if (
      options.files === undefined ||
      part.bytes > attachmentLimits.fileBytes
    ) {
      return null
    }
    try {
      const stored = await options.files.put(
        new TextEncoder().encode(part.whole),
        cutFileName(type, part.path),
      )
      return stored.id
    } catch (error) {
      // A full disk or a failed write loses the whole string, but never
      // the event: the entry keeps its cut with no file.
      console.error(
        `The file of a cut of ${type} in the thread ${thread} was not stored.`,
        error,
      )
      return null
    }
  }

  /** The approval updates that close each open approval of a turn. */
  function closeApprovals(turn: string): ApprovalUpdateEvent[] {
    const events: ApprovalUpdateEvent[] = []
    for (const approval of facts.approvals.values()) {
      if (approval.turn !== turn || approval.state !== "open") continue
      events.push(closeApproval(approval))
    }
    return events
  }

  /** Closes an approval that its driver took back, if it is still open. */
  function withdrawApproval(id: string) {
    const approval = facts.approvals.get(id)
    if (approval?.state !== "open" || !turnIsLive(approval.turn)) return
    commit({}, [append(approval.turn, closeApproval(approval))])
  }

  /** The question updates that close each open question of a turn. */
  function closeQuestions(turn: string): QuestionUpdateEvent[] {
    const events: QuestionUpdateEvent[] = []
    for (const question of facts.questions.values()) {
      if (question.turn !== turn || question.state !== "open") continue
      question.reply?.reject(new Error("The question closed with no answer."))
      question.reply = undefined
      events.push({
        type: "question.update",
        id: question.event.id,
        state: "cancelled",
        answers: null,
      })
    }
    return events
  }

  /** Stages the end of a steer that the agent never read. */
  function dropSteer(turn: string, id: string): Entry {
    const event: SteerDropEvent = { type: "steer.drop", id }
    return append(turn, event)
  }

  async function endTurn(turn: string, outcome: TurnOutcome) {
    if (!hasTurn(facts, turn) || hasEnded(facts, turn)) return
    const staged: Entry[] = []
    // The result is the last event of its turn: each open approval and
    // question of the turn closes before it (runner spec 5.5).
    for (const event of [...closeApprovals(turn), ...closeQuestions(turn)]) {
      staged.push(append(turn, event))
    }
    // After a stop the lane drops each event of the turn, so these come here.
    for (const line of outcome.lines ?? []) staged.push(append(turn, line))
    const cancelled = wasCancelled(facts, turn)
    // The answer of a card stopped the turn, so no command wrote its stop.
    const byAnswer = outcome.stoppedByAnswer === true && !cancelled
    if (byAnswer) {
      const event: RunCancelEvent = {
        type: "run.cancel",
        from: "running",
        step: null,
        cause: "stop",
      }
      staged.push(append(turn, event))
    }
    // A stop gave the unread steers back already, with its `run.cancel`.
    const unread = queueState.turn === turn ? (outcome.unread ?? []) : []
    for (const id of unread) {
      staged.push(dropSteer(turn, id))
    }
    // A cancel that the queue wrote while the driver gave its result: the
    // log says that the owner stopped the turn, so the result says it too,
    // with the spend that it shows (runner spec 5.3).
    const result =
      cancelled || byAnswer ? stoppedResult(outcome.result) : outcome.result
    // A result that the store cannot write gets a stand-in: the turn must
    // end with a result.
    const kept = await fitEvent(result)
    const ended = kept === null ? standInResult(result) : result
    const fitted = kept ??
      (await fitEvent(ended)) ?? { event: ended, holds: [] }
    staged.push(append(turn, fitted.event))
    const ownOnes = facts.turnOptions?.turn === turn
    const { turnsDone } = facts
    // The agent process stays kept after its turn: a shell that it started
    // in the background belongs to the session, as in Claude Code (runner
    // spec 5.5), and the next turn runs in the same process (spec 5.13).
    // The driver tells the end of its group. A delete, a failed step, a
    // close or the restart check ends it before.
    // Staged after the result, so the next turn's `user.message` has a
    // higher seq. One write holds both (rule 2).
    const step = await queue.ended(turn, unread)
    if (step.error !== undefined) markFailed(step.state)
    staged.push(...step.entries)
    commit(
      {
        queue: step.state,
        recoveries: 0,
        ...(fitted.holds.length > 0 ? { holds: fitted.holds } : {}),
      },
      staged,
    )
    // The kept process goes back to the options of the thread, so a turn
    // that the agent starts by itself does not run in those of the message.
    if (ownOnes && queueState.turn === null) {
      await driver?.optionsChanged?.().catch(() => undefined)
    }
    changes.turnEnded()
    readWorktreeChanges()
    options.onTurnEnded?.(turn, ended)
    tellRefused(step.entries)
    if (facts.turnsDone === turnsDone || facts.turnsDone !== 1) return
    titleOpen = true
    if (sessionTitle !== null) writeTitle(sessionTitle)
    if (!hasName(facts) && facts.written === null) options.onUntitled?.(turn)
  }

  /**
   * Writes the title of the agent, one for a thread. Not an entry and not a
   * job of the lane, as the seen mark: it is no news, and it moves nothing.
   * The check is here, at the write, as a name can come while the agent
   * writes.
   */
  function writeTitle(title: string) {
    if (closed || deleting || !titleOpen) return
    if (hasName(facts) || facts.written !== null) return
    store.writeTitle(thread, title)
    facts.written = title
    options.onChange?.()
  }

  /**
   * A turn that the agent started by itself (runner spec 5.13). It takes
   * the place of the turn that runs, through the lane of the queue, so a
   * message of the owner that comes during it waits in the queue.
   */
  async function beginTask(
    turn: string,
    origin: RunOrigin,
    model?: string,
  ): Promise<boolean> {
    const last = facts.lastRunStart
    const from: ResumeFrom = {
      model: model ?? last?.model ?? facts.settings.model,
      tools: last?.tools ?? [],
      sessionId: last?.sessionId ?? "",
    }
    const step = await queue.task(turn, from, origin)
    if (!step.taken) return false
    commit({ queue: step.state }, step.entries)
    return true
  }

  async function ask(
    turn: string,
    request: ApprovalAsk,
    reply: NonNullable<Approval["reply"]>,
    withdrawn: AbortSignal | undefined,
  ) {
    if (!turnIsLive(turn) || queueState.turn !== turn) {
      reply.reject(new Error("The turn of the approval has ended."))
      return
    }
    const event: ApprovalEvent = {
      ...request,
      type: "approval",
      id: crypto.randomUUID(),
      state: "pending",
    }
    // The input of an approval can be long: it is cut too.
    const fitted = await fitEvent(event)
    if (fitted === null) {
      reply.reject(new AskRefused(unwritableCall(request.toolName)))
      return
    }
    // The call changed before its card came: the owner never sees it.
    if (withdrawn?.aborted) {
      reply.reject(new Error("The approval was withdrawn."))
      return
    }
    const entry = append(turn, fitted.event)
    commit(fitted.holds.length > 0 ? { holds: fitted.holds } : {}, [entry])
    const approval = facts.approvals.get(event.id)
    if (approval) approval.reply = reply
    withdrawn?.addEventListener(
      "abort",
      () => {
        void serial(async () => withdrawApproval(event.id)).catch(
          () => undefined,
        )
      },
      { once: true },
    )
    // An archive that waits for the turn refuses now (issue 14).
    endTurnWaits()
  }

  async function askQuestion(
    turn: string,
    request: QuestionAsk,
    reply: NonNullable<Question["reply"]>,
  ) {
    if (!turnIsLive(turn) || queueState.turn !== turn) {
      reply.reject(new Error("The turn of the question has ended."))
      return
    }
    const event: QuestionEvent = {
      ...request,
      type: "question",
      id: crypto.randomUUID(),
      state: "pending",
    }
    // The text of a question can be long: it is cut too.
    const fitted = await fitEvent(event)
    if (fitted === null) {
      reply.reject(
        new AskRefused(
          `The owner did not see this question: it nests more than ${MAX_DEPTH} levels or is not JSON, so the runner cannot store it.`,
        ),
      )
      return
    }
    // The driver checks the questions before the redact and the cut, and
    // each one can make two labels or two question texts the same. A client
    // skips a card that fails the schema, so the owner would not see it,
    // and the agent would wait until the turn ends.
    if (!questionItemsSchema.safeParse(fitted.event.questions).success) {
      reply.reject(
        new AskRefused(
          "The owner did not see this question: after the runner removed the thread token from it and cut it to size, it is no longer a question that the app can show.",
        ),
      )
      return
    }
    const entry = append(turn, fitted.event)
    commit(fitted.holds.length > 0 ? { holds: fitted.holds } : {}, [entry])
    const question = facts.questions.get(event.id)
    if (question) question.reply = reply
    endTurnWaits()
  }

  async function keepProcess(pid: number, turn: string) {
    const startedAt = await processes.startedAt(pid)
    if (startedAt === null) return
    const process = { group: pid, startedAt }
    // Its turn ended before it came, so no turn keeps it, and it ends now.
    // Its leader ran at the read above, so `now` bounds its group.
    if (hasEnded(facts, turn)) {
      await endIfSame(processes, process, { until: Date.now() }).catch(
        () => false,
      )
      return
    }
    // The kept process of a turn before ends first. The driver ended it
    // before it started this one, so this end finds only what it left.
    const before = agent
    if (before !== null && before.process.group !== process.group) {
      agent = null
      await endAgent(before).catch(() => false)
    }
    agent = { process, exitedAt: null }
    commit({ driver: { process } }, [])
  }

  /**
   * Ends the group of a kept agent process. While its leader runs, the
   * group can grow until now, and `endIfSame` reads that. After the leader
   * exited, the bound is its exit, once the driver told it. With no exit
   * known, the bound is the restart margin (runner spec 5.5), not now: an
   * idle thread can keep a row for hours, and a span to now could take a
   * reused group id of another process.
   */
  function endAgent(own: { process: AgentProcess; exitedAt: number | null }) {
    return endIfSame(
      processes,
      own.process,
      own.exitedAt === null ? {} : { until: own.exitedAt },
    )
  }

  /**
   * The exit of the agent process while the host halts. The host writes
   * nothing now, so the row of the driver table stays for the restart
   * check. halt() ends what the group left, bounded by the exit, and a group
   * that is gone needs no end.
   */
  function exitedWhileHalting(pid: number, end: { at: number; gone: boolean }) {
    if (agent === null || agent.process.group !== pid) return
    agent = end.gone ? null : { ...agent, exitedAt: end.at }
  }

  /**
   * The driver saw the agent process exit and ended its group. A group that
   * cannot exist any more leaves the driver table, so no later end, and no
   * restart check, spans the time after it. A group with a process left
   * stays kept, with the exit as its bound.
   */
  function processExited(pid: number, end: { at: number; gone: boolean }) {
    if (agent === null || agent.process.group !== pid) return
    if (!end.gone) {
      agent = { ...agent, exitedAt: end.at }
      return
    }
    agent = null
    commit({ driver: { process: null } }, [])
  }

  function view() {
    const approvals = new Map<string, "open" | "answered" | "closed">()
    const approvalOptions = new Map<string, string[]>()
    for (const [id, approval] of facts.approvals) {
      const { options } = approval.event
      if (options !== undefined) {
        approvalOptions.set(
          id,
          options.map((option) => option.id),
        )
      }
      // An approval of a turn that ended or that the owner cancelled takes
      // no answer: the driver already told the agent that it got none.
      approvals.set(id, turnIsLive(approval.turn) ? approval.state : "closed")
    }
    const questions = new Map<string, QuestionView>()
    for (const [id, question] of facts.questions) {
      // A question of a turn that ended or that the owner cancelled takes no
      // answer: the driver already told the agent that it got none.
      questions.set(id, {
        state: turnIsLive(question.turn) ? question.state : "closed",
        questions: question.event.questions,
      })
    }
    return { turn: queueState.turn, approvals, approvalOptions, questions }
  }

  /** Keeps a receipt that changed nothing else, as one step of its own. */
  function keepReceipt(command: Command, receipt: Receipt) {
    kept.set(command.id, { command, receipt })
    commit({ receipt: { command, receipt } }, [])
  }

  /**
   * A git command of the owner (owner git spec 5.2). It is refused while a
   * turn runs or waits for an answer, so no owner commit lands in the
   * middle of a turn, and in a folder that no mark covers, as a message is.
   * The lane holds the commit, so no turn starts during it. A push and a
   * pull request wait on the network for minutes, so only their checks run
   * in the lane: the push sends the commit that it read, and a turn that
   * starts later changes no part of it. Their receipt comes from
   * `remoteGit`.
   */
  async function ownerGit(
    command: Extract<
      Command,
      { type: "git.commit" | "git.push" | "pr.create" }
    >,
  ): Promise<Receipt> {
    const pending = remoteGit.get(command.id)
    if (pending !== undefined) return pending
    const git = options.git
    const reason: Refusal | null =
      git === undefined
        ? {
            code: REFUSAL.commandUnknown,
            message: `This runner does not know the command ${command.type}.`,
          }
        : queueState.turn !== null
          ? {
              code: REFUSAL.turnRunning,
              message: `A turn runs. ${TURN_ENDS[command.type]}`,
            }
          : untrusted()
    const place = facts.place
    /** Runs git, after an archive that removes the folder now. */
    const runGit = async (work: NonNullable<typeof git>) => {
      gitRuns += 1
      try {
        const waited =
          place.folder !== undefined && (await folderFree(place.folder))
        return (
          (waited ? untrusted() : null) ??
          folderGone() ??
          (await work(command, place))
        )
      } finally {
        gitRuns -= 1
      }
    }
    if (reason === null && git !== undefined && command.type !== "git.commit") {
      const done = (async (): Promise<Receipt> => {
        const after = await runGit(git)
        const receipt: Receipt = after
          ? refused(command, after)
          : { command: command.id, state: "accepted" }
        return serial(async () => {
          keepReceipt(command, receipt)
          dropUsedDraft(command.type, receipt)
          return receipt
        }).catch(() => receipt)
      })()
      remoteGit.set(command.id, done)
      // A stand-in: `command` gives the receipt of `done`. The lane must not
      // wait for it, because `done` keeps its receipt in the lane.
      return { command: command.id, state: "accepted" }
    }
    const final = reason ?? (git === undefined ? null : await runGit(git))
    const receipt: Receipt = final
      ? refused(command, final)
      : { command: command.id, state: "accepted" }
    keepReceipt(command, receipt)
    dropUsedDraft(command.type, receipt)
    return receipt
  }

  /**
   * An accepted commit or pull request used its draft: the state no longer
   * carries the old text to each device.
   */
  function dropUsedDraft(type: Command["type"], receipt: Receipt) {
    if (receipt.state !== "accepted" || gitDraft === null || closed) return
    const used =
      (type === "git.commit" && gitDraft.kind === "commit") ||
      (type === "pr.create" && gitDraft.kind === "pr")
    if (!used) return
    draftStop?.abort()
    gitDraft = null
    emit({ type: "state", state: state() })
  }

  /**
   * A draft of the owner (owner git spec 5.4). The model call runs outside
   * the lane, for up to 15s, and holds no turn. `gitDraft` shows
   * `drafting` at once, then `ready` or `failed`. A new draft replaces the
   * last one, and the answer of a replaced one is dropped. The draft lives
   * in memory (decision 6.2.3): a restart drops it.
   */
  function ownerDraft(
    command: Extract<Command, { type: "git.draft" }>,
  ): Receipt {
    const draft = options.draft
    const reason: Refusal | null =
      draft === undefined
        ? {
            code: REFUSAL.commandUnknown,
            message: `This runner does not know the command ${command.type}.`,
          }
        : queueState.turn !== null
          ? {
              code: REFUSAL.turnRunning,
              message: `A turn runs. ${TURN_ENDS[command.type]}`,
            }
          : untrusted()
    if (reason !== null || draft === undefined) {
      const receipt = refused(
        command,
        reason ?? { code: REFUSAL.commandUnknown, message: "" },
      )
      keepReceipt(command, receipt)
      return receipt
    }
    gitDraft = {
      kind: command.kind,
      command: command.id,
      state: "drafting",
      ...(command.kind === "commit" && command.paths !== undefined
        ? { paths: command.paths }
        : {}),
    }
    emit({ type: "state", state: state() })
    draftStop?.abort()
    const stop = new AbortController()
    draftStop = stop
    void draft(command, facts.place, stop.signal).then((done) => {
      if (draftStop === stop) draftStop = null
      if (closed || gitDraft?.command !== command.id) return
      gitDraft = done
      emit({ type: "state", state: state() })
    })
    const receipt: Receipt = { command: command.id, state: "accepted" }
    keepReceipt(command, receipt)
    return receipt
  }

  async function runQueue(
    command: Command,
    queued: QueueCommand,
    holds: readonly string[] = [],
  ): Promise<Receipt> {
    const taken = await queue.take(queued)
    if (taken.error !== undefined) markFailed(taken.state)
    // The receipt names the command that the owner sent.
    const receipt = { ...taken.receipt, command: command.id }
    kept.set(command.id, { command, receipt })
    commit(
      {
        receipt: { command, receipt },
        queue: taken.state,
        ...(receipt.state === "accepted" && holds.length > 0 ? { holds } : {}),
      },
      taken.entries,
    )
    tellRefused(taken.entries)
    return receipt
  }

  /**
   * The checks of the files of a draft (runner spec 5.9): the limits of a
   * message, then whether the driver takes files.
   */
  function checkDraftFiles(draft: Draft): CheckedFiles {
    const refs = draft.attachments ?? []
    if (refs.length === 0) return { refs: [] }
    const checked = checkFiles(store, refs)
    if (checked.refusal !== undefined) return checked
    return driver?.attachments === true
      ? checked
      : { refusal: attachmentsRefusal }
  }

  /**
   * Runs a step that takes a draft. The sweep keeps its files from the check
   * to the commit, which holds them for the thread.
   */
  async function withFiles<T>(
    draft: Draft,
    work: (holds: readonly string[]) => Promise<T>,
  ): Promise<T> {
    const ids = (draft.attachments ?? []).map((ref) => ref.id)
    const unpin = store.attachments.pin(ids)
    try {
      return await work(ids)
    } finally {
      unpin()
    }
  }

  /**
   * Writes the answer of an approval, then gives it to the driver. An answer
   * that names a mode, as the build of a plan does, sets the mode of the
   * thread in the same write, as a pick of the owner. So the pick of the app
   * names the mode that the agent runs in, also after a restart. The driver
   * takes the mode with the answer, so it gets no change here.
   */
  function answerApproval(
    approval: Approval,
    given: ApprovalReply["answer"],
    note: string | undefined,
    command: Command,
  ): Receipt {
    const { id, options: offered = [] } = approval.event
    // A plain "approve" of a plan is its first build mode.
    const option =
      typeof given === "object"
        ? offered.find((one) => one.id === given.option)
        : given === "approve"
          ? offered.find((one) => one.mode !== undefined)
          : undefined
    const answer =
      typeof given === "string" && option === undefined
        ? given
        : { option: option?.id ?? "" }
    const allowed =
      answer === "approve" || option?.kind.startsWith("allow") === true
    const event: ApprovalUpdateEvent = {
      type: "approval.update",
      id,
      state: allowed ? "approved" : "denied",
      note: note ?? null,
      // The log keeps which option the owner chose, so a reader can show
      // a lasting grant (spec 5.2).
      ...(typeof answer === "object" ? { option: answer.option } : {}),
    }
    const entry = append(approval.turn, event)
    const entries = [entry]
    const mode = allowed ? option?.mode : undefined
    if (mode !== undefined) {
      buildMode = { turn: approval.turn, mode }
      // The agent takes it with the answer. A later report still counts.
      agentMode = buildMode
    }
    if (mode !== undefined && mode !== settingsNow().permissionMode) {
      const update: ThreadUpdateEvent = {
        type: "thread.update",
        permissionMode: mode,
      }
      entries.push(append(undefined, update))
    }
    const receipt: Receipt = {
      command: command.id,
      state: "accepted",
      seq: entry.seq,
    }
    kept.set(command.id, { command, receipt })
    commit({ receipt: { command, receipt } }, entries)
    const reply = approval.reply
    approval.reply = undefined
    reply?.resolve({ answer, ...(note === undefined ? {} : { note }) })
    return receipt
  }

  /** The approvals of a plan that wait for the owner. */
  function openPlans(): Approval[] {
    return [...facts.approvals.values()].filter(
      ({ state, turn, event }) =>
        state === "open" &&
        turnIsLive(turn) &&
        event.options?.some((one) => one.mode !== undefined) === true,
    )
  }

  /**
   * A message of the owner says what to change in a plan that waits, so it
   * closes the card as "Keep planning". The message went to the agent, or to
   * the queue, before this.
   */
  function keepPlanning() {
    for (const approval of openPlans()) {
      const { id, options: offered = [] } = approval.event
      const keep = offered.find((one) => one.kind === "reject_once")
      const event: ApprovalUpdateEvent = {
        type: "approval.update",
        id,
        state: "denied",
        note: null,
        ...(keep === undefined ? {} : { option: keep.id }),
      }
      commit({}, [append(approval.turn, event)])
      const reply = approval.reply
      approval.reply = undefined
      reply?.resolve({
        answer: keep === undefined ? "deny" : { option: keep.id },
      })
    }
  }

  async function run(command: Command): Promise<Receipt> {
    const decided = decide(kept, view(), command)
    if (decided !== null && decided.kind !== "new") {
      if (decided.kind === "again" || decided.kind === "reused") {
        return decided.receipt
      }
      keepReceipt(command, decided.receipt)
      return decided.receipt
    }
    if (
      unavailable !== undefined &&
      (command.type === "message.send" || command.type === "turn.retry")
    ) {
      loadDriver()
      if (unavailable !== undefined) {
        const receipt = refused(command, {
          code: "provider_unavailable",
          message: unavailable,
        })
        keepReceipt(command, receipt)
        return receipt
      }
    }
    // Claude Code reads the trust of a folder at each session start, and
    // the runner starts a session for each turn, so the check holds for each
    // command that can start one, not only for `thread.create`.
    if (command.type === "message.send" || command.type === "turn.retry") {
      const reason = untrusted()
      if (reason !== null) {
        const receipt = refused(command, reason)
        keepReceipt(command, receipt)
        return receipt
      }
    }
    // A worktree folder that the owner removed shows at the next command
    // (runner issue 14). A turn in a missing folder would start in no
    // folder, so a new message waits for an unarchive.
    findGone()
    // The owner writes to the thread again, so it leaves the archive, and
    // its worktree comes back with it. A message of an agent does not take
    // out what the owner put away.
    const unarchives =
      command.type === "message.send" &&
      facts.archived &&
      (command.from === undefined || isDeviceFrom(command.from))
    if (
      !unarchives &&
      ownWorktree?.removedAt != null &&
      (command.type === "message.send" || command.type === "turn.retry")
    ) {
      const receipt = refused(command, {
        code: REFUSAL.worktreeGone,
        message: `The worktree folder ${ownWorktree.folder} of this thread is gone. Unarchive the thread to make it again on its branch.`,
      })
      keepReceipt(command, receipt)
      return receipt
    }
    // Such a thread kept its folder for another one, whose archive removes it.
    if (
      !unarchives &&
      facts.archived &&
      ownWorktree !== null &&
      (command.type === "message.send" || command.type === "turn.retry") &&
      store.worktreeSharers(thread).length > 0
    ) {
      const receipt = refused(command, {
        code: REFUSAL.worktreeGone,
        message:
          "This thread is archived, and it shares its worktree folder with another thread. Unarchive the thread to work in it again.",
      })
      keepReceipt(command, receipt)
      return receipt
    }
    switch (command.type) {
      case "thread.create":
      case "thread.branch":
        return refused(command, {
          code: HOST_REFUSAL.threadExists,
          message: "The runner holds this thread already.",
        })
      case "message.send": {
        const checked = checkDraftFiles(command.draft)
        if (checked.refusal !== undefined) {
          const receipt = refused(command, checked.refusal)
          keepReceipt(command, receipt)
          return receipt
        }
        // The size check measures the draft that the log gets, with the
        // stored refs in place of the ones that the app sent.
        const draft = withRefs(command.draft, checked.refs)
        const problem =
          notesProblem(draft) ?? optionsProblem(command.options ?? {})
        if (problem !== undefined) {
          const receipt = refused(command, problem)
          keepReceipt(command, receipt)
          return receipt
        }
        if (unarchives) {
          // Its own command, so a worktree comes back by the same steps, and
          // a retry after a crash finds its receipt.
          const back = await run({
            id: causeId(`unarchive:${command.id}`),
            thread,
            type: "thread.update",
            archived: false,
          })
          if (closed) throw new HostStopped(thread)
          if (back.state === "refused") {
            const receipt = refused(command, back.reason)
            keepReceipt(command, receipt)
            return receipt
          }
        }
        // The agent stands at the card of a plan, so words about the plan go
        // to it now, not after its turn.
        const how =
          command.how === "auto" && openPlans().length > 0
            ? "steer"
            : command.how
        const queued = { ...command, draft, how }
        const receipt = await withFiles(command.draft, (holds) =>
          runQueue(command, queued, holds),
        )
        if (isOwnerTurn({ command, receipt })) keepPlanning()
        return receipt
      }
      case "queue.steer": {
        const receipt = await runQueue(command, command)
        // The queue steers only a message of the owner.
        if (receipt.state === "accepted") keepPlanning()
        return receipt
      }
      case "queue.remove":
      case "turn.cancel":
        return runQueue(command, command)
      case "turn.retry": {
        if (queueState.turn !== null) {
          const receipt = refused(command, {
            code: REFUSAL.turnRunning,
            message: "A turn runs. Cancel it before a retry.",
          })
          keepReceipt(command, receipt)
          return receipt
        }
        const message = facts.lastMessage
        if (message === undefined) {
          const receipt = refused(command, {
            code: HOST_REFUSAL.nothingToRetry,
            message: "The thread has no message to start again.",
          })
          keepReceipt(command, receipt)
          return receipt
        }
        // A guard: a stored message passed the limits of its own runner,
        // which may be looser than the limits of this one.
        const overLimit = notesProblem(message)
        if (overLimit !== undefined) {
          const receipt = refused(command, overLimit)
          keepReceipt(command, receipt)
          return receipt
        }
        return runQueue(command, {
          id: command.id,
          thread,
          type: "message.send",
          draft: { ...message, id: crypto.randomUUID() },
          how: "auto",
          ...facts.lastSetup,
          ...(facts.lastFrom === undefined
            ? {}
            : { from: retriedFrom(facts.lastFrom) }),
        })
      }
      case "approval.answer": {
        const approval = facts.approvals.get(command.approval)
        // decide() refused an unknown or an answered approval, and an
        // option that the approval does not offer.
        if (approval === undefined) throw new Error("No approval.")
        return answerApproval(approval, command.answer, command.note, command)
      }
      case "question.answer": {
        const question = facts.questions.get(command.question)
        // decide() refused an unknown or a closed question, and replies that
        // do not fit it.
        if (question === undefined) throw new Error("No question.")
        const answer = command.answer
        const event: QuestionUpdateEvent =
          answer === "skip"
            ? {
                type: "question.update",
                id: question.event.id,
                state: "skipped",
                answers: null,
              }
            : {
                type: "question.update",
                id: question.event.id,
                state: "answered",
                answers: answer.answers,
              }
        const entry = append(question.turn, event)
        const receipt: Receipt = {
          command: command.id,
          state: "accepted",
          seq: entry.seq,
        }
        kept.set(command.id, { command, receipt })
        commit({ receipt: { command, receipt } }, [entry])
        const reply = question.reply
        question.reply = undefined
        reply?.resolve(answer === "skip" ? "skip" : { answers: answer.answers })
        return receipt
      }
      case "option.set": {
        if (!valueFits(command.value)) {
          const receipt = refused(command, tooLongRefusal)
          keepReceipt(command, receipt)
          return receipt
        }
        const modes = driver?.modes.modes ?? []
        const models = driver?.models ?? []
        // A model of the list, the default ("") among them, or any other
        // name that the agent may take.
        const hasEffort = (model: string) =>
          effortFor(model)?.choices.some(
            (choice) => choice.value === command.value,
          ) === true
        const known =
          (command.option === "effort" && hasEffort(settingsNow().model)) ||
          (command.option === "permissionMode" &&
            modes.some((mode) => mode.value === command.value)) ||
          (command.option === "model" &&
            (command.value.trim() !== "" ||
              models.some((model) => model.value === command.value)))
        if (!known) {
          const receipt = refused(command, optionRefusal)
          keepReceipt(command, receipt)
          return receipt
        }
        // The turn runs on a model of its own, and the model of the thread
        // has no such level: the pick holds for the turn, and the thread
        // keeps its own effort.
        if (command.option === "effort" && !hasEffort(facts.settings.model)) {
          ownerPicks(facts, { effort: command.value })
          const receipt: Receipt = { command: command.id, state: "accepted" }
          keepReceipt(command, receipt)
          await driver?.optionsChanged?.().catch(() => undefined)
          return receipt
        }
        const event: ThreadUpdateEvent = {
          type: "thread.update",
          [command.option]: command.value,
        }
        if (command.option === "model") {
          const effort = effortFor(command.value)?.value
          if (effort) event.effort = effort
        }
        const receipt = writeEntry(command, event, {})
        // The live agent takes the option now, in the lane, so two changes
        // reach it in their order (runner spec 5.13).
        await driver?.optionsChanged?.().catch(() => undefined)
        return receipt
      }
      case "thread.update": {
        const event: ThreadUpdateEvent = {
          type: "thread.update",
          ...(command.title === undefined ? {} : { title: command.title }),
          ...(command.archived === undefined
            ? {}
            : { archived: command.archived }),
        }
        // The lifetime of a worktree (runner issue 14). Each git step runs
        // in the lane, and the row changes with the entry, after git.
        const write = () =>
          writeEntry(
            command,
            event,
            command.archived === undefined
              ? {}
              : { archived: command.archived },
          )
        if (ownWorktree === null || command.archived === undefined) {
          return write()
        }
        return inFolder(ownWorktree.folder, () => {
          if (closed) throw new HostStopped(thread)
          // The archive or the unarchive of a sharer can have changed it.
          const row = ownWorktree
          if (row !== null && command.archived === true) {
            if (row.removedAt === null && existsSync(row.folder)) {
              return archiveWorktree(command, event, row)
            }
          } else if (row !== null && row.removedAt !== null) {
            return unarchiveWorktree(command, event, row)
          }
          return write()
        })
      }
      case "thread.settle": {
        // State of the reader, as the seen mark: no entry, so the place and
        // the seen mark stay (thread sections spec 4.2).
        const at = command.at ?? store.now()
        const receipt: Receipt = { command: command.id, state: "accepted" }
        kept.set(command.id, { command, receipt })
        const section: SectionMarks = command.settled
          ? { ...NO_SECTION_MARKS, settled: { at, seq: newsSeq() } }
          : {
              ...facts.section,
              settled: null,
              returnedAt: store.now(),
              keptSeq: newsSeq(),
            }
        commit({ receipt: { command, receipt }, section }, [])
        return receipt
      }
      case "thread.snooze": {
        const receipt: Receipt = { command: command.id, state: "accepted" }
        kept.set(command.id, { command, receipt })
        const at = store.now()
        // At its wake time the thread goes to the top of the active list, so
        // a snooze ends a settle.
        const section: SectionMarks =
          command.until === null
            ? {
                ...facts.section,
                snooze: null,
                returnedAt: at,
                keptSeq: newsSeq(),
              }
            : {
                ...facts.section,
                settled: null,
                snooze: { until: command.until, at },
              }
        commit({ receipt: { command, receipt }, section }, [])
        return receipt
      }
      case "reminder.post":
        // The line of a reminder (automations spec 5.6): one entry with no
        // turn. No turn starts, so the trust of the folder does not matter.
        return writeEntry(
          command,
          {
            type: "reminder",
            text: command.text,
            dueAt: command.dueAt,
            automation: command.automation.id,
            name: command.automation.name,
          },
          {},
        )
      case "task.stop": {
        // A task that the list no longer holds ended already: the receipt
        // has no effect (runner spec 5.13).
        // The stop changes no state of the thread, so it runs outside the
        // lane: a slow stop holds no other command.
        // When the stop takes effect, the driver tells `taskStopped`, and
        // one `task.stopped` entry names the task: Claude Code starts no
        // turn for it, so the log shows the stop of the owner only by this
        // entry (thread screens issue 13). The driver writes one entry for
        // a task, however many stops took. A second `task.stop` while one
        // is out reaches the driver only after `TASK_STOP_RESEND_MS`: a
        // double click sends one stop. The panel lets the owner stop the
        // task again only after the longer `TASK_STOP_WAIT_MS` from the
        // click, so a stop sent again always goes, also when the first one
        // reached the host late. The wait reads the monotonic clock, so a
        // step of the wall clock does not change it.
        const known = tasks.find((task) => task.id === command.task)
        const at = performance.now()
        const went = known === undefined ? undefined : stopping.get(known.id)
        if (
          known !== undefined &&
          driver?.stopTask !== undefined &&
          (went === undefined || at - went >= TASK_STOP_RESEND_MS)
        ) {
          const id = known.id
          stopping.set(id, at)
          const done = () => {
            if (stopping.get(id) === at) stopping.delete(id)
          }
          void driver.stopTask(command.task).then(done, done)
        }
        const receipt: Receipt = { command: command.id, state: "accepted" }
        keepReceipt(command, receipt)
        return receipt
      }
      case "pr.ready":
      case "pr.merge":
      case "pr.fix": {
        const reason = options.pullRequest
          ? await options.pullRequest(command)
          : {
              code: "github_unavailable",
              message: "GitHub is unavailable on this runner.",
            }
        const receipt: Receipt = reason
          ? refused(command, reason)
          : { command: command.id, state: "accepted" }
        keepReceipt(command, receipt)
        return receipt
      }
      case "git.commit":
      case "git.push":
      case "pr.create":
        return ownerGit(command)
      // The owner's git buttons (owner git issue 01): owner git issue 04
      // adds this handler.
      case "git.draft":
        return ownerDraft(command)
      case "thread.delete": {
        // The turn, the kept process group and each wait for an answer
        // end first. The receipt stays, so a retry gets it (protocol rule 6).
        //
        // The delete stops the turns of the children next. Any other thread
        // that works in the folder keeps it, so the owner ends that first.
        if (
          ownWorktree !== null &&
          store.worktreeSharers(thread).length === 0
        ) {
          const worker = (await othersIn(ownWorktree)).find(
            (other) => other.working() && other.facts().parent !== thread,
          )
          if (worker !== undefined) {
            const receipt = refused(
              command,
              folderWorks(worker, "delete the thread"),
            )
            keepReceipt(command, receipt)
            return receipt
          }
        }
        const setupCut = setupRun !== null
        deleting = true
        await halt()
        const receipt: Receipt = { command: command.id, state: "accepted" }
        const removeRows = () => {
          try {
            store.deleteThread(thread, { command, receipt })
          } catch (error) {
            deleting = false
            // The rows stay, so the thread opens again from the store, as
            // after a failed commit, and a retry of the delete can run. The
            // owner asked to end the thread, so its cut turn does not resume.
            fail(error, { resume: false })
          }
        }
        // Git first, then the rows (runner issue 14).
        if (ownWorktree === null) removeRows()
        else {
          await inFolder(ownWorktree.folder, async () => {
            if (ownWorktree !== null) {
              await dropWorktree(ownWorktree).catch((error: unknown) => {
                console.error(
                  `The worktree of the thread ${thread} stays.`,
                  error,
                )
              })
            }
            const sharers = setupCut ? store.worktreeSharers(thread) : []
            removeRows()
            // The folder is half made, so another thread of it goes on.
            if (sharers.length === 0 || ownWorktree === null) return
            const heirs = (await othersIn(ownWorktree)).filter((other) =>
              sharers.includes(other.thread),
            )
            const heir =
              heirs.find((other) => !other.facts().archived) ?? heirs[0]
            heir?.finishSetup()
          })
        }
        // The copies go in the same step as the rows (spec 5.9, "The
        // sweep"). A delete whose rows stay keeps them.
        if (deleting) {
          await options.copies?.remove(thread).catch((error: unknown) => {
            console.error(`The copies of the thread ${thread} stay.`, error)
          })
        }
        emit({ type: "gone" })
        options.onChange?.()
        return receipt
      }
    }
  }

  /**
   * The setting follows a mode that the main agent took by itself: Claude
   * Code enters plan mode with EnterPlanMode. The change goes through the
   * log, as a change of the owner does, so the mode pick and the next turn
   * read it. It never goes past the mode that the owner set: a wider mode
   * takes the mode of the owner, and with a ranked mode of the owner the
   * agent goes back to it. With no
   * mode of the owner that the driver ranks (Claude decides is ""), the
   * setting follows only the narrowest mode, plan, and any other report
   * takes it back to the mode of the owner. The runner sends no mode for
   * it, so the agent keeps the mode it took until its next process. A
   * caller in an unranked mode counts as the narrowest, so a ranked mode
   * there would widen the gate.
   *
   * When the agent leaves the narrower mode that it took (an approved
   * ExitPlanMode), the thread goes back to the mode of the owner: the mode
   * before plan. Claude Code does the same in one process (`prePlanMode` of
   * claude 2.1.332). But a turn with no task ends its process, and a new
   * process that starts in plan leaves it for `default`.
   */
  async function followAgentMode(reported: string) {
    if (closed || deleting || driver === null) return
    const ranks = driver.modes.ranks
    // A mode that the driver does not rank is no choice of the pick.
    if (!Object.hasOwn(ranks, reported)) return
    const rank = (one: string) => ranks[one] ?? 0
    const { ownerMode: owner, permissionMode: setting } = settingsNow()
    const bounded = Object.hasOwn(ranks, owner)
    const leaves = setting !== owner && rank(reported) > rank(setting)
    let mode = reported
    if (!bounded) mode = rank(reported) === 0 ? reported : owner
    else if (leaves || rank(reported) > rank(owner)) mode = owner
    const own = facts.turnOptions
    if (mode !== setting && own?.mode !== undefined) {
      // The turn runs in its own mode, so the thread keeps its setting.
      own.options.permissionMode = mode
      emit({ type: "state", state: state() })
      options.onChange?.()
    } else if (mode !== setting) {
      const event: ThreadUpdateEvent = {
        type: "thread.update",
        permissionMode: mode,
        by: "agent",
      }
      commit({}, [append(undefined, event)])
    }
    // An unranked mode has no mode to send: the driver would send its
    // default mode for it.
    if (mode !== reported && Object.hasOwn(ranks, mode))
      await driver.optionsChanged?.().catch(() => undefined)
  }

  /**
   * Writes the model that the owner picked with `/model` of the agent. It is
   * a pick of the owner, as `option.set`, so the entry has no `by`. The agent
   * runs that model already, so it gets no change.
   */
  function followAgentModel(model: string) {
    if (closed || deleting || settingsNow().model === model) return
    const effort = effortFor(model)?.value
    const event: ThreadUpdateEvent = {
      type: "thread.update",
      model,
      ...(effort ? { effort } : {}),
    }
    commit({}, [append(undefined, event)])
  }

  /** Writes one entry with no turn for a command, with its receipt. */
  function writeEntry(
    command: Command,
    event: ThreadUpdateEvent | ReminderEvent,
    step: StepWrite,
  ): Receipt {
    const entry = append(undefined, event)
    const receipt: Receipt = {
      command: command.id,
      state: "accepted",
      seq: entry.seq,
    }
    kept.set(command.id, { command, receipt })
    commit({ ...step, receipt: { command, receipt } }, [entry])
    return receipt
  }

  async function create(command: ThreadCreate): Promise<Receipt> {
    // The trust check comes first, before any write (runner spec 5.11). It
    // holds for a command from the app, a phone and a tool alike. A place
    // with no folder runs in the home folder with the user settings only,
    // and needs no mark. The place keeps the real path that the check
    // read, so the check and the run use the same folder.
    let place = command.place
    if (place.folder !== undefined) {
      const trust = options.repositories.trusted(place.folder)
      if (trust.kind !== "trusted") {
        closed = true
        return refused(command, trustRefusal(trust))
      }
      place = { ...place, folder: trust.folder }
      // The app finds the icon of a thread by this name, and an
      // app knows none for a folder of the dialog.
      if (!place.repository) {
        const repository = await options.repositories.nameOf(trust.folder)
        if (closed) throw new HostStopped(thread)
        if (repository !== null) place = { ...place, repository }
      }
    }
    // The folder that the owner asked for, also with a worktree.
    const asked = place.folder
    // The worktree place (runner spec 5.12): the plan goes in
    // `thread.start` and in the row of the step. The first start makes it.
    let worktree: NewWorktree | undefined
    if (command.worktree !== undefined) {
      if (place.folder === undefined) {
        closed = true
        return refused(command, {
          code: REFUSAL.notARepository,
          message: "A thread with no folder cannot have a worktree.",
        })
      }
      const planned = await planWorktree({
        folder: place.folder,
        ask: command.worktree,
        text: command.message.text,
        root: options.worktreeRoot ?? defaultWorktreeRoot(),
        data: options.dataFolder,
      })
      if ("refusal" in planned) {
        closed = true
        return refused(command, planned.refusal)
      }
      const { plan } = planned
      worktree = {
        main: plan.main,
        folder: plan.folder,
        branch: plan.branch,
        base: plan.base,
      }
      ownWorktree = { thread, ...worktree, snapshot: null, removedAt: null }
      place = {
        ...place,
        folder: plan.place,
        branch: plan.branch,
        worktree: { main: plan.main, base: plan.base },
      }
    }
    const files = command.message.attachments ?? []
    const checked: CheckedFiles =
      files.length > 0 ? checkFiles(store, files) : { refs: [] }
    if (checked.refusal !== undefined) {
      closed = true
      return refused(command, checked.refusal)
    }
    // The first message as the log gets it, with the stored refs.
    const draft = withRefs(command.message, checked.refs)
    const overLimit = notesProblem(draft)
    if (overLimit !== undefined) {
      closed = true
      return refused(command, overLimit)
    }
    facts.provider = command.provider
    facts.place = place
    driver = options.makeDriver({
      thread,
      provider: command.provider,
      place,
      sink,
      data: null,
      // `ownerMode` stays "" until `thread.start` commits below. A tool call
      // before that gets the approval card, never the plan deny.
      settings: settingsNow,
      trusted: folderTrusted,
      automation: () => facts.startedBy,
    })
    // A create with no mode takes the default mode of the provider, and
    // `thread.start` holds the mode that the thread took (protocol 5.20).
    const permissionMode =
      command.permissionMode ??
      providerModes(command.provider, driver.modes).default
    facts.settings = { model: command.model, permissionMode }
    const start: ThreadStartEvent = {
      type: "thread.start",
      ...(command.title === undefined ? {} : { title: command.title }),
      runner: command.runner,
      place,
      provider: command.provider,
      model: command.model,
      permissionMode,
      ...(command.parent === undefined ? {} : { parent: command.parent }),
    }
    if (files.length > 0 && driver.attachments !== true) {
      closed = true
      return refused(command, attachmentsRefusal)
    }
    if (
      !valueFits(command.model) ||
      (command.permissionMode !== undefined &&
        !valueFits(command.permissionMode))
    ) {
      closed = true
      return refused(command, tooLongRefusal)
    }
    const effort = effortFor(command.model, command.effort)?.value
    if (command.effort && command.effort !== effort) {
      closed = true
      return refused(command, optionRefusal)
    }
    if (effort) {
      start.effort = effort
      facts.settings.effort = effort
    }
    prelude = { events: [start] }
    // The first message is a `message.send` with the id of the create, so
    // its `user.message` names the command that sent it.
    return withFiles(command.message, async (holds) => {
      if (asked !== undefined) {
        const check = await placeCheck(asked, command)
        if (closed) throw new HostStopped(thread)
        // No wait from the count to `starting`, which the count of another
        // start reads: of two starts, the second one sees the first.
        const moved = check(options.working?.(asked) ?? 0)
        if (moved !== null) {
          closed = true
          return refused(command, moved)
        }
        starting = true
      }
      return createStep(command, place, draft, holds, worktree)
    })
  }

  async function createStep(
    command: ThreadCreate,
    place: ThreadPlace,
    draft: Draft,
    holds: readonly string[],
    worktree: NewWorktree | undefined,
  ): Promise<Receipt> {
    const taken = await queue.take({
      id: command.id,
      thread,
      type: "message.send",
      draft,
      how: "auto",
      ...(command.from === undefined ? {} : { from: command.from }),
    })
    // A pause held the first message (runner spec 5.14): it waits in the
    // queue of a thread that exists, so `thread.start` goes in alone.
    if (
      taken.receipt.state === "accepted" &&
      prelude !== null &&
      prelude.entries === undefined &&
      taken.state.queued.length > 0
    ) {
      const { turn: own, events } = prelude
      prelude.entries = events.map((event) => append(own, event))
    }
    const first = prelude?.entries?.[0]
    prelude = null
    if (taken.receipt.state === "refused" || first === undefined) {
      // Nothing ran. The thread does not exist, so a retry runs again.
      closed = true
      return { ...taken.receipt, command: command.id }
    }
    const staged = [first, ...taken.entries]
    const receipt = { ...taken.receipt, command: command.id }
    kept.set(command.id, { command, receipt })
    commit(
      {
        create: {
          logId: crypto.randomUUID(),
          provider: command.provider,
          place,
          ...(worktree === undefined ? {} : { worktree }),
        },
        receipt: { command, receipt },
        queue: taken.state,
        holds,
      },
      staged,
    )
    // A trusted folder that is not on the list joins it, with no mark of
    // its own. The list is not a part of the step: a failed read of the
    // remote never fails the thread.
    // A worktree puts its main checkout on the list, not its own folder.
    const listed = worktree?.main ?? place.folder
    if (listed !== undefined) {
      void options.repositories.note(listed).catch(() => {})
    }
    return receipt
  }

  /** The fields of the runner's `run.start` of a resumed turn. */
  function resumeFrom(data: DriverData): ResumeFrom | null {
    const from = facts.lastRunStart
    if (from === undefined) return null
    const sessionId =
      typeof data.sessionId === "string" ? data.sessionId : from.sessionId
    return { model: from.model, tools: from.tools, sessionId }
  }

  /** Stages the events that end one turn of the restart plan. */
  function stage(end: TurnEnd | undefined): Entry[] {
    return (end?.events ?? []).map((event) => append(end?.turn, event))
  }

  /** What the restart rule needs of the log now. */
  function restartFacts(): LogFacts {
    const opened = openedLog
    openedLog = null
    const head = store.head(thread)
    if (
      opened !== null &&
      opened.id === head?.id &&
      opened.seq === head.lastSeq
    ) {
      return opened.facts
    }
    return readLog(store.log(thread)?.entries ?? [])
  }

  async function recover({
    resumeCutTurn,
    stop = null,
  }: Parameters<ThreadHost["recover"]>[0]) {
    // The agent process left from before ends first, so a resume never runs
    // a second agent on the session of the first one.
    const leftover = store.driver(thread)
    if (leftover?.process) await endIfSame(processes, leftover.process)
    agent = null

    // The queue holds these steers already (`savedQueue`). One write tells
    // the log, so a later restart does not queue them again.
    const steers = [...facts.steers]
    if (steers.length > 0) {
      commit(
        { queue: queueState },
        steers.map(([id, { turn }]) => dropSteer(turn, id)),
      )
    }

    const logFacts = restartFacts()
    const data = (leftover?.data ?? null) as DriverData | null
    const recoveries = store.thread(thread)?.recoveries ?? 0
    // A folder with no mark now waits for the owner, as a turn does when
    // the provider is gone: the resume would start a session there. The
    // check runs git, so it runs only for a cut turn with no cancel, the
    // one turn that the rule can resume. Most threads have none.
    const resumable = logFacts.cut.some((cut) => !cut.cancelled)
    const distrust =
      resumable && resumeCutTurn && unavailable === undefined
        ? untrusted()
        : null
    const plan = restartRule({
      ...logFacts,
      recoveries,
      resumeCutTurn:
        resumeCutTurn && unavailable === undefined && distrust === null,
      hasDriverData: data !== null && !facts.freshWaits,
      stop,
    })
    const ends = new Map<string, TurnEnd>(
      plan.writes.map((write) => [write.turn, write]),
    )

    // Each output is one step (rule 2). The cancel already started the next
    // queued message, so `end` writes only the result.
    for (const turn of plan.end) {
      commit({ driver: { process: null } }, stage(ends.get(turn)))
    }
    const ran = plan.ran
    if (ran.kind === "none") {
      commit({ queue: queueState, driver: { process: null } }, [])
      return
    }
    if (ran.kind === "wait") {
      const end = ends.get(ran.turn)
      commit(
        { queue: queueState, driver: { process: null } },
        stage(
          distrust !== null && ran.reason === RESTART_SUBTYPE.setting
            ? withTrustReason(end, distrust)
            : end,
        ),
      )
      return
    }
    // A resume counts in a write of its own, before the driver call, so a
    // crash inside the resume still counts toward the limit.
    store.setRecoveries(thread, recoveries + 1)
    const from = data === null ? null : resumeFrom(data)
    // The rule resumes only with saved data and a `run.start`.
    if (data === null || from === null) throw new Error("No session.")
    // The end of the cut turn goes before the `run.start` of the new one.
    const end = ends.get(ran.turn)
    prelude = { turn: ran.turn, events: end?.events ?? [] }
    let step: Awaited<ReturnType<typeof queue.resume>>
    let before: Entry[]
    try {
      step = await queue.resume(crypto.randomUUID(), data, RESTART_NOTE, from)
    } finally {
      before = prelude.entries ?? []
      prelude = null
    }
    // A stop came during the check, and the guard refused the resume. The
    // cut turn stays cut, so the next start resumes it (issue 07, item 1).
    if (step.error !== undefined && closed) return
    if (step.error !== undefined) {
      // The driver refused the resume, so no turn runs: the cut turn waits
      // for the owner, as with no session to resume.
      const events = (end?.events ?? []).map((event) =>
        event.type === "result"
          ? restartResult(RESTART_SUBTYPE.noSession, event.stoppedAt)
          : event,
      )
      commit(
        { queue: step.state, driver: { process: null } },
        stage(end && { turn: end.turn, events }),
      )
      return
    }
    commit({ queue: step.state, driver: { process: null } }, [
      ...before,
      ...step.entries,
    ])
  }

  // A message that joined after the wait has a log seq at or after it. A
  // message that a runner saved before it kept the seq counts as older.
  function waitsForOwner(): boolean {
    const since = facts.ownerWaitSeq
    if (since === null) return false
    return queueState.queued.every((queued) => (queued.logSeq ?? 0) < since)
  }

  // The mark of a failed start stands while each queued message was in the
  // queue at the failure. So the late result of a stopped turn and a remove
  // keep it, and a new message ends it. A turn start clears it in commit.
  function startFailed(failed: ReadonlySet<string> | null): boolean {
    return failed !== null && queueState.queued.every((q) => failed.has(q.id))
  }

  function startsLater(): boolean {
    return (
      !closed &&
      !deleting &&
      queueState.turn === null &&
      queueState.queued.length > 0 &&
      !startFailed(failedIds) &&
      !waitsForOwner()
    )
  }

  return {
    thread,
    command: async (command) => {
      // An archive of a thread with its own worktree snapshots the worktree
      // first (runner issue 14).
      if (
        command.type === "thread.update" &&
        command.archived === true &&
        ownWorktree !== null
      )
        return archiveCommand(command)
      // A push or a pull request of the owner that still runs: its receipt
      // comes when it ends, outside the lane.
      const pending = remoteGit.get(command.id)
      if (pending !== undefined) return pending
      const receipt = await serial(() => run(command))
      const later = remoteGit.get(command.id)
      if (later === undefined) return receipt
      try {
        return await later
      } finally {
        // The receipt is kept now, so a retry reads it from `kept`.
        remoteGit.delete(command.id)
      }
    },
    recover: (input) => {
      recovery = serial(async () => {
        recovering = true
        try {
          await recover(input)
        } catch (error) {
          // A failed check leaves the host stopped (rule 6). A resume that
          // started before the throw stops too.
          if (!closed) {
            const lane = store.lane(thread)
            if (lane.staged > 0) lane.abort()
            markCheckFailed(error)
            await halt()
          }
          throw error
        } finally {
          recovering = false
          settled = true
        }
      })
      return recovery
    },
    recovered: () => recovery.catch(() => undefined),
    asksOwner,
    working: () =>
      (!closed || deleting) &&
      (queueState.turn !== null || starting || gitRuns > 0),
    async leaveFolder() {
      await Promise.all([
        stopSetup(),
        driver?.endTasks().catch(() => undefined),
      ])
    },
    finishSetup() {
      if (closed || ownWorktree === null || ownWorktree.removedAt !== null) {
        return
      }
      if (existsSync(ownWorktree.folder)) startSetup(ownWorktree)
    },
    create: (command) => serial(() => create(command)),
    state,
    open: () => opened.open(),
    turn: () => queueState.turn,
    pauseChanged: () =>
      serial(async () => {
        // Read the wait in the lane: a "Take new runs" during the start
        // comes before the restart rule writes it (runner issue 17).
        if (waitsForOwner()) {
          emit({ type: "state", state: state() })
          options.onChange?.()
          return
        }
        const step = await queue.release()
        if (step.entries.length > 0) {
          commit({ queue: step.state }, step.entries)
          tellRefused(step.entries)
          return
        }
        starting = false
        // A failed start writes no entry, so it comes only here.
        if (step.error !== undefined) markFailed(queueState)
        emit({ type: "state", state: state() })
        options.onChange?.()
      }),
    waitingSince: () => queue.waitingSince(),
    waitsForOwner,
    startsLater,
    tasks: () => tasks,
    starting: () => starting && !closed,
    worktree: worktreeSummary,
    pending: () => pending,
    agentMode: (turn) => (agentMode?.turn === turn ? agentMode.mode : null),
    buildMode: (turn) => (buildMode?.turn === turn ? buildMode.mode : null),
    ask: (turn, request) => sink.approval(turn, request),
    facts: () => ({
      ...titleOf(facts),
      archived: facts.archived,
      ...(facts.archivedAt === null ? {} : { archivedAt: facts.archivedAt }),
      provider: facts.provider,
      place: facts.place,
      model: facts.settings.model,
      ...(facts.parent === undefined ? {} : { parent: facts.parent }),
      firstAt: facts.firstAt,
      ...(facts.origin == null
        ? {}
        : {
            startedBy: {
              id: facts.origin.automation,
              name: facts.origin.name,
            },
          }),
      ...(facts.branchOf === null ? {} : { branchOf: facts.branchOf }),
      listPlace: facts.listPlace,
      seq: facts.seq,
      workSeq: facts.workSeq,
      seenSeq: facts.seenSeq,
      section: facts.section,
      stateSince: stateSince(),
      ...facts.summary.facts,
    }),
    branchSource: () =>
      closed || deleting
        ? null
        : {
            provider: facts.provider,
            place: facts.place,
            settings: {
              ...facts.settings,
              // A narrower mode that the agent took by itself, such as plan,
              // belongs to its turn there.
              permissionMode: facts.ownerMode,
            },
            ...titleOf(facts),
            named: hasName(facts),
            untrusted: untrusted(),
            fork: driver?.fork?.bind(driver),
            dropFork: driver?.dropFork?.bind(driver),
          },
    worktreeChanged() {
      if (closed || deleting) return
      ownWorktree = store.worktree(thread)
      if (ownWorktree?.removedAt === null) {
        worktreeMade = true
        readWorktreeChanges()
      }
      options.onChange?.()
    },
    // Not a job of the lane: the mark is not an entry, and a write needs
    // no turn (protocol 5.16). The store calls are sync, so no commit runs
    // between the read of the facts and the write.
    seen(seq) {
      if (deleting) return null
      const next = raiseSeen(facts.seenSeq, seq, facts.seq)
      if (next <= facts.seenSeq) return facts.seenSeq
      const stored = store.raiseSeen(thread, next)
      if (stored === null) return null
      facts.seenSeq = stored
      options.onChange?.()
      return stored
    },
    writeTitle,
    // Not a job of the lane, as the seen mark.
    endSnooze() {
      if (deleting || facts.section.snooze === null) return
      store.endSnooze(thread)
      facts.section = { ...facts.section, snooze: null }
      options.onChange?.()
    },
    // Not a job of the lane, as the seen mark: the name is no entry.
    nameRepository(repository) {
      if (deleting || facts.place.repository) return
      store.namePlace(thread, repository)
      facts.place = { ...facts.place, repository }
      options.onChange?.()
    },
    mergeCancelled: (number) =>
      serial(async () => {
        const event: PrMergeCancelledEvent = {
          type: "pr.merge.cancelled",
          number,
        }
        commit({}, [append(queueState.turn ?? undefined, event)])
      }),
    show: (turn, event) =>
      serial(async () => {
        if (queueState.turn !== turn || !turnIsLive(turn)) return false
        commit({ holds: [event.file.id] }, [append(turn, event)])
        return true
      }),
    automation: (turn, event) =>
      serial(async () => {
        if (facts.seq === 0) return false
        commit({}, [append(turn, event)])
        return true
      }),
    note: (turn, event) =>
      serial(async () => {
        if (queueState.turn !== turn || !turnIsLive(turn)) return false
        if (facts.runTurn !== turn) return false
        commit({}, [append(turn, event)])
        return true
      }),
    quiet: (turn, event) =>
      serial(async () => {
        if (!turnIsLive(turn) || queueState.turn !== turn) return false
        commit({}, [append(turn, event)])
        return true
      }),
    asked: () => facts.asked.words,
    startedBy: () => facts.startedBy,
    link: (event, read) =>
      serial(async () => {
        // GitHub names a repository in any case: the row keeps one form.
        const linked = { ...event, repository: event.repository.toLowerCase() }
        const { repository, number, by } = linked
        const known = store
          .pullRequests(thread)
          .some((row) => row.repository === repository && row.number === number)
        if (known || facts.seq === 0) return false
        // A link by branch during a turn shows in that turn.
        const turn =
          by === "branch" ? (queueState.turn ?? undefined) : undefined
        const entry = append(turn, linked)
        // A link by branch never takes a pull request that a thread holds
        // (spec section 6, item 9). The store checks it in the write.
        const exclusive = by === "branch"
        try {
          commit({ pullRequest: { repository, number, by, read, exclusive } }, [
            entry,
          ])
        } catch (error) {
          if (error instanceof LinkHeld) return false
          throw error
        }
        return true
      }),
    subscribe(reader) {
      readers.add(reader)
      changes.open()
      return () => {
        if (readers.delete(reader)) changes.leave()
      }
    },
    // The stop of the runner. A turn that runs stops, then the host ends
    // the group that it keeps (`halt`): a driver can keep its process
    // after the stop of a turn, and Claude Code can stay open for a shell
    // in the background. The row stays for the restart check, as after a
    // crash. The wait for the lane goes here, not in `halt`: a delete and a
    // failed check call `halt` from inside a lane job, which would then
    // wait for itself (issue 07, item 1).
    close: async () => {
      await halt()
      await last
      // A driver call that was in flight at the close can still start a
      // turn, after `halt` read the turn. It stops here, and so does the
      // group that the lane kept for it.
      const late = queue.turn()
      if (late !== null && driver !== null) {
        await driver.stop(late).catch(() => undefined)
        await driver.endTasks().catch(() => undefined)
      }
      await endKept()
    },
    endTasks: async () => {
      await driver?.endTasks().catch(() => undefined)
    },
    get closed() {
      return closed
    },
    get deleting() {
      return deleting
    },
  }
}
