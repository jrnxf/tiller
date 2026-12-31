// The part of the runner core that child threads need beyond the tools
// (tools for threads spec, section 5.6): the notice to a parent when a child
// ends a turn, the notices that a crash lost (build plan, gap 15), the cancel
// of the children of a deleted parent, the waits that cover a child, and the
// count of agent messages in a row (gap 16).
//
// A notice is a `message.send` with `how: auto` and `from`, so it reads as a
// notice row, never as the owner's words. Its command id comes from its cause
// (`notice:<child>:<turn>`), so a second send gets the first receipt (rule 8).

import {
  causeOf,
  childNoticeText,
  silentTurns,
} from "@jrnxf/tiller/chat/protocol"

import { causeId } from "../tools/ids"
import { NOTICE_ANSWER_CHARS, oneLine } from "../tools/limits"
import { turnAnswer } from "../tools/read"
import { waitGave } from "../tools/wait-result"

import type {
  Command,
  Entry,
  Receipt,
  ResultEvent,
  RunCancelEvent,
  RunStartEvent,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

export type ChildDeps = {
  threads(): ThreadSummary[]
  log(thread: string): Entry[] | null
  /** In process: the only path that may carry `from`. */
  command(command: Command): Promise<Receipt>
  /** True when the thread kept a receipt of the command. */
  hasReceipt(thread: string, command: string): boolean
  /** A queued message of the thread starts a turn later (ThreadHost). */
  startsLater(thread: string): boolean
  /** A log line of the runner. It never holds text of a thread. */
  note?: (line: string) => void
}

/**
 * How a wait ended: its result gave the state of each thread it covered,
 * or the agent got no result (the calling turn ended).
 */
export type WaitOutcome = "given" | "lost"

export type Children = {
  /**
   * A `thread.wait` of `parent` covers these threads until the call that
   * this gives back: a child that ends a turn then sends no notice. When the
   * wait ends as `lost`, each covered child that ended a turn during the
   * wait sends its notice then.
   */
  cover(
    parent: string,
    threads: readonly string[],
  ): (outcome: WaitOutcome) => void
  /**
   * The agent messages in a row that led to this turn: 0 for a turn that a
   * message of the owner (or a resume) started.
   */
  chain(thread: string, turn: string): number
  /** The command `command` is an agent message at this place of a chain. */
  chained(command: string, chain: number): void
  /** Counts one `thread.send` of the turn, and gives the count. */
  sent(turn: string): number
  /** A turn of a thread ended with its result. */
  turnEnded(thread: string, turn: string, result: ResultEvent): void
  /** The state of a thread changed, so a "Send now" can start no turn now. */
  changed(thread: string): void
  /** The owner deleted a thread: the turn of each child that runs stops. */
  deleted(parent: string): void
  /**
   * Sends each notice that a crash lost: the last child turn that ended, or
   * that a stop cut, before this start of the runner, with no receipt of its notice in the
   * parent, and no stored result of a wait of the parent that gave its end.
   * `startSeqs` holds the last seq of each log at the start, so the log
   * order, not the clock, says which turn ended before it. A stored wait
   * matches by the turn it gave (`waitGave`). Only a wait with no `turn` key,
   * from an older runner, falls back to the time.
   */
  recover(startSeqs: ReadonlyMap<string, number>): Promise<void>
}

/** The end of a turn of a child, with its place in a chain. */
type End = {
  turn: string
  result: Pick<ResultEvent, "status" | "subtype" | "failedFirst">
  place: number
}

/** The text of a notice. The title and the answer are text of an agent. */
function noticeText(
  title: string | undefined,
  result: Pick<ResultEvent, "status" | "subtype">,
  answer: string | null,
  stopped: boolean,
): string {
  const body =
    answer === null || answer.trim() === ""
      ? "(no answer)"
      : answer.length > NOTICE_ANSWER_CHARS
        ? `${answer.slice(0, NOTICE_ANSWER_CHARS)}… (cut)`
        : answer
  return childNoticeText(
    oneLine(title ?? "") || "Untitled",
    result,
    body,
    stopped,
  )
}

/** The command of the `user.message` that started a turn, or null. */
function startOf(log: readonly Entry[], turn: string): string | null {
  for (const entry of log) {
    if (entry.turn !== turn || entry.event.type !== "user.message") continue
    const command = (entry.event as { command?: unknown }).command
    return typeof command === "string" ? command : null
  }
  return null
}

export function makeChildren(deps: ChildDeps): Children {
  const note = deps.note ?? ((line: string) => console.log(line))
  /**
   * The waits that run, with the child turns that ended while each one
   * covered them.
   */
  const covers = new Set<{
    parent: string
    threads: ReadonlySet<string>
    ended: Map<string, End>
  }>()
  /**
   * The turns that "Send now" cut, by child, while the message of it waits
   * for its own turn. When it can start none, the parent hears of the cut.
   */
  const cuts = new Map<string, End>()
  /** The place in a chain of each agent message, by its command id. */
  const chains = new Map<string, number>()
  /** The `thread.send` calls of each turn that runs. */
  const sends = new Map<string, number>()

  function coversOf(parent: string, child: string) {
    return [...covers].filter(
      (one) => one.parent === parent && one.threads.has(child),
    )
  }

  function chain(thread: string, turn: string): number {
    const command = startOf(deps.log(thread) ?? [], turn)
    return command === null ? 0 : (chains.get(command) ?? 0)
  }

  /** The cancel of a turn that ended with it. */
  function cancelOf(log: readonly Entry[], { turn, result }: End) {
    return result.status === "success"
      ? undefined
      : log.findLast(
          (one) => one.turn === turn && one.event.type === "run.cancel",
        )
  }

  /**
   * "Send now" cut the turn, and its message has a turn or gets one later.
   * The end of that turn sends the notice.
   */
  function goesOn(thread: string, end: End, log: readonly Entry[]): boolean {
    cuts.delete(thread)
    const cancel = cancelOf(log, end)
    if (
      cancel === undefined ||
      causeOf(cancel.event as RunCancelEvent) !== "send_now"
    ) {
      return false
    }
    const next = log.some(
      ({ seq, turn, event }) =>
        seq > cancel.seq &&
        turn !== end.turn &&
        (event.type === "user.message" ||
          // The turn of a card of a sub-agent is not the turn of the message.
          (event.type === "run.start" &&
            (event as RunStartEvent).origin !== "approval")),
    )
    if (next) return true
    if (!deps.startsLater(thread)) return false
    cuts.set(thread, end)
    return true
  }

  /**
   * Tells the parent of an end: a wait that covers the child, or a notice.
   * The caller reads the log once: a read of a long log costs far more than
   * a walk over it.
   */
  function tell(
    thread: string,
    end: End,
    log: readonly Entry[],
    wasCut = false,
  ) {
    const summaries = deps.threads()
    const child = summaries.find((one) => one.id === thread)
    const parent = child?.parent
    if (child === undefined || parent === undefined) return
    if (!summaries.some((one) => one.id === parent)) return
    // The turn opened only for the card of a sub-agent, which still works.
    // Its own entries alone say so.
    const own = log.filter((one) => one.turn === end.turn)
    if (silentTurns(own).has(end.turn)) return
    if (goesOn(thread, end, log)) return
    const waits = coversOf(parent, thread)
    for (const wait of waits) wait.ended.set(thread, end)
    if (waits.length === 0) void send(child, parent, end, log, wasCut)
  }

  /** `wasCut`: a stop ended the turn. A delete takes the log that says it. */
  function send(
    child: ThreadSummary,
    parent: string,
    end: End,
    log: readonly Entry[],
    wasCut = false,
  ) {
    const { turn, result, place } = end
    const id = causeId(`notice:${child.id}:${turn}`)
    // The result of a stopped turn is an error, and the child did not fail.
    // One that failed before the stop did fail.
    const stopped =
      wasCut ||
      (result.failedFirst !== true && cancelOf(log, end) !== undefined)
    const answer = turnAnswer(log, turn)
    chains.set(id, place + 1)
    const command: Command = {
      id,
      thread: parent,
      type: "message.send",
      draft: {
        id,
        text: noticeText(child.title, result, answer, stopped),
      },
      how: "auto",
      // A notice comes from no tool call of the child.
      from: { kind: "thread", thread: child.id, toolUseId: "" },
    }
    return deps.command(command).then(
      (receipt) => {
        if (receipt.state === "refused") {
          // No turn starts from a refused notice, so no chain goes on.
          chains.delete(id)
          note(
            `The notice of the child thread ${child.id} was refused: ${receipt.reason.code}.`,
          )
        }
      },
      (error: unknown) => {
        note(
          `The notice of the child thread ${child.id} failed: ${error instanceof Error ? error.name : "error"}.`,
        )
      },
    )
  }

  return {
    cover(parent, threads) {
      const own = { parent, threads: new Set(threads), ended: new Map() }
      covers.add(own)
      return (outcome) => {
        if (!covers.delete(own) || outcome === "given") return
        for (const [thread, end] of own.ended) {
          // Another wait still covers the child, and it keeps the end too.
          if (coversOf(parent, thread).length > 0) continue
          const child = deps.threads().find((one) => one.id === thread)
          if (child === undefined || child.parent !== parent) continue
          void send(child, parent, end, deps.log(thread) ?? [])
        }
      }
    },
    chain,
    chained(command, place) {
      chains.set(command, place)
    },
    sent(turn) {
      const count = (sends.get(turn) ?? 0) + 1
      sends.set(turn, count)
      return count
    },
    turnEnded(thread, turn, result) {
      sends.delete(turn)
      const log = deps.log(thread) ?? []
      const started = startOf(log, turn)
      const place = started === null ? 0 : (chains.get(started) ?? 0)
      if (started !== null) chains.delete(started)
      tell(thread, { turn, result, place }, log)
    },
    changed(thread) {
      const end = cuts.get(thread)
      if (end === undefined || deps.startsLater(thread)) return
      // A message that started, or that the trust check refused, has a turn
      // in the log, and the end of that turn sends the notice.
      tell(thread, end, deps.log(thread) ?? [], true)
    },
    deleted(parent) {
      for (const child of deps.threads()) {
        if (child.parent !== parent || child.turn === undefined) continue
        const turn = child.turn
        void deps
          .command({
            id: causeId(`cancel:${parent}:${child.id}:${turn}`),
            thread: child.id,
            type: "turn.cancel",
            turn,
          })
          .catch(() => {
            note(`The cancel of the child thread ${child.id} failed.`)
          })
      }
    },
    async recover(startSeqs) {
      const summaries = deps.threads()
      const known = new Set(summaries.map((one) => one.id))
      const lost: Promise<void>[] = []
      for (const child of summaries) {
        const parent = child.parent
        if (parent === undefined || !known.has(parent)) continue
        // Only the last turn before this start: a crash loses at most the
        // notice of the turn that ended last.
        const before = startSeqs.get(child.id) ?? 0
        // A crash can come between a cancel and its result. The start then
        // wrote the result, and that turn ended before it all the same.
        const cancelled = new Set<string | undefined>()
        let last: Entry | undefined
        const log = deps.log(child.id) ?? []
        const silent = silentTurns(log)
        for (const entry of log) {
          if (entry.turn !== undefined && silent.has(entry.turn)) continue
          const early = entry.seq <= before
          const { type } = entry.event
          if (type === "run.cancel" && early) cancelled.add(entry.turn)
          if (type === "result" && (early || cancelled.has(entry.turn))) {
            last = entry
          }
        }
        const turn = last?.turn
        if (last === undefined || turn === undefined) continue
        if (deps.hasReceipt(parent, causeId(`notice:${child.id}:${turn}`))) {
          continue
        }
        if (waitGave(deps.log(parent) ?? [], child.id, { turn, at: last.at })) {
          continue
        }
        const end = { turn, result: last.event as ResultEvent, place: 0 }
        if (goesOn(child.id, end, log)) continue
        lost.push(send(child, parent, end, log))
      }
      await Promise.all(lost)
    },
  }
}
