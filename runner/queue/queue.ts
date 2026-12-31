// The queue of one thread. See ./types.ts.
import {
  decide,
  type Draft,
  isAutomationFrom,
  isDeviceFrom,
  isThreadFrom,
  isWatchFrom,
  type KeptCommand,
  type MessageFrom,
  type QueuedDraft,
  type Receipt,
  REFUSAL,
  type ResultEvent,
  type Refusal,
  type RunCancelCause,
  sendHow,
  type TurnSetup,
} from "@jrnxf/tiller/chat/protocol"

import {
  agentText,
  namedFiles,
  promptTitle,
  referenceBlock,
} from "../tools/references"
import { QUEUE_MAX_BYTES, queueFits } from "./size"
import { QUEUE_REFUSAL, StartRefused } from "./types"

import type {
  Append,
  Driver,
  Entry,
  QueueCommand,
  QueueEvent,
  QueueStart,
  QueueState,
  Step,
  Taken,
  ThreadQueue,
} from "./types"

/**
 * A message that waits for its turn, with the command that sent it, and who
 * sent it when that is not the owner (tools for threads spec 5.8). `at` is
 * when it began to wait, on the clock of the queue: "Take new runs" starts
 * the oldest one first, across threads (runner spec 5.14). `logSeq` is the
 * last `seq` of the log when it joined, so the host tells it from a later
 * entry by the log, not by the clock. `setup` says how its turn starts.
 */
type Waiting = {
  command: string
  draft: Draft
  setup: TurnSetup
  from?: MessageFrom
  at: number
  logSeq?: number
}

/**
 * What one call to the queue did so far. `command` is the id of the command
 * that the call does, and `own` is the last entry that this command wrote.
 */
type Doing = {
  command?: string
  entries: Entry[]
  own?: Entry
  /** A driver request was made. */
  called: boolean
}

/** A driver request rejected. The effects before it stay. */
class DriverFailed extends Error {
  constructor(readonly reason: unknown) {
    super("A driver request rejected.", { cause: reason })
  }
}

// Each state change comes in the same step as the driver result that it
// follows, before the write to the log. So a request or a write that throws
// leaves the state that the driver made, and nothing runs two times.
async function request(doing: Doing, call: () => Promise<void>) {
  doing.called = true
  try {
    await call()
  } catch (error) {
    throw new DriverFailed(error)
  }
}

/** The setup of a command, a queued message or an entry, and nothing else. */
export function setupOf({ session, options }: TurnSetup): TurnSetup {
  return {
    ...(session === undefined ? {} : { session }),
    ...(options === undefined ? {} : { options }),
  }
}

/** A waiting message as the state and the store hold it. */
function queuedOf(waiting: Waiting): QueuedDraft {
  const { command, draft, setup, from, at, logSeq } = waiting
  return {
    id: command,
    text: draft.text,
    at,
    ...(logSeq === undefined ? {} : { logSeq }),
    draftId: draft.id,
    ...partsOf(draft),
    ...setup,
    ...(from === undefined ? {} : { from }),
  }
}

const queueFull: Refusal = {
  code: REFUSAL.queueFull,
  message: `The queue of this thread is full: at most ${QUEUE_MAX_BYTES / 1024 / 1024} MB of messages can wait. Send it again when a waiting message starts, or remove one from the queue.`,
}

const queuedUnknown: Refusal = {
  code: REFUSAL.queuedUnknown,
  message: "The message is no longer in the queue.",
}

/** True for the owner's words: no `from`, or a device of the owner. */
function ownerOf(from: MessageFrom | undefined): boolean {
  return from === undefined || isDeviceFrom(from)
}

/**
 * The line that the driver gets before the text of a message that is not
 * the owner's words (tools for threads spec 5.8), so the agent can tell it
 * from the owner. Only the driver gets it: the log keeps the text as sent,
 * and the `from` of the log marks it for a screen. A title is text of an
 * agent, so it is one line with no quotes or brackets.
 */
export function fromHeading(
  from: MessageFrom,
  titleOf: (thread: string) => string | undefined = () => undefined,
): string {
  if (isThreadFrom(from)) {
    // The title drops quotes and brackets, so it cannot fake the end of
    // the heading.
    return `[From thread "${promptTitle(titleOf(from.thread))}" (${from.thread}), not the owner]`
  }
  if (isWatchFrom(from)) {
    return `[From the watch of pull request ${from.repository}#${from.number}, not the owner]`
  }
  if (isAutomationFrom(from)) {
    // A name can be the text of an agent, so it is cleaned as a title is.
    return `[From the automation "${promptTitle(from.name)}", not the owner]`
  }
  return "[Not from the owner]"
}

function receiptOf(
  command: QueueCommand,
  doing: Doing,
  refusal?: Refusal,
): Receipt {
  if (refusal) return { command: command.id, state: "refused", reason: refusal }
  const seq = doing.own?.seq
  return {
    command: command.id,
    state: "accepted",
    ...(seq === undefined ? {} : { seq }),
  }
}

/**
 * What a message carries beside its text and its ids. The queue and the log
 * keep each one, so a message that waits keeps the time zone it was sent
 * with (automations spec 5.12).
 */
function partsOf({
  attachments,
  notes,
  timeZone,
}: Pick<Draft, "attachments" | "notes" | "timeZone">) {
  return {
    ...(attachments ? { attachments } : {}),
    ...(notes ? { notes } : {}),
    ...(timeZone ? { timeZone } : {}),
  }
}

/**
 * An agent writes the summary before the message of this command. A branch
 * there would hold the summary, and not the conversation that its log shows.
 */
const COMPACT = /^\s*\/compact(?:\s|$)/i

/** The driver as the queue uses it. The thread host ends the tasks. */
export type QueueDriver = Omit<
  Driver,
  | "endTasks"
  | "stopTask"
  | "optionsChanged"
  | "start"
  | "stop"
  | "fork"
  | "dropFork"
> & {
  /** As `stop` of the driver, with the `unread` of the outcome. */
  stop(turn: string): Promise<readonly string[]>
  /** The host applies the options of the setup, and the driver its session. */
  start(
    turn: string,
    message: Draft,
    setup: TurnSetup,
    /** Who sent the message, when that is not the owner. */
    from: MessageFrom | undefined,
  ): Promise<void>
}

export function makeQueue(options: {
  driver: QueueDriver
  append: Append
  /** The state from the store. A new thread leaves it out. */
  from?: QueueStart
  /** The driver has `fork`: a message that starts a turn is `branchable`. */
  forks?: () => boolean
  /**
   * The title of a thread ("" when it has none), or undefined when this
   * runner holds no such thread. The heading of a message that a thread
   * sent and the reference blocks read it. With no lookup, a message gets
   * no reference block.
   */
  titleOf?: (thread: string) => string | undefined
  /**
   * "Pause new runs" is on (runner spec 5.14): the queue starts no new turn,
   * and each message that would start one waits. A resume and a cancel run
   * as before. `release` starts the first message when it goes off.
   */
  held?: () => boolean
  now?: () => number
  /** The last `seq` of the log of the thread, for `logSeq`. */
  logSeq?: () => number
}): ThreadQueue {
  const { append } = options
  const held = options.held ?? (() => false)
  const now = options.now ?? Date.now
  const logSeq = options.logSeq
  const from = options.from ?? {}
  const kept = new Map<string, KeptCommand>(
    (from.kept ?? []).map((one) => [one.command.id, one]),
  )
  let turn: string | null = from.turn ?? null
  // A saved message keeps the time it joined the queue, so the oldest
  // message across threads still starts first after a restart. A message
  // that a runner saved before it kept the time waits from the load.
  const loadedAt = now()
  let waiting: Waiting[] = (from.queued ?? []).map((queued) => ({
    at: queued.at ?? loadedAt,
    ...(queued.logSeq === undefined ? {} : { logSeq: queued.logSeq }),
    command: queued.id,
    draft: {
      id: queued.draftId ?? queued.id,
      text: queued.text,
      ...partsOf(queued),
    },
    setup: setupOf(queued),
    ...(queued.from === undefined ? {} : { from: queued.from }),
  }))
  // The steers of the turn that runs, by draft id, so one that the agent
  // never reads goes back to the queue.
  let steers = new Map<string, Waiting>()
  let last: Promise<unknown> = Promise.resolve()

  // One call at a time, in the order of the calls (rule 2). A call that
  // throws does not stop the calls after it.
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const result = last.then(work)
    last = result.catch(() => undefined)
    return result
  }

  function state(): QueueState {
    return { turn, queued: waiting.map(queuedOf) }
  }

  /**
   * Whether `message` can wait behind the messages `others` (thread protocol
   * issue 19). The queue never drops or cuts a message, so a message over
   * the cap is refused before anything changes.
   */
  function hasRoom(message: Waiting, others: readonly Waiting[]): boolean {
    return queueFits([...others, message].map(queuedOf))
  }

  function write(
    doing: Doing,
    inTurn: string,
    event: QueueEvent,
    mine: boolean,
  ) {
    const entry = append(inTurn, event)
    doing.entries.push(entry)
    if (mine) doing.own = entry
  }

  /**
   * The draft as the driver gets it. A message of an agent or of the runner
   * starts with its heading. A resume goes on in the same session, which
   * holds it, and such a message never steers (see `message.send` below).
   * Its own lines that read as a line of the runner are escaped.
   * A file link reads as the name of its file.
   * A block for each thread link follows the text (spec 5.10). The log
   * keeps the text as sent.
   */
  function forDriver(draft: Draft, sender: MessageFrom | undefined): Draft {
    const { titleOf } = options
    // A message from a device of the owner is the owner's words: no heading,
    // and no escape.
    const from = ownerOf(sender) ? undefined : sender
    const words = namedFiles(draft.text)
    const parts = [
      ...(from === undefined ? [] : [fromHeading(from, titleOf)]),
      from === undefined ? words : agentText(words),
      ...(titleOf === undefined ? [] : [referenceBlock(draft.text, titleOf)]),
    ].filter((part) => part !== "")
    const text = parts.join("\n\n")
    return text === draft.text ? draft : { ...draft, text }
  }

  async function start(doing: Doing, next: Waiting, queued: boolean) {
    const id = crypto.randomUUID()
    const sent = forDriver(next.draft, next.from)
    await request(doing, () =>
      options.driver.start(id, sent, next.setup, next.from),
    )
    turn = id
    waiting = waiting.filter((w) => w !== next)
    const { draft, command, setup, from } = next
    const event: QueueEvent = {
      type: "user.message",
      text: draft.text,
      draftId: draft.id,
      ...(queued ? { queuedId: command } : {}),
      ...partsOf(draft),
      ...setup,
      ...(from === undefined ? {} : { from }),
      command,
      ...(options.forks?.() === true && !COMPACT.test(draft.text)
        ? { branchable: true }
        : {}),
    }
    write(doing, id, event, command === doing.command)
  }

  async function startNext(doing: Doing) {
    const next = waiting[0]
    if (next === undefined) return
    try {
      await start(doing, next, true)
    } catch (thrown) {
      if (!(thrown instanceof DriverFailed)) throw thrown
      if (!(thrown.reason instanceof StartRefused)) throw thrown
      refuseWaiting(doing, thrown.reason.result)
    }
  }

  /**
   * Ends a turn for each waiting message, with the `result` that says why
   * it did not start, and empties the queue (see `StartRefused`).
   */
  function refuseWaiting(doing: Doing, result: ResultEvent) {
    for (const next of waiting) {
      const id = crypto.randomUUID()
      const { draft, command, setup, from } = next
      write(
        doing,
        id,
        {
          type: "user.message",
          text: draft.text,
          draftId: draft.id,
          queuedId: command,
          ...partsOf(draft),
          ...setup,
          ...(from === undefined ? {} : { from }),
          command,
        },
        command === doing.command,
      )
      write(doing, id, { ...result, errors: [...result.errors] }, false)
    }
    waiting = []
  }

  /** Sends a message into the turn that runs. A rejection changes nothing. */
  async function steer(doing: Doing, running: string, message: Waiting) {
    const { draft, command, from } = message
    const sent = forDriver(draft, undefined)
    await request(doing, () => options.driver.steer(running, sent))
    steers.set(draft.id, message)
    waiting = waiting.filter((w) => w !== message)
    write(
      doing,
      running,
      {
        type: "steer",
        id: draft.id,
        text: draft.text,
        ...partsOf(draft),
        // The device of the owner. No other sender steers.
        ...(from === undefined ? {} : { from }),
        command,
      },
      true,
    )
  }

  /** The steers with these ids go first in the queue, in their order. */
  function giveBack(unread: readonly string[]): string[] {
    const back = unread.flatMap((id) => steers.get(id) ?? [])
    steers = new Map()
    waiting = [...back, ...waiting]
    return back.map((message) => message.draft.id)
  }

  /**
   * Stops the turn that runs. `cause` goes on the `run.cancel` (protocol
   * spec 5.19): `stop` for a `turn.cancel`, from the owner or from a tool of
   * another thread, and `send_now` for a `message.send` that interrupts.
   */
  async function cut(
    doing: Doing,
    running: string,
    cause: RunCancelCause,
    first?: Waiting,
  ) {
    let unread: readonly string[] = []
    await request(doing, async () => {
      unread = await options.driver.stop(running)
    })
    turn = null
    const dropped = giveBack(unread)
    if (first) waiting = [first, ...waiting]
    for (const id of dropped) {
      write(doing, running, { type: "steer.drop", id }, false)
    }
    write(
      doing,
      running,
      { type: "run.cancel", from: "running", step: null, cause },
      true,
    )
  }

  async function run(
    command: QueueCommand,
    doing: Doing,
  ): Promise<Refusal | undefined> {
    switch (command.type) {
      case "message.send": {
        const message: Waiting = {
          at: now(),
          ...(logSeq === undefined ? {} : { logSeq: logSeq() }),
          command: command.id,
          draft: command.draft,
          setup: setupOf(command),
          ...(command.from === undefined ? {} : { from: command.from }),
        }
        // A message of an agent or of the runner never steers: it waits as
        // `auto` does, and reads as a notice when its turn starts. A message from a device of the
        // owner steers, as the owner's words do. A message with its own
        // session or options never steers: it needs a turn of its own.
        const own =
          command.session !== undefined || command.options !== undefined
        const how =
          (own || !ownerOf(command.from)) && command.how === "steer"
            ? "auto"
            : sendHow(command.how, turn !== null)
        if (turn === null) {
          if (held()) {
            if (!hasRoom(message, waiting)) return queueFull
            waiting = [...waiting, message]
            return
          }
          if (waiting.length === 0) {
            await start(doing, message, false)
            return
          }
          // A queued message failed to start before. This message joins the
          // queue first, so a second failure of the older one loses nothing.
          // The older one leaves when it starts, so it takes no room here:
          // a send must be able to start a full queue again. Each failure
          // then leaves the queue at most one message over the cap.
          if (!hasRoom(message, waiting.slice(1))) return queueFull
          waiting = [...waiting, message]
          await startNext(doing)
          return
        }
        if (how === "auto") {
          if (!hasRoom(message, waiting)) return queueFull
          waiting = [...waiting, message]
          return
        }
        if (how === "steer") {
          try {
            await steer(doing, turn, message)
          } catch (thrown) {
            if (!(thrown instanceof DriverFailed)) throw thrown
            // The turn ends right now, or the agent takes no message in it.
            // The message waits for the next turn, so it is not lost.
            if (!hasRoom(message, waiting)) return queueFull
            waiting = [...waiting, message]
          }
          return
        }
        // While paused, the message stays in the queue after the stop.
        if (held() && !hasRoom(message, waiting)) return queueFull
        // The message waits first before the stop, so a failed start or a
        // failed write leaves it queued once, as after `ended`.
        await cut(doing, turn, "send_now", message)
        // The stop works while paused, and the message waits first.
        if (held()) return
        await start(doing, message, false)
        return
      }
      case "queue.steer": {
        const message = waiting.find((w) => w.command === command.queued)
        if (message === undefined) return queuedUnknown
        if (turn === null) {
          return {
            code: REFUSAL.turnEnded,
            message:
              "No turn runs, so the message waits for a turn of its own.",
          }
        }
        const { session, options: own } = message.setup
        if (
          !ownerOf(message.from) ||
          session !== undefined ||
          own !== undefined
        ) {
          return {
            code: QUEUE_REFUSAL.ownTurn,
            message: "The message needs a turn of its own.",
          }
        }
        try {
          await steer(doing, turn, message)
        } catch (thrown) {
          if (!(thrown instanceof DriverFailed)) throw thrown
          return {
            code: QUEUE_REFUSAL.agentFailed,
            message: "The agent did not take the message. It stays queued.",
          }
        }
        return
      }
      case "queue.remove": {
        if (!waiting.some((w) => w.command === command.queued)) {
          return queuedUnknown
        }
        waiting = waiting.filter((w) => w.command !== command.queued)
        return
      }
      case "turn.cancel": {
        // decide() refused a cancel of any turn but the one that runs.
        await cut(doing, command.turn, "stop")
        if (!held()) await startNext(doing)
        return
      }
    }
  }

  /** Starts the first waiting message, as at the end of a turn. */
  async function next(): Promise<Step> {
    const doing: Doing = { entries: [], called: false }
    if (held()) return { entries: doing.entries, state: state() }
    try {
      await startNext(doing)
    } catch (thrown) {
      if (!(thrown instanceof DriverFailed)) throw thrown
      return { entries: doing.entries, state: state(), error: thrown.reason }
    }
    return { entries: doing.entries, state: state() }
  }

  return {
    turn: () => turn,
    // The oldest message of the queue, also behind a Send now message.
    waitingSince: () =>
      turn !== null || waiting.length === 0
        ? null
        : Math.min(...waiting.map((message) => message.at)),
    take: (command) =>
      serial(async (): Promise<Taken> => {
        const decided = decide(kept, { turn, approvals: new Map() }, command)
        if (decided !== null && decided.kind !== "new") {
          if (decided.kind === "refused") {
            kept.set(command.id, { command, receipt: decided.receipt })
          }
          return { receipt: decided.receipt, entries: [], state: state() }
        }
        const doing: Doing = { command: command.id, entries: [], called: false }
        const before = { turn, waiting }
        let refusal: Refusal | undefined
        let error: { error: unknown } | undefined
        try {
          refusal = await run(command, doing)
        } catch (thrown) {
          if (!(thrown instanceof DriverFailed)) {
            // A write failed after the driver acted: a retry must not act again.
            if (doing.called) {
              kept.set(command.id, {
                command,
                receipt: receiptOf(command, doing),
              })
            }
            throw thrown
          }
          error = { error: thrown.reason }
          const changed =
            doing.entries.length > 0 ||
            turn !== before.turn ||
            waiting !== before.waiting
          // A start that the driver refused for a reason of the owner, such
          // as a mark taken back after the command's own check, says why.
          if (!changed) {
            refusal =
              thrown.reason instanceof StartRefused
                ? { ...thrown.reason.refusal }
                : {
                    code: QUEUE_REFUSAL.agentFailed,
                    message: "The agent failed to take the command.",
                  }
          }
        }
        const receipt = receiptOf(command, doing, refusal)
        kept.set(command.id, { command, receipt })
        return { receipt, entries: doing.entries, state: state(), ...error }
      }),
    ended: (ended, unread = []) =>
      serial(async (): Promise<Step> => {
        if (ended !== turn) return { entries: [], state: state() }
        turn = null
        giveBack(unread)
        return next()
      }),
    release: () =>
      serial(async (): Promise<Step> => {
        if (turn !== null) return { entries: [], state: state() }
        return next()
      }),
    resume: (id, data, note, resumed) =>
      serial(async (): Promise<Step> => {
        if (turn !== null) {
          throw new Error(`The turn ${turn} runs, so no turn can resume.`)
        }
        const doing: Doing = { entries: [], called: false }
        try {
          await request(doing, () => options.driver.resume(id, data, note))
        } catch (thrown) {
          if (!(thrown instanceof DriverFailed)) throw thrown
          return { entries: [], state: state(), error: thrown.reason }
        }
        turn = id
        write(
          doing,
          id,
          { type: "run.start", ...resumed, resumed: true },
          false,
        )
        return { entries: doing.entries, state: state() }
      }),
    task: (id, from) =>
      serial(async () => {
        const doing: Doing = { entries: [], called: false }
        // A turn of the queue ran first: the driver gives the steps of its
        // own turn to it (runner spec 5.13, the read-back rule).
        if (turn !== null) return { entries: [], state: state(), taken: false }
        turn = id
        write(
          doing,
          id,
          { type: "run.start", ...from, resumed: false, origin: "task" },
          false,
        )
        return { entries: doing.entries, state: state(), taken: true }
      }),
  }
}
