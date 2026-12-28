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

import { PUSH_TEXT } from "../../shared/notify/push-text"
import {
  CLAIM_KEEP_MS,
  PUSH_MAX_AGE_MS,
  pushTitle,
  threadEndOf,
  type ThreadPush,
  threadPushOf,
} from "../../shared/notify/thread-push"
import {
  hasLiveChild,
  readCopyRow,
  readPushEntries,
  readStopSeq,
} from "../db/copy-reads"
import {
  claimThreadPush,
  pruneThreadPushClaims,
  readThreadEndSince,
} from "../db/push"
import { threadUrl } from "./urls"

import type { ThreadSummary } from "@jrnxf/tiller/chat/protocol"

import type { Db } from "../db/pool"
import type { LineServer } from "../hub/line"
import type { NotificationChannel } from "./channel"

// How often the claims past `CLAIM_KEEP_MS` go.
const PRUNE_EVERY_MS = 60 * 60 * 1000

// How long a stop waits for the checks that run.
const STOP_WAIT_MS = 1_000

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
  // The thread of each check that runs, and whether a write came since.
  const running = new Map<string, { again: boolean }>()
  const checks = new Set<Promise<void>>()
  // The last end of each thread that the hub claimed, with its time. The
  // writes after an end (a seen mark, a rename) then read nothing more.
  const claimedEnds = new Map<string, { logId: string; at: number }>()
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
    if (!claimed || push.silent === true || line.isWatched(thread)) return
    void channel
      .send({ title: push.title, body: push.body, url: threadUrl(thread) })
      .catch((error: unknown) => {
        log(`thread push: a send failed: ${String(error)}`)
      })
  }

  // The time of the switch for a thread that just ended, or null when its
  // end sends no push. The switch is read at each end, so a change applies
  // at once.
  async function readSince(
    summary: ThreadSummary,
    logId: string,
  ): Promise<number | null> {
    const end = threadEndOf(summary, now())
    if (end === null) return null
    const claimed = claimedEnds.get(summary.id)
    if (claimed?.logId === logId && claimed.at === end.at) return null
    const since = (await readThreadEndSince(db))?.getTime() ?? null
    return since === null || end.at < since ? null : since
  }

  async function check(thread: string): Promise<void> {
    const row = await readCopyRow(db, thread)
    if (row === null || row.copy.goneAt !== null) return
    const summary = row.copy.summary as ThreadSummary
    // The entries of the summary are not here yet: their write comes next.
    if (row.copy.seq !== summary.seq) return
    const { logId } = row.copy
    const threadEndSince = await readSince(summary, logId)
    // Only a thread end can push for a thread that needs nothing: skip the
    // read of the entries on the other writes.
    if (!summary.needsYou && threadEndSince === null) return
    const push = threadPushOf({
      summary,
      logId,
      seq: row.copy.seq,
      stopSeq:
        summary.state === "failed"
          ? ((await readStopSeq(db, thread)) ?? row.copy.seq)
          : row.copy.seq,
      entries: await readPushEntries(db, thread),
      seenSeq: Math.max(summary.seenSeq ?? 0, row.seen ?? 0),
      now: now(),
      threadEndSince,
      childRuns:
        threadEndSince !== null &&
        (await hasLiveChild(db, summary.runner, thread)),
    })
    if (push === null) return
    await claimAndSend(thread, push)
    if (push.body === PUSH_TEXT.done && summary.lastResult != null) {
      claimedEnds.set(thread, { logId, at: summary.lastResult.at })
    }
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
    for (const [thread, { at }] of claimedEnds) {
      if (now() - at > PUSH_MAX_AGE_MS) claimedEnds.delete(thread)
    }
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
