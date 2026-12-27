// The push of runner threads (hub copy spec 5.11, issue 12). The hub copies
// the threads of each Mac, and this file tells the phone when one of them
// needs the owner, while the Mac app is shut or the Mac is away.
//
// After each write of the copy, the bus names the thread. One check of a
// thread runs at a time: it reads the copy, runs the rule, claims the fact in
// Postgres (insert on conflict do nothing), and sends. A batch that comes
// again, a second check or a restart of the hub finds the claim and sends
// nothing. The line never waits for a check or a send.
//
// A thread that an app streams on the hub gets no push: the owner is looking
// at it (decision 6.2 item 7). The check still claims the fact first, so the
// push does not go later, when the stream closes.
//
// The push of host runs stays in notifier.ts.

import {
  type Entry,
  replayQuestions,
  type ResultEvent,
  type ThreadSummary,
  turnFailed,
} from "@jrnxf/tiller/chat/protocol"

import { readCopyRow, readPushEntries, readStopSeq } from "../db/copy-reads"
import { claimThreadPush, pruneThreadPushClaims } from "../db/push"
import { threadUrl } from "./urls"

import type { Db } from "../db/pool"
import type { LineServer } from "../hub/line"
import type { NotificationChannel } from "./channel"

/** The age past which a fact sends no push: the TTL of a Web Push (web-push.ts). */
export const PUSH_MAX_AGE_MS = 24 * 60 * 60 * 1000

/** How long a claim stays. Twice the TTL: an older claim guards nothing. */
export const CLAIM_KEEP_MS = 2 * PUSH_MAX_AGE_MS

// How often the claims past `CLAIM_KEEP_MS` go.
const PRUNE_EVERY_MS = 60 * 60 * 1000

// How long a stop waits for the checks that run.
const STOP_WAIT_MS = 1_000

/** The texts of a push (spec 5.11). The payload is a contract. */
export const PUSH_TEXT = {
  approval: "Wants approval",
  question: "Asks a question",
  failed: "Failed",
  done: "Done",
  refused: "The Mac refused your message",
} as const

// The shape of a tool name that may show on the lock screen: Bash, pr.open,
// mcp__pr__merge. An ACP runner can name a tool by its title, as in
// "curl -H 'Authorization: Bearer ...'", and older runners stay out there.
const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,64}$/

/**
 * The line under the title of an approval: the tool name only, or a fixed
 * text when the name has another shape.
 */
export function approvalText(toolName: unknown): string {
  return typeof toolName === "string" && TOOL_NAME.test(toolName)
    ? `Wants to ${toolName}`
    : PUSH_TEXT.approval
}

/** One push of a runner thread, with the key of its fact. */
export type ThreadPush = { key: string; title: string; body: string }

/** What the rule reads of one copy. */
export type ThreadPushInput = {
  summary: ThreadSummary
  /** The log id of the copy. A new log of the thread gets new keys. */
  logId: string
  /** The `seq` of the last entry that the copy holds. */
  seq: number
  /**
   * The `seq` of the newest entry that is not a `thread.update` or a
   * `reminder`: the key of a host stop. A rename, a model change or a
   * reminder after a stop is no new fact.
   */
  stopSeq: number
  /** The newest card and result entries, in the order of the log. */
  entries: readonly Entry[]
  /** The clock of the hub, in ms. */
  now: number
  /**
   * The "Push when a thread ends" switch. No stored switch exists yet, so
   * the hub passes false: that switch is its own issue.
   */
  threadEnd: boolean
}

/** The title of a push: the title of the thread, or "New thread". */
export function pushTitle(summary: Pick<ThreadSummary, "title">): string {
  const title = summary.title?.trim() ?? ""
  return title === "" ? "New thread" : title
}

type OpenCard =
  | { kind: "approval"; entry: Entry; toolName: unknown }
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
    const event = entry.event as {
      type: string
      id?: unknown
      toolName?: unknown
    }
    if (typeof event.id !== "string") continue
    if (event.type === "approval") {
      open.delete(event.id)
      open.set(event.id, { kind: "approval", entry, toolName: event.toolName })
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
 * The push that a copy asks for now, or null. The same copy gives the same
 * key, so the claim sends each fact once.
 */
export function threadPushOf(input: ThreadPushInput): ThreadPush | null {
  const { summary, entries, now } = input
  // The copy is behind the summary: the entries that made it are not here.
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
    return card.kind === "approval"
      ? push(card.entry, approvalText(card.toolName))
      : push(card.entry, PUSH_TEXT.question)
  }
  if (result === undefined) return null
  if (
    input.threadEnd &&
    card === null &&
    summary.state === "idle" &&
    summary.turn === undefined &&
    // A run of an automation with nothing to report (automations spec 5.7).
    summary.lastResult?.quiet !== true &&
    (result.event as ResultEvent).status === "success"
  ) {
    return push(result, PUSH_TEXT.done)
  }
  return null
}

export type ThreadPushOptions = {
  db: Db
  line: Pick<LineServer, "bus" | "isWatched" | "mailbox">
  channel: NotificationChannel
  log: (message: string) => void
  /** The clock of the hub, in ms. */
  now?: () => number
}

export type ThreadPushWatch = {
  /** Stops the listeners and the prune, and waits a short time for the checks. */
  stop(): Promise<void>
}

/** Starts the push of runner threads on the writes of the copy. */
export function startThreadPush(options: ThreadPushOptions): ThreadPushWatch {
  const { db, line, channel, log } = options
  const now = options.now ?? Date.now
  // The "Push when a thread ends" switch: off until its issue stores it.
  const threadEnd = false
  // The thread of each check that runs, and whether a write came since.
  const running = new Map<string, { again: boolean }>()
  const checks = new Set<Promise<void>>()
  let stopped = false

  function track(work: Promise<void>): void {
    checks.add(work)
    void work.finally(() => checks.delete(work))
  }

  // Claims the fact, then sends, unless an app streams the thread.
  async function claimAndSend(thread: string, push: ThreadPush) {
    const claimed = await claimThreadPush(db, {
      thread,
      key: push.key,
      at: new Date(now()),
    })
    // A claim taken while the watch stops still sends: no later check will.
    if (!claimed || line.isWatched(thread)) return
    void channel
      .send({ title: push.title, body: push.body, url: threadUrl(thread) })
      .catch((error: unknown) => {
        log(`thread push: a send failed: ${String(error)}`)
      })
  }

  async function check(thread: string): Promise<void> {
    const row = await readCopyRow(db, thread)
    if (row === null || row.copy.goneAt !== null) return
    const summary = row.copy.summary as ThreadSummary
    // Only a thread end can push for a thread that needs nothing: skip the
    // read of the entries on the other writes.
    if (!summary.needsYou && !threadEnd) return
    const push = threadPushOf({
      summary,
      logId: row.copy.logId,
      seq: row.copy.seq,
      stopSeq:
        summary.state === "failed"
          ? ((await readStopSeq(db, thread)) ?? row.copy.seq)
          : row.copy.seq,
      entries: await readPushEntries(db, thread),
      now: now(),
      threadEnd,
    })
    if (push !== null) await claimAndSend(thread, push)
  }

  async function loop(thread: string, state: { again: boolean }) {
    try {
      do {
        state.again = false
        try {
          await check(thread)
        } catch (error) {
          log(`thread push: a check failed: ${String(error)}`)
        }
      } while (state.again && !stopped)
    } finally {
      running.delete(thread)
    }
  }

  const offWrite = line.bus.onWrite((thread) => {
    if (stopped) return
    const state = running.get(thread)
    if (state !== undefined) {
      state.again = true
      return
    }
    const fresh = { again: false }
    running.set(thread, fresh)
    track(loop(thread, fresh))
  })

  const offRefused = line.mailbox.onRefused((thread, command) => {
    if (stopped) return
    track(
      (async () => {
        const row = await readCopyRow(db, thread)
        const summary = row?.copy.summary as ThreadSummary | undefined
        await claimAndSend(thread, {
          key: `command:${command}`,
          title: pushTitle(summary ?? {}),
          body: PUSH_TEXT.refused,
        })
      })().catch((error: unknown) => {
        log(`thread push: a refused push failed: ${String(error)}`)
      }),
    )
  })

  function prune(): void {
    track(
      pruneThreadPushClaims(db, new Date(now() - CLAIM_KEEP_MS)).catch(
        (error: unknown) => {
          log(`thread push: the prune failed: ${String(error)}`)
        },
      ),
    )
  }
  prune()
  const timer = setInterval(prune, PRUNE_EVERY_MS)
  timer.unref()

  return {
    async stop() {
      stopped = true
      offWrite()
      offRefused()
      clearInterval(timer)
      let wait: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.allSettled(checks),
        new Promise<void>((resolve) => {
          wait = setTimeout(resolve, STOP_WAIT_MS)
        }),
      ])
      clearTimeout(wait)
    },
  }
}
