// When a thread needs the owner, and what the push says. The runner sends by
// this one rule. It reads the summary of a thread and its newest cards and
// results, and gives the push with the key of its fact. The sender claims the
// key, so one fact sends once.

import {
  type ApprovalEvent,
  type Entry,
  replayQuestions,
  type ResultEvent,
  type ThreadSummary,
  turnFailed,
} from "@jrnxf/tiller/chat/protocol"

import { approvalText, PUSH_TEXT } from "./push-text"

/** The entry types that the push rule of a thread reads. */
export const PUSH_ENTRY_TYPES = [
  "approval",
  "approval.update",
  "question",
  "question.update",
  "restart.failed",
  "result",
] as const

/** The most entries that the push rule reads of one thread. */
export const PUSH_ENTRY_ROWS = 32

/** The age past which a fact sends no push: the TTL of a Web Push (web-push.ts). */
export const PUSH_MAX_AGE_MS = 24 * 60 * 60 * 1000

/** How long a claim stays. Twice the TTL: an older claim guards nothing. */
export const CLAIM_KEEP_MS = 2 * PUSH_MAX_AGE_MS

/** One push of a runner thread, with the key of its fact. */
export type ThreadPush = {
  key: string
  title: string
  body: string
  /** The sender claims the fact and sends nothing, now or later. */
  silent?: true
  /**
   * The approval that the push is about. The text of it stays out of `body`:
   * only an alert that is encrypted for one phone says more (apple-push.ts).
   */
  approval?: ApprovalEvent
}

/** What the rule reads of one thread. */
export type ThreadPushInput = {
  summary: ThreadSummary
  /** The log id of the thread. A new log of the thread gets new keys. */
  logId: string
  /** The `seq` of the last entry that the sender can read. */
  seq: number
  /**
   * The `seq` of the newest entry that is not a `thread.update` or a
   * `reminder`: the key of a host stop. A rename, a model change or a
   * reminder after a stop is no new fact.
   */
  stopSeq: number
  /** The seen mark: the last `seq` that the owner saw. */
  seenSeq: number
  /** The newest card and result entries, in the order of the log. */
  entries: readonly Entry[]
  /** The clock of the sender, in ms. */
  now: number
  /** When the owner turned on "Push when a thread ends", in ms, or null. */
  threadEndSince: number | null
  /** A child of the thread has a turn. Read only for an end that can push. */
  childRuns: boolean
}

/** The title of a push: the title of the thread, or "New thread". */
export function pushTitle(summary: Pick<ThreadSummary, "title">): string {
  const title = summary.title?.trim() ?? ""
  return title === "" ? "New thread" : title
}

type OpenCard =
  | { kind: "approval"; entry: Entry; approval: ApprovalEvent }
  | { kind: "question"; entry: Entry }

/**
 * The card that waits for the owner, as `openCardOf` of chat/client finds
 * it: an approval with no `approval.update` of its id, or a question with no
 * `question.update`. The last open one wins.
 */
function openCardIn(entries: readonly Entry[]): OpenCard | null {
  const waiting = new Set(
    replayQuestions(entries.map((entry) => entry.event))
      .filter((card) => card.state === "pending")
      .map((card) => card.event.id),
  )
  const open = new Map<string, OpenCard>()
  for (const entry of entries) {
    const event = entry.event as { type: string; id?: unknown }
    if (typeof event.id !== "string") continue
    if (event.type === "approval") {
      open.delete(event.id)
      open.set(event.id, {
        kind: "approval",
        entry,
        approval: entry.event as ApprovalEvent,
      })
    } else if (event.type === "approval.update") {
      open.delete(event.id)
    } else if (
      event.type === "question" &&
      waiting.has(event.id) &&
      !open.has(event.id)
    ) {
      open.set(event.id, { kind: "question", entry })
    }
  }
  let last: OpenCard | null = null
  for (const card of open.values()) last = card
  return last
}

/**
 * Whether the last turn failed, by the rule that sets the state `failed` on
 * the runner (`lastTurnFailed`). The summary facts follow that rule: no
 * `lastResult` while the newest turn has none. A source with no facts
 * leaves it to the status of the last result.
 */
function lastTurnFailedIn(summary: ThreadSummary, result: Entry): boolean {
  const last = summary.lastResult
  if (last === undefined) {
    return (result.event as ResultEvent).status === "error"
  }
  return (
    last !== null &&
    turnFailed({
      status: last.status,
      subtype: last.subtype,
      cancelled: last.cancelled === true,
      denied: summary.lastCardAnswer?.answer === "deny",
      limited: summary.limit !== null && summary.limit !== undefined,
    })
  )
}

/**
 * The end of a thread that can send "Done", by its summary alone, or null.
 * It needs no read, so a thread that works costs no more with the switch on.
 *
 * A child thread reports to its parent, not to the owner, as a subagent of
 * Claude Code has no `Stop` hook.
 */
export function threadEndOf(
  summary: ThreadSummary,
  now: number,
): { at: number } | null {
  const last = summary.lastResult
  return last != null &&
    last.status === "success" &&
    last.cancelled !== true &&
    // A run of an automation with nothing to report (automations spec 5.7).
    last.quiet !== true &&
    now - last.at <= PUSH_MAX_AGE_MS &&
    summary.state === "idle" &&
    summary.turn === undefined &&
    summary.parent === undefined
    ? { at: last.at }
    : null
}

/**
 * Whether an end tells the owner nothing. The sender claims such an end, so it
 * does not go later.
 *
 * The end of a subagent in the background, or of a child thread, starts a
 * turn of its own in this thread, and the end of that turn is the news. The
 * thread is idle with nothing left for a moment before that turn, so the end
 * cannot just wait. The `idle_prompt` of Claude Code has the same rule. A
 * shell in the background counts for nothing: a dev server never ends.
 */
function endsSilently({ summary, childRuns }: ThreadPushInput): boolean {
  return (
    childRuns ||
    // The owner put the thread away.
    summary.archived ||
    summary.tasks?.some((task) => task.kind === "agent") === true
  )
}

/**
 * The push that a thread asks for now, or null. The same thread gives the same
 * key, so the claim sends each fact once.
 */
export function threadPushOf(input: ThreadPushInput): ThreadPush | null {
  const { summary, entries, now } = input
  // The log is behind the summary: the entries that made it are not here.
  if (input.seq !== summary.seq) return null
  const title = pushTitle(summary)
  const push = (entry: Entry, body: string): ThreadPush | null =>
    now - entry.at > PUSH_MAX_AGE_MS
      ? null
      : { key: `entry:${input.logId}:${entry.seq}`, title, body }

  const result = entries.findLast((entry) => entry.event.type === "result")
  const card = openCardIn(entries)
  // A card older than the last result waits no more, even when no update
  // closed it. A card after the last result still pushes.
  const cardWaits =
    card !== null && (result === undefined || card.entry.seq > result.seq)
  if (summary.needsYou && summary.state === "failed" && !cardWaits) {
    if (result !== undefined && lastTurnFailedIn(summary, result)) {
      return push(result, PUSH_TEXT.failed)
    }
    // A provider that is gone is a fact of the Mac, not of a turn: a runner
    // start marks each recent thread failed at once. The lists show the
    // failed state, and the phone gets no push (spec 5.11).
    if (summary.reason !== undefined) return null
    // A host stop pushes only for a thread with an entry in the last 24h:
    // a runner start marks each thread failed when its restart check fails.
    // Its age is from the time that the state took its name, when the
    // source sends that time.
    const { stateSince, lastAt } = summary
    const old =
      lastAt === null ||
      now - lastAt > PUSH_MAX_AGE_MS ||
      (stateSince !== undefined && now - stateSince > PUSH_MAX_AGE_MS)
    // A failed restart check writes one `restart.failed` entry. When it is
    // the newest entry that is not a `thread.update`, the entry is the fact.
    // The age rule of a stop above holds for it too.
    const stop = entries.findLast((entry) => entry.seq === input.stopSeq)
    if (stop?.event.type === "restart.failed") {
      return old ? null : push(stop, PUSH_TEXT.failed)
    }
    // Any other host stop writes no entry, or its write failed.
    // The fact is the failed state after the newest entry that is not a
    // `thread.update`: a rename or a model change on a stopped host writes
    // one, and is no new fact. The key holds the state time too, so a new
    // stop after only a `thread.update` is a new fact.
    return old
      ? null
      : {
          key: `stop:${input.logId}:${input.stopSeq}${stateSince === undefined ? "" : `:${stateSince}`}`,
          title,
          body: PUSH_TEXT.failed,
        }
  }
  if (summary.needsYou && card !== null) {
    // The tool name only: an argument of the tool can hold a secret, and a
    // push shows on the lock screen.
    if (card.kind === "question") return push(card.entry, PUSH_TEXT.question)
    const { approval } = card
    const asks = push(card.entry, approvalText(approval.toolName))
    return asks && { ...asks, approval }
  }
  const end = threadEndOf(summary, now)
  if (
    end === null ||
    input.threadEndSince === null ||
    end.at < input.threadEndSince ||
    result?.at !== end.at ||
    cardWaits ||
    // The owner saw the end, as when a Mac that was away connects again. The
    // mark never goes down, so no claim is needed.
    input.seenSeq >= result.seq
  ) {
    return null
  }
  const done = push(result, PUSH_TEXT.done)
  return done !== null && endsSilently(input) ? { ...done, silent: true } : done
}
