// One thread (protocol 5.4, 5.5, 5.13 and 5.14): `GET
// /v1/threads/:thread/events`, `POST /v1/threads/:thread/commands` and `GET
// /v1/threads/:thread/history`, as `runner/server/server.ts` serves them.
// The stream takes its cursor from `after=` or the `Last-Event-ID` header,
// and its tail from `tail=`. A command gets its receipt, and writes its
// entries to the log.
import { CLAUDE_PROVIDER } from "@jrnxf/tiller/chat/client"
import {
  commandErrorMessage,
  commandSchema,
  decide,
  effortOption,
  ENTRY_MAX_BYTES,
  entryFrame,
  formatCursor,
  messageFits,
  pageOf,
  parseCursor,
  readPageTurns,
  readTail,
  receiptSchema,
  refuseUnknownCommand,
  REFUSAL,
  sendHow,
  tailOf,
  type Command,
  type Draft,
  type Entry,
  type Receipt,
  type RunCancelCause,
} from "@jrnxf/tiller/chat/protocol"

import { ownerGit } from "./git"
import { unapprovedCreate } from "./git-commands"
import { cursorOf, problem, sse, stream, type FakeModule } from "./http"
import { fakeModels } from "./providers"
import { answerQuestion, cancelQuestions, questionViews } from "./question"
import { playReply, resultEvent, runningTurn, stopReply } from "./reply"
import { untrustedCreate } from "./repositories"
import { runnerState } from "./store"

import type { FakeStore, FakeThread, ThreadFrame } from "./store"

/** The refusal code of the runner for a thread it does not hold (`CORE_REFUSAL`). */
const THREAD_UNKNOWN = "thread_unknown"

const THREAD_PATH = /^\/v1\/threads\/([^/]+)\/(events|commands|history)$/

function entryMessage(thread: FakeThread, entry: Entry): string {
  return sse(
    entry.event.type,
    entryFrame(entry),
    formatCursor({ log: thread.log, seq: entry.seq }),
  )
}

function frameMessage(thread: FakeThread, frame: ThreadFrame): string {
  switch (frame.type) {
    case "entry":
      return entryMessage(thread, frame.entry)
    case "state":
      return sse("session", { ...frame.state, type: "session" })
    case "delta":
      return sse(frame.delta.type, frame.delta)
  }
}

function events(
  request: Request,
  url: URL,
  store: FakeStore,
  thread: FakeThread,
): Response {
  const text = cursorOf(request, url)
  const cursor = text === null ? null : parseCursor(text)
  if (text !== null && cursor === null) {
    return problem(
      400,
      "cursor_invalid",
      "The cursor is not one of this runner.",
    )
  }
  const tail = readTail(url.searchParams.get("tail"))
  if (!tail.ok) return problem(400, "query_invalid", tail.message)
  // A cursor of another log, or past the end, reads the log again: the
  // whole log, or its tail after a gap.
  const known =
    cursor !== null &&
    cursor.log === thread.log &&
    cursor.seq <= thread.entries.length
  const read =
    known || tail.value === null
      ? null
      : tailOf({ id: thread.log, entries: thread.entries }, tail.value)
  const entries = known
    ? thread.entries.slice(cursor.seq)
    : (read?.entries ?? thread.entries)
  const gap = read?.gap ?? null
  const first = [
    sse("clock", { type: "clock", now: Date.now() }),
    ...(cursor !== null && !known ? [sse("reset", { type: "reset" })] : []),
    ...(gap === null
      ? []
      : [
          sse("gap", {
            type: "gap",
            before: formatCursor(gap.before),
            turns: gap.turns,
          }),
        ]),
    sse("session", { ...thread.state, type: "session" }),
    ...entries.map((entry) => entryMessage(thread, entry)),
    sse("live", { type: "live" }),
  ]
  return stream(request, first, (send) =>
    store.subscribe(thread.id, (frame) => send(frameMessage(thread, frame))),
  )
}

/** A history page of the log in memory (thread protocol 5.14). */
function history(url: URL, thread: FakeThread | undefined): Response {
  if (thread === undefined) {
    return problem(404, "thread_unknown", "This runner holds no such thread.")
  }
  const turns = readPageTurns(url.searchParams.get("turns"))
  if (!turns.ok) return problem(400, "query_invalid", turns.message)
  const text = url.searchParams.get("before")
  if (text === null) {
    return problem(400, "query_invalid", "A page needs a before cursor.")
  }
  const before = parseCursor(text)
  if (
    before === null ||
    before.log !== thread.log ||
    before.seq < 1 ||
    before.seq > thread.entries.length
  ) {
    return problem(
      400,
      "cursor_invalid",
      "The cursor is not one of the log of this thread.",
    )
  }
  return Response.json(
    pageOf(
      { id: thread.log, entries: thread.entries },
      before.seq,
      turns.value,
    ),
  )
}

/** The approvals of a thread, and whether each has an answer. */
function approvals(thread: FakeThread): Map<string, "open" | "answered"> {
  const map = new Map<string, "open" | "answered">()
  for (const { event } of thread.entries) {
    const id = (event as { id?: unknown }).id
    if (typeof id !== "string") continue
    if (event.type === "approval") map.set(id, "open")
    if (event.type === "approval.update") map.set(id, "answered")
  }
  return map
}

/** The option ids of each approval that offers a list, as the runner. */
function approvalOptions(thread: FakeThread): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const { event } of thread.entries) {
    if (event.type !== "approval") continue
    const { id, options } = event as {
      id?: unknown
      options?: { id: string }[]
    }
    if (typeof id === "string" && options !== undefined) {
      map.set(
        id,
        options.map((option) => option.id),
      )
    }
  }
  return map
}

/** The option that an answer of an approval chose. */
function answerOption(
  thread: FakeThread,
  approval: string,
  answer: "approve" | "deny" | { option: string },
) {
  if (typeof answer === "string") return undefined
  const event = thread.entries.find(
    (entry) =>
      entry.event.type === "approval" &&
      (entry.event as { id?: unknown }).id === approval,
  )?.event as
    | { options?: { id: string; kind: string; mode?: string }[] }
    | undefined
  return event?.options?.find((o) => o.id === answer.option)
}

/** The rule of the runner: only "approve" or a known allow option allows. */
function answerDenies(
  thread: FakeThread,
  approval: string,
  answer: "approve" | "deny" | { option: string },
): boolean {
  if (answer === "approve") return false
  if (answer === "deny") return true
  const option = answerOption(thread, approval, answer)
  return option?.kind.startsWith("allow") !== true
}

function accepted(command: Command, seq?: number): Receipt {
  return receiptSchema.parse({
    command: command.id,
    state: "accepted",
    ...(seq === undefined ? {} : { seq }),
  })
}

function refused(command: Command, code: string, message: string): Receipt {
  return receiptSchema.parse({
    command: command.id,
    state: "refused",
    reason: { code, message },
  })
}

/** The refusal of a command that the fake source does not take yet. */
function notYet(command: Command): Receipt {
  // A later issue adds each such command to the fake source.
  return refused(
    command,
    REFUSAL.commandUnknown,
    `The fake source does not take the command ${command.type} yet.`,
  )
}

/** Starts a turn for a message, and the next queued one after it. */
function startTurn(
  store: FakeStore,
  thread: FakeThread,
  text: string,
  extra: Record<string, unknown>,
): Entry {
  const turn = crypto.randomUUID()
  const entry = store.append(
    thread.id,
    { type: "user.message", text, branchable: true, ...extra },
    { turn },
  )
  store.setState(thread.id, {
    state: "running",
    can: { ...thread.state.can, cancel: true },
  })
  playReply(store, thread, turn, text, () => {
    // Only the reads of steers can still wait.
    stopReply(thread)
    giveBackSteers(store, thread, turn)
    drain(store, thread)
  })
  return entry
}

/** How long the fake agent takes to read a message in its turn. */
const STEER_READ_MS = 1_500

/**
 * A message into the turn that runs. The agent reads it a moment later. As
 * on the runner, a turn that ends first gives it back to the queue.
 */
function steer(
  store: FakeStore,
  thread: FakeThread,
  turn: string,
  draft: Pick<Draft, "id" | "text" | "attachments" | "notes">,
): Entry {
  const { id, text, attachments, notes } = draft
  const entry = store.append(
    thread.id,
    {
      type: "steer",
      id,
      text,
      ...(attachments === undefined ? {} : { attachments }),
      ...(notes === undefined ? {} : { notes }),
    },
    { turn },
  )
  const timer = setTimeout(() => {
    thread.timers.delete(timer)
    store.append(thread.id, { type: "steer.read", id }, { turn })
  }, STEER_READ_MS)
  thread.timers.add(timer)
  return entry
}

/** Puts the steers that the turn never read first in the queue. */
function giveBackSteers(store: FakeStore, thread: FakeThread, turn: string) {
  const over = new Set<unknown>()
  const steers: Draft[] = []
  for (const { event, turn: of } of thread.entries) {
    if (of !== turn) continue
    if (event.type === "steer") steers.push(event as unknown as Draft)
    if (event.type === "steer.read" || event.type === "steer.drop") {
      over.add((event as { id?: unknown }).id)
    }
  }
  const unread = steers.filter((one) => !over.has(one.id))
  if (unread.length === 0) return
  for (const { id } of unread) {
    store.append(thread.id, { type: "steer.drop", id }, { turn })
  }
  const back = unread.map(({ id, text, attachments, notes }) => ({
    id: crypto.randomUUID(),
    draftId: id,
    text,
    ...(attachments === undefined ? {} : { attachments }),
    ...(notes === undefined ? {} : { notes }),
  }))
  store.setState(thread.id, { queued: [...back, ...thread.state.queued] })
}

/** Ends the turn: the next queued message starts, else the thread is idle. */
function drain(store: FakeStore, thread: FakeThread) {
  const [next, ...rest] = thread.state.queued
  if (next === undefined) {
    store.setState(thread.id, {
      state: "idle",
      can: { ...thread.state.can, cancel: false },
    })
    return
  }
  store.setState(thread.id, { queued: rest })
  startTurn(store, thread, next.text, {
    queuedId: next.id,
    ...(next.draftId === undefined ? {} : { draftId: next.draftId }),
    ...(next.attachments === undefined
      ? {}
      : { attachments: next.attachments }),
    ...(next.notes === undefined ? {} : { notes: next.notes }),
  })
}

/**
 * Ends a running turn as a stop does: the cancel, each open approval, the
 * result. The cancel names its cause, as the runner queue does (protocol
 * spec 5.19).
 */
function cancelTurn(
  store: FakeStore,
  thread: FakeThread,
  turn: string,
  cause: RunCancelCause,
) {
  stopReply(thread)
  store.append(
    thread.id,
    {
      type: "run.cancel",
      from: thread.state.state === "waiting" ? "waiting" : "running",
      step: null,
      cause,
    },
    { turn },
  )
  return () => {
    cancelQuestions(store, thread)
    for (const [id, state] of approvals(thread)) {
      if (state === "open") {
        store.append(
          thread.id,
          { type: "approval.update", id, state: "cancelled", note: null },
          { turn },
        )
      }
    }
    giveBackSteers(store, thread, turn)
    return store.append(thread.id, resultEvent("error"), { turn })
  }
}

/** How long the fake agent takes to stop a task. */
const TASK_STOP_MS = 600
/** The stops that are out, by store, then by thread and task. */
const taskStops = new WeakMap<FakeStore, Set<string>>()

function run(store: FakeStore, thread: FakeThread, command: Command): Receipt {
  const turn = runningTurn(thread)
  const decision = decide(
    thread.kept,
    {
      turn,
      approvals: approvals(thread),
      approvalOptions: approvalOptions(thread),
      questions: questionViews(thread),
    },
    command,
  )
  if (decision !== null && decision.kind !== "new") return decision.receipt
  switch (command.type) {
    case "message.send": {
      // As the runner: a message of the owner takes the thread out of the
      // archive.
      const summary = store.summaries().find((row) => row.id === thread.id)
      if (summary?.archived === true) {
        store.append(thread.id, { type: "thread.update", archived: false })
      }
      const how = sendHow(command.how, turn !== null)
      const files = command.draft.attachments
      // As `runner/queue/queue.ts`: the notes go with the draft.
      const notes = command.draft.notes
      const extra = {
        draftId: command.draft.id,
        command: command.id,
        ...(files === undefined ? {} : { attachments: files }),
        ...(notes === undefined ? {} : { notes }),
      }
      if (turn === null) {
        // The message starts a new process, which takes each option that
        // waited for it, as `begin` on the runner.
        if ((thread.gaps.pending?.length ?? 0) > 0) {
          // The runner leaves an empty list out of the summary.
          const { pending: _, ...gaps } = thread.gaps
          thread.gaps = gaps
          store.setGaps(thread.id, {})
        }
        return accepted(
          command,
          startTurn(store, thread, command.draft.text, extra).seq,
        )
      }
      if (how === "interrupt") {
        // "Send now": the stop, the message of the next turn, then the end
        // of the stopped turn (thread screens spec 2.1).
        const end = cancelTurn(store, thread, turn, "send_now")
        const entry = startTurn(store, thread, command.draft.text, extra)
        end()
        return accepted(command, entry.seq)
      }
      if (how === "steer") {
        return accepted(command, steer(store, thread, turn, command.draft).seq)
      }
      store.setState(thread.id, {
        queued: [
          ...thread.state.queued,
          {
            id: crypto.randomUUID(),
            text: command.draft.text,
            draftId: command.draft.id,
            ...(files === undefined ? {} : { attachments: files }),
            ...(notes === undefined ? {} : { notes }),
          },
        ],
      })
      return accepted(command)
    }
    case "turn.cancel": {
      const entry = cancelTurn(store, thread, command.turn, "stop")()
      drain(store, thread)
      return accepted(command, entry.seq)
    }
    case "approval.answer": {
      const entry = store.append(
        thread.id,
        {
          type: "approval.update",
          id: command.approval,
          state: answerDenies(thread, command.approval, command.answer)
            ? "denied"
            : "approved",
          note: command.note ?? null,
          // The option that the owner chose, as the runner keeps it.
          ...(typeof command.answer === "object"
            ? { option: command.answer.option }
            : {}),
        },
        { turn: turn ?? undefined },
      )
      // The build of a plan sets the mode of the thread, as in the host.
      const mode = answerOption(thread, command.approval, command.answer)?.mode
      if (mode !== undefined) {
        store.append(thread.id, { type: "thread.update", permissionMode: mode })
      }
      store.setState(thread.id, {
        state: "running",
        ...(mode === undefined
          ? {}
          : {
              options: thread.state.options.map((o) =>
                o.id === "permissionMode" ? { ...o, value: mode } : o,
              ),
            }),
      })
      return accepted(command, entry.seq)
    }
    case "queue.steer": {
      const queued = thread.state.queued.find((q) => q.id === command.queued)
      if (queued === undefined || turn === null) {
        return refused(
          command,
          REFUSAL.queuedUnknown,
          "The queued message has started a turn, or was removed.",
        )
      }
      store.setState(thread.id, {
        queued: thread.state.queued.filter((q) => q !== queued),
      })
      const draft = { ...queued, id: queued.draftId ?? queued.id }
      return accepted(command, steer(store, thread, turn, draft).seq)
    }
    case "queue.remove": {
      const queued = thread.state.queued
      if (!queued.some((q) => q.id === command.queued)) {
        return refused(
          command,
          REFUSAL.queuedUnknown,
          "The queued message has started a turn, or was removed.",
        )
      }
      store.setState(thread.id, {
        queued: queued.filter((q) => q.id !== command.queued),
      })
      return accepted(command)
    }
    case "thread.update": {
      // The archive rule (issue 05 item 7): the entry changes the summary,
      // and the list path sends the new summary.
      const entry = store.append(thread.id, {
        type: "thread.update",
        ...(command.title === undefined ? {} : { title: command.title }),
        ...(command.archived === undefined
          ? {}
          : { archived: command.archived }),
      })
      return accepted(command, entry.seq)
    }
    // As the runner: the children go with their parent.
    case "thread.settle":
    case "thread.snooze": {
      const at = Date.now()
      for (const row of store.summaries()) {
        const child = row.parent === thread.id && !row.archived
        const one = store.thread(row.id)
        if (one === undefined || (one !== thread && !child)) continue
        const inTurn = row.state === "running" || row.state === "waiting"
        const settles = command.type === "thread.settle" && command.settled
        if (one !== thread && settles && inTurn) continue
        const { settled: _was, snooze, returnedAt: _back, ...gaps } = one.gaps
        if (command.type === "thread.snooze") {
          one.gaps =
            command.until === null
              ? { ...one.gaps, returnedAt: at, snooze: undefined }
              : { ...gaps, snooze: { until: command.until, at } }
        } else {
          one.gaps = command.settled
            ? { ...gaps, settled: { at, seq: row.newsSeq ?? row.seq } }
            : { ...gaps, returnedAt: at, snooze }
        }
        store.setGaps(row.id, {})
      }
      return accepted(command)
    }
    case "option.set": {
      // As in the host, a listed choice or a custom model name.
      // The entry writes the change, and the
      // `session` frame carries the new value.
      const option = thread.state.options.find((o) => o.id === command.option)
      const known =
        option !== undefined &&
        ((command.option === "model" && command.value.trim() !== "") ||
          option.choices.some((choice) => choice.value === command.value))
      if (!known) {
        return refused(
          command,
          "option_unknown",
          "The thread has no such option or value.",
        )
      }
      const options = thread.state.options.map((o) =>
        o.id === command.option ? { ...o, value: command.value } : o,
      )
      const model = options.find((o) => o.id === "model")?.value
      const effort = effortOption(
        fakeModels.find((m) => m.value === model),
        options.find((o) => o.id === "effort")?.value,
      )
      const entry = store.append(thread.id, {
        type: "thread.update",
        [command.option]: command.value,
        ...(command.option === "model" && effort?.value
          ? { effort: effort.value }
          : {}),
      })
      store.setState(thread.id, {
        options: [
          ...options.filter((o) => o.id !== "effort"),
          ...(effort ? [effort] : []),
        ],
      })
      return accepted(command, entry.seq)
    }
    case "question.answer": {
      const entry = answerQuestion(store, thread, command, () =>
        drain(store, thread),
      )
      return accepted(command, entry.seq)
    }
    case "thread.create":
    case "thread.branch":
      // As `runner/thread/host.ts`: a create to a thread that exists.
      return refused(
        command,
        "thread_exists",
        "The runner holds this thread already.",
      )
    case "pr.ready":
    case "pr.merge":
    case "pr.fix": {
      const pulls = thread.gaps.pullRequests ?? []
      store.setGaps(thread.id, {
        pullRequests: pulls.map((pr) => {
          if (
            pr.repository !== command.repository ||
            pr.number !== command.number
          )
            return pr
          if (command.type === "pr.ready") return { ...pr, draft: false }
          if (command.type === "pr.fix") {
            return {
              ...pr,
              autoFix: command.on,
              tries: command.on && !pr.autoFix ? 0 : pr.tries,
              triesLimit: command.on ? 3 : null,
            }
          }
          if (command.when === "now") return { ...pr, state: "merged" as const }
          return {
            ...pr,
            mergeWhenGreen: command.when === "green",
            mergeWhenGreenBy: "runner" as const,
          }
        }),
      })
      return accepted(command)
    }
    // A stop ends the task and writes a stop entry with no turn, as the
    // runner does (runner/thread/host.ts). A stop of an unknown task has no
    // effect.
    // The agent takes the stop a moment later, so the row shows its
    // pending state; a stop that is out takes no second one.
    case "task.stop": {
      const task = (thread.gaps.tasks ?? []).find(
        (one) => one.id === command.task,
      )
      const key = `${thread.id} ${command.task}`
      const stops = taskStops.get(store) ?? new Set<string>()
      taskStops.set(store, stops)
      if (task === undefined || stops.has(key)) return accepted(command)
      stops.add(key)
      setTimeout(() => {
        stops.delete(key)
        // The thread went in the meantime: nothing is left to stop.
        if (store.thread(thread.id) !== thread) return
        // The runner leaves the list out when no task lives.
        const { tasks: listed = [], ...gaps } = thread.gaps
        const left = listed.filter((one) => one.id !== task.id)
        thread.gaps = left.length === 0 ? gaps : { ...gaps, tasks: left }
        store.setGaps(thread.id, {})
        store.append(thread.id, {
          type: "task.stopped",
          task: task.id,
          description: task.description,
          ...(task.kind === "shell"
            ? { command: task.description, output: null }
            : {}),
          durationMs: Date.now() - task.startedAt,
        })
      }, TASK_STOP_MS)
      return accepted(command)
    }
    // One entry with no turn, as the runner writes it.
    case "reminder.post": {
      const entry = store.append(thread.id, {
        type: "reminder",
        text: command.text,
        dueAt: command.dueAt,
        automation: command.automation.id,
        name: command.automation.name,
      })
      return accepted(command, entry.seq)
    }
    case "git.draft":
    case "git.commit":
    case "git.push":
    case "pr.create":
      return ownerGit(store, thread, command, { accepted, refused })
    case "turn.retry":
    case "thread.delete":
      return notYet(command)
  }
}

/**
 * `thread.create` of a new thread (thread screens issue 06), as
 * `runner/thread/host.ts` takes it: the `thread.start` of the command, then
 * the first message as a `message.send` with the id of the create, which
 * starts the first turn.
 */
function create(
  store: FakeStore,
  command: Extract<Command, { type: "thread.create" }>,
): { thread: FakeThread; receipt: Receipt } {
  // With no mode, the thread takes the default mode of the provider, as the
  // runner does (protocol spec 5.20).
  const permissionMode = command.permissionMode ?? CLAUDE_PROVIDER.defaultMode
  const thread = store.create(
    command.thread,
    runnerState("idle", { ...command, permissionMode }),
  )
  store.append(thread.id, {
    type: "thread.start",
    runner: command.runner,
    place: command.place,
    provider: command.provider,
    model: command.model,
    ...(command.effort ? { effort: command.effort } : {}),
    permissionMode,
  })
  const entry = startTurn(store, thread, command.message.text, {
    draftId: command.message.id,
    command: command.id,
    ...(command.message.attachments === undefined
      ? {}
      : { attachments: command.message.attachments }),
  })
  return { thread, receipt: accepted(command, entry.seq) }
}

/** Whether a turn ends in a part of the log. */
const ends = (turn: string | undefined, list: readonly Entry[]) =>
  list.some((e) => e.turn === turn && e.event.type === "result")

/** How long the fake agent takes to copy its session, as Codex does. */
const FORK_MS = 900

/**
 * `thread.branch`, as `runner/thread/branch.ts` takes it: a new thread with
 * the entries before the message, and the end of a turn that ended after it.
 * The first thread does not change.
 */
async function branch(
  store: FakeStore,
  command: Extract<Command, { type: "thread.branch" }>,
): Promise<Receipt> {
  const from = store.thread(command.source)
  if (from === undefined) {
    return refused(command, THREAD_UNKNOWN, "This runner holds no such thread.")
  }
  const entries = [...from.entries]
  const at = entries.findIndex(({ seq }) => seq === command.entry)
  const message = entries[at]
  if (
    message?.event.type !== "user.message" ||
    message.event.branchable !== true
  ) {
    return refused(
      command,
      REFUSAL.branchUnavailable,
      "No thread can branch from this message.",
    )
  }
  const before = entries.slice(1, at)
  const open = new Set(
    before.flatMap(({ turn }) =>
      turn === undefined || ends(turn, before) ? [] : [turn],
    ),
  )
  const after = entries.slice(at + 1)
  if ([...open].some((turn) => !ends(turn, after))) {
    return refused(
      command,
      REFUSAL.turnRunning,
      "The turn before this message has not ended yet. Branch when it ends.",
    )
  }
  const { turn } = message
  if (!entries.some((e) => e.turn === turn && e.event.type === "run.start")) {
    return refused(
      command,
      REFUSAL.branchUnavailable,
      "The agent did not take this message, so no thread can branch from it.",
    )
  }
  const late = after.filter(({ turn }) => turn !== undefined && open.has(turn))
  const copy = [...before, ...late]
  await new Promise((done) => setTimeout(done, FORK_MS))
  // The same command came again while the agent copied.
  const kept = store.thread(command.thread)?.kept.get(command.id)
  if (kept !== undefined) return kept.receipt
  const summary = store.summaries().find(({ id }) => id === command.source)
  if (summary === undefined) {
    return refused(
      command,
      REFUSAL.branchUnavailable,
      "The thread was deleted meanwhile.",
    )
  }
  const { model, permissionMode } = settingsOf(from)
  const made = store.create(
    command.thread,
    runnerState("idle", { model, permissionMode }),
  )
  store.append(made.id, {
    ...entries[0]?.event,
    type: "thread.start",
    title: branchTitle(summary.title ?? ""),
    model,
    permissionMode,
    parent: undefined,
    branchOf: {
      thread: command.source,
      entry: command.entry,
      copied: copy.length + 1,
    },
  })
  for (const { event, turn, at: then } of copy) {
    store.append(made.id, event, {
      ...(turn === undefined ? {} : { turn }),
      at: then,
    })
  }
  store.setGaps(made.id, { seenSeq: made.entries.length })
  const receipt = accepted(command, made.entries.length)
  made.kept.set(command.id, { command, receipt })
  return receipt
}

function branchTitle(title: string): string {
  return title.endsWith(" (branch)") ? title : `${title} (branch)`
}

function settingsOf({ state }: FakeThread) {
  const of = (id: string) =>
    state.options.find((option) => option.id === id)?.value ?? ""
  return { model: of("model"), permissionMode: of("permissionMode") }
}

/**
 * A command, as `runner/server/server.ts` and `runner/core/core.ts` take it:
 * the body checks first, then a refused `thread_unknown` receipt for a
 * thread that the source does not hold. A `thread.create` to a new id
 * creates the thread.
 */
async function commands(
  request: Request,
  id: string,
  store: FakeStore,
  thread: FakeThread | undefined,
): Promise<Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return problem(400, "body_invalid", "The body is not JSON.")
  }
  const head =
    typeof body === "object" && body !== null && "thread" in body
      ? body.thread
      : undefined
  if (head !== id) {
    return problem(
      400,
      "thread_mismatch",
      "The thread of the body is not the thread of the path.",
    )
  }
  const unknown = refuseUnknownCommand(body)
  if (unknown !== null) return Response.json(receiptSchema.parse(unknown))
  const parsed = commandSchema.safeParse(body)
  if (!parsed.success) {
    return problem(
      400,
      "command_invalid",
      commandErrorMessage(body, parsed.error),
    )
  }
  const command = parsed.data
  // As `refuseLargeMessage` of `runner/core/core.ts` (protocol issue 08): a
  // message over the entry limit is refused, and the log gets no entry.
  const draft =
    command.type === "thread.create"
      ? command.message
      : command.type === "message.send"
        ? command.draft
        : null
  if (draft !== null && !messageFits(draft)) {
    return Response.json(
      refused(
        command,
        REFUSAL.messageTooLarge,
        `The message is over the size limit of an entry, ${ENTRY_MAX_BYTES / 1024} KiB. Send the text as a file.`,
      ),
    )
  }
  if (thread === undefined) {
    if (command.type === "thread.branch") {
      return Response.json(await branch(store, command))
    }
    if (command.type !== "thread.create") {
      return Response.json(
        refused(command, THREAD_UNKNOWN, "This runner holds no such thread."),
      )
    }
    // As `runner/thread/host.ts`: no thread in a folder with no mark.
    const untrusted = untrustedCreate(store, command)
    if (untrusted !== null) return Response.json(untrusted)
    // As `runner/thread/host.ts`: no thread while a git shell setting of
    // the repository waits for the owner's yes.
    const unapproved = unapprovedCreate(store, command)
    if (unapproved !== null) return Response.json(unapproved)
    const made = create(store, command)
    made.thread.kept.set(command.id, { command, receipt: made.receipt })
    return Response.json(made.receipt)
  }
  const receipt = run(store, thread, command)
  if (!thread.kept.has(command.id))
    thread.kept.set(command.id, { command, receipt })
  return Response.json(receipt)
}

export const threadModule: FakeModule = {
  name: "thread",
  handle(request, url, store) {
    const match = THREAD_PATH.exec(url.pathname)
    if (match === null) return null
    let id: string
    try {
      id = decodeURIComponent(match[1] ?? "")
    } catch {
      return problem(404, "path_unknown", "No such path.")
    }
    const thread = store.thread(id)
    if (match[2] === "events" && request.method === "GET") {
      if (thread === undefined) {
        return problem(
          404,
          "thread_unknown",
          "This runner holds no such thread.",
        )
      }
      return events(request, url, store, thread)
    }
    if (match[2] === "commands" && request.method === "POST") {
      return commands(request, id, store, thread)
    }
    if (match[2] === "history" && request.method === "GET") {
      return history(url, thread)
    }
    return null
  },
}
