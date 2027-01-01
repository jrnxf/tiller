// The queue of one thread (runner issue 01). It takes the commands of a thread one at a time, in the
// order in which they came (thread protocol rule 2), and gives back a receipt
// for each one, with the entries and the state that the command made.
//
// The queue does no I/O. It talks to the agent only through the driver.
import type {
  ApprovalEvent,
  AttachmentRef,
  Command,
  DeltaEvent,
  Draft,
  KeptCommand,
  QuestionEvent,
  QuestionReply,
  QueuedDraft,
  Receipt,
  Refusal,
  ResultEvent,
  RunCancelEvent,
  RunOrigin,
  RunStartEvent,
  SlashCommand,
  SteerDropEvent,
  SteerEvent,
  StoredEventBody,
  EndedTask,
  TaskEndedEvent,
  TasksEndedEvent,
  TaskStoppedEvent,
  ThreadTask,
  TurnSetup,
  UserMessageEvent,
} from "@jrnxf/tiller/chat/protocol"

/**
 * A file of a draft as a driver gets it (runner spec 5.9, "What the driver
 * gets"). The agent reads, changes or removes `path`, its own copy. `read`
 * gives the stored bytes, never the copy, so the agent cannot change what
 * the runner sends as an image.
 */
export type DriverFile = AttachmentRef & {
  /**
   * The copy, in `threads/<thread>/files/` of the data folder. Null when
   * the runner made no copy: see `noCopy`.
   */
  path: string | null
  /**
   * Why `path` is null. "blocked": the agent put a file or a link where the
   * folder of the copy goes, and the runner makes no copy through it.
   * "failed": the system refused the copy, or has no safe call for it.
   */
  noCopy?: "blocked" | "failed"
  /** The media type of an image, from its bytes. */
  mediaType?: string
  width?: number
  height?: number
  /** The stored bytes, or null when the stored file is not the size of its row. */
  read(): Promise<Uint8Array | null>
}

/**
 * A draft as a driver gets it: the thread host adds a copy for each of its
 * attachments, in their order, before the call. The queue never sees
 * `files`, so no entry and no saved queue holds a path.
 */
export type DriverDraft = Draft & { files?: readonly DriverFile[] }

/** The commands that the queue does. The runner routes the others. */
export type QueueCommand = Extract<
  Command,
  { type: "message.send" | "queue.remove" | "queue.steer" | "turn.cancel" }
>

/**
 * The part that runs a turn of the agent. Each call but `stop` resolves when
 * the driver took the request, not when the turn ends: the runner calls
 * `ended` of the queue when the turn ends. A request must not wait on
 * `ended` of the queue, because the queue does one call at a time and would
 * wait on itself. `stop` waits only for the driver's own call of the sink.
 *
 * A request does not reject: a turn that fails to start or to run comes
 * back through `ended`. When a request rejects all the same, it did nothing:
 * a start that rejects started no turn, so no turn runs that the queue
 * cannot stop. The queue keeps each effect of the requests before it, with
 * its entry, so the state matches the agent.
 */
export type Driver = {
  /** The permission modes of the provider (runner spec 5.3). */
  readonly modes: DriverModes
  /**
   * The name of the agent for a log line, when it is not the id of the
   * provider: an ACP thread has the id of the row of its agent.
   */
  readonly agent?: string
  /**
   * The models that the driver takes, each with its name. The empty value
   * names no model: the agent picks its default.
   */
  readonly models: readonly (DriverChoice & {
    efforts?: readonly string[]
    defaultEffort?: string
  })[]
  /**
   * The driver takes the files of a draft (runner spec 5.9). A driver that
   * leaves it out takes none: the thread host refuses a draft with files
   * with `attachments_unsupported`, before the queue sees it.
   */
  readonly attachments?: boolean
  /**
   * The driver takes a message into the turn that runs. A driver that leaves
   * it out takes none: the thread offers the queue in place of a steer.
   */
  readonly steers?: boolean
  /**
   * Start a turn with a message. With `fresh`, the turn starts a new session
   * of the provider, so the agent sees no turn before it. The process that
   * the driver kept, and its tasks, end first. A later `start` goes on in
   * the new session. The steps of the thread still do not repeat.
   */
  start(
    turn: string,
    message: DriverDraft,
    setup?: Pick<TurnSetup, "session">,
  ): Promise<void>
  /**
   * Start a turn on the saved session of the thread, with a note to the
   * agent as its prompt (runner spec 5.5). It resolves as `start` does.
   */
  resume(turn: string, data: DriverData, note: string): Promise<void>
  /**
   * Send a message into the turn that runs. The agent reads it before its
   * next model call: the driver then gives a `steer.read` event with the id
   * of the draft. A message that the agent never read comes back in `unread`
   * of the outcome, so it is not lost.
   */
  steer(turn: string, message: DriverDraft): Promise<void>
  /**
   * Stop a turn. Unlike the other requests, it resolves only when the turn
   * has ended: `ended` was called for it. A stop of a turn that does not
   * run resolves at once.
   *
   * A driver with an agent process for each turn ends that process too,
   * and resolves when it is gone: a stop that takes too long kills it. A
   * driver with one agent process for the thread may keep it for the next
   * turn, as a stop cannot tell a cancel from a shutdown. Either way the
   * driver reports each agent process with `process` of the sink, and its
   * exit with `exited`. The thread host owns the end of the group: when it
   * halts, it stops the turn, then ends the group that it keeps (TERM, a
   * deadline, KILL), so a new driver of the thread never runs beside it.
   */
  stop(turn: string): Promise<void>
  /**
   * End each task of the agent in the background: close its input and end
   * its process group (runner spec 5.5). It resolves when the process
   * exited, so a new driver of the thread never runs beside it. The thread
   * host calls it after the stop of the turn, at a delete and at a stop of
   * the runner.
   */
  endTasks(): Promise<void>
  /**
   * Stop one task in the background, by its id in the list of `tasks` of
   * the sink (runner spec 5.13). The process and the other tasks live on.
   * A driver with no tasks leaves it out. It resolves false when the task
   * was gone or the agent refused the stop, and true when the agent took
   * it. A stop that took effect reaches `taskStopped` of the sink once,
   * also when the agent takes it late.
   */
  stopTask?(task: string): Promise<boolean>
  /**
   * The owner changed an option of the thread (`option.set`). A driver
   * whose agent process lives after a turn gives it the new options now, so
   * a turn that the agent starts by itself never runs in the options
   * before (runner spec 5.13). It never ends the process or its tasks: a
   * change that needs a new process waits for the next message. It
   * resolves when the agent took them, or after a grace time.
   */
  optionsChanged?(): Promise<void>
  /**
   * Copies the session of the agent up to the end of what stands before the
   * message of a turn, for a new thread ("Branch from here"). The session of
   * this thread does not change, and a turn of it may run. It gives the data
   * that the driver of the new thread starts with. Null for a message with
   * nothing before it: the new thread starts with an empty session. `title`
   * names the copy in the lists of the agent.
   *
   * It rejects with `ForkRefused` when no such point exists, and with any
   * other error when the copy failed. Either way it leaves no copy. A driver
   * that leaves `fork` out cannot branch, and no message of it is marked
   * `branchable`.
   */
  fork?(point: ForkPoint | null, title: string): Promise<DriverData>
  /**
   * Removes the session that `fork` made, when no thread came of it. `data` is
   * the answer of `fork`, so it never names the session of a thread. It never
   * rejects: a copy that stays costs only its file.
   */
  dropFork?(data: DriverData): Promise<void>
}

/** The point before the message that started `turn`. */
export type ForkPoint = {
  /** The session of the agent that the turn ran in (`run.start`). */
  session: string
  turn: string
}

/** The agent has no such point. The message is a sentence for the owner. */
export class ForkRefused extends Error {}

/**
 * How a turn ended (runner spec 5.3). The thread host stages `result` as the
 * last entry of the turn.
 */
export type TurnOutcome = {
  result: ResultEvent
  /**
   * The draft ids of the steers that the agent did not read, in order. The
   * agent never reads them later, so the queue can send each one again.
   */
  unread?: readonly string[]
  /**
   * What the driver has to tell the owner about the stop. The thread host
   * writes no `event` of a turn after its `run.cancel`, so it writes these
   * before the result.
   */
  lines?: readonly StoredEventBody[]
  /**
   * The owner stopped the turn with the answer of a card, such as "Deny and
   * stop" of Codex. No `turn.cancel` came, so the thread host writes the
   * `run.cancel` of a stop.
   */
  stoppedByAnswer?: boolean
}

/**
 * A question about a tool call. The thread host adds the `id` and the state
 * `pending`, and appends it as an `approval` event.
 */
export type ApprovalAsk = Omit<ApprovalEvent, "type" | "id" | "state">

/** The answer of the owner, as an `approval.answer` command holds it. */
export type ApprovalReply = {
  answer: "approve" | "deny" | { option: string }
  note?: string
}

/**
 * A question of the agent to the owner (thread protocol 7.6). The thread
 * host adds the `id` and the state `pending`, and appends it as a
 * `question` event.
 */
export type QuestionAsk = Omit<QuestionEvent, "type" | "id" | "state">

/**
 * The answer of the owner, as a `question.answer` command holds it: a skip,
 * or one reply for each question, in order.
 */
export type QuestionAnswer = "skip" | { answers: QuestionReply[] }

/**
 * The rejection of an approval or a question that the store cannot write
 * (thread protocol 5.15). The owner never saw it, and nothing stopped the
 * turn: the driver gives the agent a deny, or an empty answer, with this
 * message, tells the owner why, and lets the turn go on.
 */
export class AskRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AskRefused"
  }
}

/**
 * What a driver gives back (runner spec 5.3). The thread host gives the sink
 * to the driver when it makes the driver. A driver writes nothing itself
 * (runner rule 4): each call goes into the serial lane of the thread.
 */
export type DriverSink = {
  /** A stored event of the turn. It has no `seq`: the append gives one. */
  event(turn: string, event: StoredEventBody): void
  /** A delta of the turn. It never reaches the store. */
  live(turn: string, delta: DeltaEvent): void
  /**
   * The end of the turn: the last call of the driver for that turn. A turn
   * ends one time, also after a stop or a failure.
   */
  ended(turn: string, outcome: TurnOutcome): void
  /**
   * A question about a tool call. It resolves with the answer to the
   * approval that the thread host made for it. It rejects when the approval
   * closed with no answer, as at the end of the turn, and with `AskRefused`
   * when the store cannot write it.
   *
   * An abort of `withdrawn` closes an approval that is still open, with no
   * answer: the call changed, so its card is out of date. An answer that the
   * owner gave before the abort still resolves.
   */
  approval(
    turn: string,
    request: ApprovalAsk,
    withdrawn?: AbortSignal,
  ): Promise<ApprovalReply>
  /**
   * A question of the agent. It resolves with the answer of the owner to the
   * question that the thread host made for it. It rejects when the question
   * closed with no answer, as at the end of the turn, and with `AskRefused`
   * when the store cannot write it.
   */
  question(turn: string, request: QuestionAsk): Promise<QuestionAnswer>
  /** The data that the driver needs to resume the thread later. */
  saved(data: DriverData): void
  /**
   * The process group id of the agent process that the driver started for
   * `turn`. The driver names the turn: it can start the process before the
   * queue records the turn as the one that runs.
   */
  process(turn: string, pid: number): void
  /**
   * The agent process with the group id `pid` exited at `at` (ms), and the
   * driver then ended what it left in its group. `gone` is true when no
   * process of the group still ran at the end, so the group cannot exist
   * any more.
   */
  exited(turn: string, pid: number, end: { at: number; gone: boolean }): void
  /**
   * The agent started a turn by itself, as Claude Code does at the end of
   * a task in the background (runner spec 5.13). The driver makes the id.
   * It resolves true when the queue took the turn as the one that runs,
   * and false when it did not: another turn runs, or the host stopped.
   * `model` is the model that the agent runs the turn on, when the driver
   * knows it: the owner can change it after the last `run.start`.
   * `origin` says why the turn opened. The `run.start` of the turn keeps it.
   */
  begin(
    turn: string,
    model: string | undefined,
    origin: RunOrigin,
  ): Promise<boolean>
  /**
   * The live tasks of the agent in the background, the whole list, which
   * replaces the last one (runner spec 5.13). It lives in memory only.
   */
  tasks(list: readonly ThreadTask[]): void
  /**
   * A new agent process ended the live query and its tasks (runner spec
   * 5.13): the thread host writes one `tasks.ended` entry, so the owner sees
   * why a task went away. The driver calls it only when a task lived. Not
   * optional, as `mode`.
   */
  tasksEnded(ended: TasksEnded): void
  /**
   * The options whose change waits for a new agent process (`model`,
   * `mode`, `effort`), the whole list, which replaces the last one (runner
   * spec 5.13). Empty when the next message started that process. It lives
   * in memory only. Not optional, as `mode`.
   */
  pending(list: readonly string[]): void
  /**
   * A task in the background ended by itself (runner spec 5.13): the thread
   * host writes one `task.ended` entry. The driver tells it before the
   * `begin` of the turn that the agent starts for it. Not optional, as
   * `mode`.
   */
  taskEnded(ended: TaskEnded): void
  /**
   * A stop of the owner took effect (runner spec 5.13): the thread host
   * writes one `task.stopped` entry. The driver tells each stop once. Not
   * optional, as `mode`.
   */
  taskStopped(stopped: TaskStopped): void
  /**
   * The permission mode that the agent runs in now, as the agent reports
   * it. Claude Code changes its own mode in a turn (EnterPlanMode and an
   * approved ExitPlanMode), so the mode that the turn started in can be
   * stale. A driver whose agent reports no mode never calls it. Each
   * wrapper of a sink must pass it on, so it is not optional.
   */
  mode(turn: string, mode: string): void
  /**
   * The main agent changed its own mode (Claude Code reports it in a status
   * message after EnterPlanMode and an approved ExitPlanMode). The thread
   * setting follows it, so the mode pick and the next turn agree with the
   * agent. A subagent never calls it. Not optional, as `mode`.
   */
  modeChanged(mode: string): void
  /**
   * The owner changed the model with a command of the agent itself (`/model`
   * of Claude Code), "" for its default. The thread setting follows it, so
   * the model pick and the next turn agree with the agent. Not optional, as
   * `mode`.
   */
  modelChanged(model: string): void
  /**
   * The agent gave its session a title of its own (`session_info_update` of
   * ACP). The thread host decides if the thread takes it: a name wins over
   * it. Not optional, as `mode`.
   */
  titled(title: string): void
  /**
   * The commands and skills that the agent takes as `/name` now, for the
   * slash menu. Each list replaces the one before. Not in the store. A
   * driver whose agent lists none never calls it. Not optional, as `mode`.
   */
  commands(list: readonly SlashCommand[]): void
}

/** What an entry keeps of the end of a task. */
export type TaskEndFacts = Pick<
  TaskEndedEvent,
  "command" | "durationMs" | "output" | "outputCut"
>

/** What `taskEnded` tells: the fields of a `task.ended` entry. */
export type TaskEnded = Pick<
  TaskEndedEvent,
  "task" | "kind" | "status" | "description" | "exitCode"
> &
  TaskEndFacts

/** What `taskStopped` tells: the fields of a `task.stopped` entry. */
export type TaskStopped = Pick<TaskStoppedEvent, "task" | "description"> &
  TaskEndFacts

/** What `tasksEnded` tells: the fields of a `tasks.ended` entry. */
export type TasksEnded = {
  reason: TasksEndedEvent["reason"]
  options?: string[]
  tasks: EndedTask[]
}

/** The saved data of a driver. Its shape belongs to each driver. */
export type DriverData = { [key: string]: unknown }

/** A value of an option of a driver, with the name that the owner reads. */
export type DriverChoice = {
  value: string
  label: string
  /** What the choice does, in one short sentence, as a mode has. */
  line?: string
}

/** The permission modes of a provider, and the one it starts in. */
export type DriverModes = {
  modes: readonly DriverChoice[]
  default: string
  /**
   * The rank of each mode by its value, from 0 for the narrowest (tools for
   * threads spec, rule 5). A mode that has no rank here counts as the
   * widest. The rank is not a key of a choice in `modes`, because the
   * choices go on the wire as they are.
   */
  ranks: Readonly<Record<string, number>>
}

/**
 * Where the agent of one thread reaches the tool server of the runner (tools
 * for threads spec, section 5.4): the URL of each MCP path, and the bearer
 * token of the thread. A driver passes both to its agent in the MCP config
 * of its provider, never on a command line, in a file or in a log.
 */
export type ToolServerAccess = {
  urls: {
    readonly thread: string
    readonly pr: string
    readonly chat: string
    readonly automations: string
    /**
     * Only in a turn that an automation started, with a tool for it
     * (automations spec 5.7). A driver reads it at the start of each turn.
     */
    readonly run?: string | undefined
  }
  token: string
  /** Removes the tokens of the other live threads too. */
  redact?: (text: string) => string
}

/**
 * The refusals that only the queue gives. They stay out of the protocol list
 * until the runner and the real drivers land.
 */
export const QUEUE_REFUSAL = {
  /**
   * The first driver request of the command rejected, and the command
   * changed nothing. A retry of the command gets this receipt again.
   */
  agentFailed: "agent_failed",
  /** The waiting message needs a turn of its own, so it cannot steer. */
  ownTurn: "own_turn",
} as const

/**
 * The result of a turn that the owner stopped before its final result. A
 * success result that came after the stop ends the turn as an interrupt
 * would: the agent gave its answer before it read the stop. The turn reads
 * as stopped, with the usage and the cost that it spent. An error result
 * stays as it is.
 */
export function stoppedResult(result: ResultEvent): ResultEvent {
  if (result.status !== "success") return result
  return {
    ...result,
    status: "error",
    subtype: "error_during_execution",
    stopReason: null,
    terminalReason: "aborted_tools",
  }
}

/**
 * The events that the queue writes. The driver writes the rest of a turn.
 * The `run.start` is the one that the runner writes for a resumed turn, or
 * for a turn that the agent started by itself. The `result` ends the turn of
 * a waiting message whose start was refused.
 */
export type QueueEvent =
  | (UserMessageEvent & { command: string })
  | (SteerEvent & { command: string })
  | SteerDropEvent
  | RunCancelEvent
  | RunStartEvent
  | ResultEvent

/**
 * The driver refused to start a waiting message for a reason that the owner
 * must fix first, such as a folder whose mark the owner took back (runner
 * spec 5.11). The queue ends a turn for each waiting message with `result`,
 * so each one shows why it did not run, and the queue empties: a message
 * never starts later on its own, after the owner fixed the reason. A
 * message that would start at once gets `refusal` as its receipt instead.
 */
export class StartRefused extends Error {
  constructor(
    readonly refusal: Refusal,
    readonly result: ResultEvent,
  ) {
    super(refusal.message)
    this.name = "StartRefused"
  }
}

/** An entry of the log (thread protocol spec 5.1). */
export type Entry = {
  seq: number
  /** The time in milliseconds on the clock of the runner. */
  at: number
  turn?: string
  event: QueueEvent
}

/** The part of the state of a thread that the queue owns. */
export type QueueState = {
  /** The turn that runs now, or null. */
  turn: string | null
  queued: QueuedDraft[]
}

/**
 * Stages one event in the serial lane of the thread, writes nothing, and
 * gives back its entry. Its `seq` is the last `seq` of the lane plus one,
 * staged or committed (runner spec rule 3). The thread host commits the
 * staged entries with the receipt and the queue change in one write.
 */
export type Append = (turn: string, event: QueueEvent) => Entry

/**
 * What a call to the queue did. `error` is the rejection of a driver
 * request, when one rejected. A command whose later request rejected is
 * accepted all the same, with the effects before the failure.
 */
export type Step = { entries: Entry[]; state: QueueState; error?: unknown }

export type Taken = Step & { receipt: Receipt }

/** The fields of the `run.start` that the runner writes for a resume. */
export type ResumeFrom = Pick<RunStartEvent, "model" | "tools" | "sessionId">

/**
 * Where a queue starts: from the store, after the restart rule (runner spec
 * 5.4). A new thread leaves each field out.
 */
export type QueueStart = {
  /**
   * The turn that runs, from the restart outcome. Never the turn of the
   * saved queue: it and the log can disagree after a cancel.
   */
  turn?: string | null
  /** The messages that wait, in order, as the store keeps them. */
  queued?: readonly QueuedDraft[]
  /** Each command that the thread took, with its receipt. */
  kept?: readonly KeptCommand[]
}

export type ThreadQueue = {
  /**
   * The turn that the driver runs, or null. It changes as soon as a driver
   * request succeeds, before the step commits. So after a failed commit it
   * names the turn that the thread host must stop.
   */
  turn(): string | null
  /** Do one command. A command with a known id gets its first receipt. */
  take(command: QueueCommand): Promise<Taken>
  /**
   * The driver says that a turn ended. The next queued message starts the
   * next turn. The end of a turn that the queue cut already does nothing.
   * An accepted `turn.cancel` also starts the next queued message: a cancel
   * stops the turn only (runner spec, "A cancel and the queue"). While the
   * queue is held, neither starts one (runner spec 5.14). A
   * queued message that fails to start stays first in the queue. It waits
   * with no turn until the next `message.send`, which queues its own message
   * and then starts the first one. The same holds when a log write fails
   * after the driver stopped a turn.
   *
   * `unread` holds the draft ids of the steers that the agent never read.
   * They go to the front of the queue, as in Claude Code. The host stages
   * their `steer.drop` entries, because those go before the `result`.
   */
  ended(turn: string, unread?: readonly string[]): Promise<Step>
  /**
   * Starts the first waiting message when no turn runs, as at the end of a
   * turn: the step of "Take new runs" (runner spec 5.14). It does nothing
   * while the queue is held, or when a turn runs.
   */
  release(): Promise<Step>
  /**
   * When the first waiting message began to wait, while no turn runs, or
   * null. "Take new runs" starts the threads by it, the oldest first.
   */
  waitingSince(): number | null
  /**
   * Start a turn on the saved session of the thread (runner spec 5.5), in
   * the serial lane of the queue. A `message.send` during that turn goes to
   * the queue, as during any turn. The step holds the first entry of the
   * new turn: a `run.start` with `resumed` true. The note goes to the driver
   * only: no `user.message` holds it. It throws when a turn runs.
   */
  resume(
    turn: string,
    data: DriverData,
    note: string,
    from: ResumeFrom,
  ): Promise<Step>
  /**
   * Take a turn that the driver started by itself (runner spec 5.13), in
   * the serial lane of the queue, as `resume` does with no driver call.
   * The step holds the first entry of the turn: a `run.start` with that
   * `origin`. A turn that runs refuses it: the step holds no entry, and
   * `taken` is false.
   */
  task(
    turn: string,
    from: ResumeFrom,
    origin: RunOrigin,
  ): Promise<Step & { taken: boolean }>
}
