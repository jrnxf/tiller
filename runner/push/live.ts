import {
  phoneCountsOf,
  type PhoneCounts,
} from "@jrnxf/tiller/chat/client/threads/phone-counts"
// The Live Activity of the phones (phone app spec 5.6): the counts of Home on
// the Lock Screen. This file starts it when a thread works, updates it when a
// count changes, and ends it when nothing works and nothing needs the owner for
// some minutes. In that time the phone shows that both counts are 0. An early
// end would make each next turn a new start, and Apple limits the starts.
//
// One check compares what each phone has with what is true now, and sends the
// difference. So a push that failed, a restart of the runner and a token that
// came late need no path of their own.
//
// Apple gives the app a budget of pushes with priority 10, and none for
// priority 5. So only a start, an end and a thread that begins to need the
// owner go out with 10.
//
// The phone can hold an activity that the runner does not know, as when an end
// did not arrive. The state of `/v1/push` names the one that is open, and the
// app ends each other one.
import { randomUUID } from "node:crypto"

import {
  LIVE_TOPIC_SUFFIX,
  type AppleOutcome,
} from "../../shared/notify/apple-request"
import {
  buildLivePayload,
  LIVE_STALE_MS,
  liveStateOf,
} from "../../shared/notify/live-push"

import type { LiveStart, PushState } from "@jrnxf/tiller/chat/protocol"

import type { Runner } from "../core/core"
import type { LiveRow } from "../store/live"
import type { AppleSender } from "./apple"

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** Apple ends an activity after this time. */
const APPLE_LIFE_MS = 8 * HOUR

/**
 * The runner ends it before that, and starts a new one if a thread works. An
 * end of Apple would leave the old one on the Lock Screen for 4h more.
 */
const LIFE_MS = APPLE_LIFE_MS - 10 * MINUTE

/**
 * How long Apple keeps a push for a phone that it cannot reach. Old counts are
 * no news. A start is: the runner sends no second one, so the phone would show
 * nothing for the rest of the work. An end is, for as long as iOS can show it.
 */
const KEEP_MS = { start: LIFE_MS, update: LIVE_STALE_MS, end: 12 * HOUR }

export type LiveTimes = {
  /** Changes that come this close together go out as one. */
  joinMs: number
  /** The least time between two pushes of one kind to one phone. */
  gapMs: number
  /** How long a thread works before an activity starts. A short turn has none. */
  workMs: number
  /** How long both counts are 0 before the end. A next turn can follow. */
  restMs: number
  /** The most time that a removal of the push key waits for the ends. */
  leaveMs: number
  /** When the same counts go out again, so the phone knows that they are true. */
  repeatMs: number
}

const TIMES: LiveTimes = {
  joinMs: 2_000,
  gapMs: 15_000,
  workMs: 10_000,
  restMs: 5 * MINUTE,
  leaveMs: 3_000,
  repeatMs: LIVE_STALE_MS / 3,
}

type LiveDeps = {
  core: Pick<Runner, "access" | "id" | "live" | "ready" | "threads" | "watch">
  sender: Pick<AppleSender, "send">
  /** True while there is a way to Apple: a push key, or the relay. */
  canSend: () => boolean
  /** True while the door is on. Off, each activity ends and none starts. */
  isOn: () => boolean
  now: () => number
  /** The waits after a push that did not go out. The last one repeats. */
  retryMs: readonly number[]
  times?: Partial<LiveTimes>
  /** Holds the stop of the runner until the work is over. */
  track: (work: Promise<unknown>) => void
  /** True when the store is closed. */
  isStopped: () => boolean
}

export type Live = {
  state(device: string): NonNullable<PushState["live"]> | null
  /**
   * False when the device is gone. An activity that the phone lost is over, so
   * the next check starts another one.
   */
  subscribe(device: string, start: LiveStart): boolean
  /** The alerts of the phone are off: its activity ends too. */
  unsubscribe(device: string): void
  /** The phone has an activity, and this token updates it. */
  setToken(device: string, activity: string, token: string): void
  /** The activity left the phone: the owner took it away, say. */
  dropToken(device: string, activity: string): void
  /** Checks each phone now. The door or the key of Apple changed, say. */
  check(): void
  /**
   * Ends each activity, then runs the change that takes the key away. It waits
   * a short time only, so a dead Apple does not hold the change.
   */
  endBefore(change: () => void): Promise<void>
  stop(): void
}

type Open = LiveRow & { activity: string; startedAt: number }

const isOpen = (row: LiveRow): row is Open =>
  row.activity !== null && row.startedAt !== null

const isRest = ({ needsYou, working }: PhoneCounts) =>
  needsYou.length === 0 && working === 0

/** A clock that went back must not hold a push, so a later time counts as none. */
const since = (time: number | null | undefined, at: number) =>
  time == null || time > at ? 0 : time

/** True when the phone shows the same for both. */
const isSame = (a: PhoneCounts | null, b: PhoneCounts) =>
  a !== null &&
  a.working === b.working &&
  a.needsYou.length === b.needsYou.length &&
  a.needsYou[0] === b.needsYou[0]

const textOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

const whereOf = ({ device, environment }: LiveRow) =>
  `device ${device}, Apple ${environment}`

export function startLive(deps: LiveDeps): Live {
  const { core, canSend, isOn, now, retryMs } = deps
  const times = { ...TIMES, ...deps.times }

  let stopping = false
  let isLoaded = false
  /** How many changes wait for the ends. No activity starts in that time. */
  let leaving = 0
  /** Each one hears when no activity is left that a push can end. */
  const waiting = new Set<() => void>()
  let timer: { at: number; stop: () => void } | null = null
  /** Since when a thread works, and since when nothing is to tell. */
  let worksSince: number | null = null
  let restsSince: number | null = null
  /** The phones that a push is on its way to. */
  const busy = new Set<string>()
  const failures = new Map<
    string,
    { message: string; tries: number; at: number; wait: number }
  >()
  /** The last push of each phone with priority 10. */
  const urgentAt = new Map<string, number>()
  /** The time in the last payload of each phone, in seconds. */
  const stamps = new Map<string, number>()
  /** The rows as last read. A removal of the device takes the row first. */
  let last = new Map<string, LiveRow>()
  const leaves = new Map<string, () => void>()

  function rows(): LiveRow[] {
    const list = core.live.list()
    last = new Map(list.map((row) => [row.device, row]))
    for (const [device, leave] of leaves) {
      if (last.has(device)) continue
      leave()
      leaves.delete(device)
    }
    for (const { device } of list) {
      if (leaves.has(device)) continue
      leaves.set(
        device,
        core.access.onRemoved(device, () => {
          leaves.delete(device)
          const row = last.get(device)
          if (row !== undefined) farewell(row)
        }),
      )
    }
    return list
  }

  /** A check that is planned for earlier stays. */
  function plan(ms: number): void {
    if (stopping || !isLoaded) return
    const at = performance.now() + ms
    if (timer !== null && timer.at <= at) return
    timer?.stop()
    const handle = setTimeout(() => {
      timer = null
      try {
        checkAll()
      } catch (error) {
        console.error(
          `The check of the Live Activities failed: ${textOf(error)}`,
        )
        plan(times.repeatMs)
      }
    }, ms)
    handle.unref()
    timer = { at, stop: () => clearTimeout(handle) }
  }

  /**
   * One push. iOS drops one that is not newer than the last of its activity, so
   * the time goes up, also when the clock went back.
   */
  function push(
    row: LiveRow,
    what:
      | { event: "start"; activity: string }
      | { event: "update" | "end"; token: string },
    counts: PhoneCounts,
    priority: 5 | 10,
  ): Promise<AppleOutcome> {
    const at = now()
    const seconds = Math.floor(at / 1000)
    const before =
      stamps.get(row.device) ?? Math.floor((row.toldAt ?? 0) / 1000)
    const stamp =
      what.event === "start" ? seconds : Math.max(seconds, before + 1)
    stamps.set(row.device, stamp)
    return deps.sender.send({
      environment: row.environment,
      token: what.event === "start" ? row.startToken : what.token,
      topic: `${row.topic}${LIVE_TOPIC_SUFFIX}`,
      type: "liveactivity",
      priority,
      expiresAt: at + KEEP_MS[what.event],
      id: randomUUID(),
      payload: buildLivePayload(
        what.event === "start"
          ? {
              event: "start",
              attributes: { runner: core.id, activity: what.activity },
            }
          : { event: what.event },
        liveStateOf(counts, stamp),
      ),
    })
  }

  /** Ends the activity of a phone that gets no more pushes. One try. */
  function farewell(row: LiveRow): void {
    failures.delete(row.device)
    urgentAt.delete(row.device)
    if (row.token === null || stopping || !canSend()) return
    const { token } = row
    deps.track(
      push(row, { event: "end", token }, { needsYou: [], working: 0 }, 10),
    )
    stamps.delete(row.device)
  }

  function fail(row: LiveRow, message: string): void {
    const before = failures.get(row.device)
    const tries = (before?.tries ?? 0) + 1
    const wait = retryMs[Math.min(tries, retryMs.length) - 1] ?? times.repeatMs
    failures.set(row.device, { message, tries, at: now(), wait })
    if (before?.message !== message) {
      console.error(
        `A push of a Live Activity failed: ${message} (${whereOf(row)}).`,
      )
    }
  }

  /** Runs one push, writes what followed, and checks again. */
  function send(row: LiveRow, work: () => Promise<void>): void {
    const { device } = row
    busy.add(device)
    deps.track(
      work()
        // The push can be out with no word of it in the store. Without a wait,
        // the next check sends it again at once, for ever.
        .catch((error: unknown) => fail(row, textOf(error)))
        .finally(() => {
          busy.delete(device)
          plan(0)
        }),
    )
  }

  function hasToken(device: string, activity: string): boolean {
    const row = core.live.of(device)
    return row?.activity === activity && row.token !== null
  }

  function start(row: LiveRow, counts: PhoneCounts): void {
    const { device } = row
    const activity = randomUUID()
    // The claim comes first, so a restart starts no second one.
    core.live.begin(device, activity, { counts, at: now() })
    urgentAt.set(device, now())
    send(row, async () => {
      const outcome = await push(row, { event: "start", activity }, counts, 10)
      if (deps.isStopped()) return
      switch (outcome.state) {
        case "sent":
          failures.delete(device)
          console.log(`A Live Activity started (${whereOf(row)}).`)
          return
        case "gone": {
          const { reason, since } = outcome
          const madeAt = core.live.of(device)?.madeAt ?? 0
          core.live.end(device, activity)
          // The phone wrote its token again after the time that Apple names,
          // or while the push was on its way.
          if ((since !== null && since <= row.madeAt) || madeAt > row.madeAt) {
            return fail(row, `${reason} for an older token`)
          }
          core.live.remove(device, row.startToken)
          console.log(
            `Apple does not know the phone any more, so it gets no Live Activity (${whereOf(row)}).`,
          )
          return
        }
        case "failed":
          // The stop cut it off, so it can have come. The claim stays.
          if (stopping && !outcome.again) return
          // Only the answer was lost: the phone gave the token of it.
          if (hasToken(device, activity)) {
            failures.delete(device)
            return
          }
          core.live.end(device, activity)
          fail(row, outcome.message)
      }
    })
  }

  function tell(
    row: Open & { token: string },
    event: "update" | "end",
    counts: PhoneCounts,
    priority: 5 | 10,
  ): void {
    const { activity, device, token } = row
    if (priority === 10) urgentAt.set(device, now())
    send(row, async () => {
      const at = now()
      const outcome = await push(row, { event, token }, counts, priority)
      if (deps.isStopped()) return
      if (outcome.state === "failed") return fail(row, outcome.message)
      if (outcome.state === "gone") {
        const { reason, since } = outcome
        const tokenAt = core.live.of(device)?.tokenAt ?? 0
        const madeAt = row.tokenAt ?? 0
        if ((since !== null && since <= madeAt) || tokenAt > madeAt) {
          return fail(row, `${reason} for an older token`)
        }
        core.live.dropToken(device, activity, token)
      }
      failures.delete(device)
      if (event === "end") {
        core.live.end(device, activity)
        console.log(`A Live Activity ended (${whereOf(row)}).`)
      } else if (outcome.state === "sent") {
        core.live.tell(device, activity, { counts, at })
      }
    })
  }

  /** Sends what a phone lacks. Gives when to check again, or null for never. */
  function check(row: LiveRow, counts: PhoneCounts): number | null {
    const at = now()
    const { device } = row
    // Its end checks again.
    if (busy.has(device)) return null
    const works = worksSince === null ? null : worksSince + times.workMs
    if (!canSend()) {
      return isOpen(row) || works !== null ? at + times.repeatMs : null
    }
    const failure = failures.get(device)
    if (failure !== undefined) {
      const until = since(failure.at, at) + failure.wait
      if (until > at) return until
    }

    const isClosed = !isOn() || leaving > 0
    if (!isOpen(row)) {
      if (works === null || isClosed) return null
      if (works > at) return works
      start(row, counts)
      return null
    }

    // Its token can still come: before the key goes, or when the door is on.
    if (isClosed && row.token === null) return null

    const age = at - row.startedAt
    const restEnd = restsSince === null ? null : restsSince + times.restMs
    const isOver =
      isClosed ||
      age >= LIFE_MS ||
      // The clock went back, so nobody knows when Apple ends it.
      age < -MINUTE ||
      (restEnd !== null && restEnd <= at)
    const lifeEnd = row.startedAt + LIFE_MS
    const { token } = row
    if (isOver) {
      if (token !== null && age < APPLE_LIFE_MS) {
        tell({ ...row, token }, "end", counts, 10)
        return null
      }
      core.live.end(device, row.activity)
      return at
    }
    const next = Math.min(lifeEnd, restEnd ?? lifeEnd)
    if (token === null) return next

    const told = since(row.toldAt, at)
    if (isSame(row.told, counts)) {
      const repeat = told + times.repeatMs
      if (repeat > at) return Math.min(next, repeat)
      tell({ ...row, token }, "update", counts, 5)
      return null
    }
    const isUrgent = counts.needsYou.some(
      (id) => row.told?.needsYou.includes(id) !== true,
    )
    const due =
      (isUrgent ? since(urgentAt.get(device), at) : told) + times.gapMs
    if (due > at) return Math.min(next, due)
    tell({ ...row, token }, "update", counts, isUrgent ? 10 : 5)
    return null
  }

  /** True while a push can end an activity. */
  const canEnd = () =>
    canSend() &&
    core.live.list().some((row) => isOpen(row) && row.token !== null)

  function checkAll(): void {
    if (waiting.size > 0 && !canEnd()) {
      for (const done of waiting) done()
    }
    const list = rows()
    if (list.length === 0) {
      worksSince = null
      restsSince = null
      return
    }
    const at = now()
    const counts = phoneCountsOf(core.threads(), at)
    worksSince = counts.working > 0 ? Math.min(worksSince ?? at, at) : null
    restsSince = isRest(counts) ? Math.min(restsSince ?? at, at) : null
    // A credential that ended takes no push: a lost phone goes quiet too.
    const devices = new Set(
      core.access
        .devices()
        .filter(({ expired }) => !expired)
        .map(({ id }) => id),
    )
    let next = Number.POSITIVE_INFINITY
    for (const row of list) {
      if (!devices.has(row.device)) {
        core.live.remove(row.device)
        farewell(row)
        continue
      }
      next = Math.min(next, check(row, counts) ?? next)
    }
    if (Number.isFinite(next)) plan(Math.max(0, next - at))
  }

  const offThreads = core.watch(() => {
    if (last.size > 0) plan(times.joinMs)
  })
  // The threads are read first: with none, each count is 0.
  void core.ready
    .then(() => {
      isLoaded = true
      plan(0)
    })
    .catch(() => {
      // The core says why it did not start.
    })

  return {
    state(device) {
      const row = core.live.of(device)
      return row === null ? null : { activity: row.activity }
    },
    subscribe(device, { environment, lost, token, topic }) {
      const address = { device, startToken: token, environment, topic }
      if (!core.live.put({ ...address, madeAt: now() })) return false
      const row = core.live.of(device)
      if (lost !== undefined && row?.activity === lost) {
        core.live.end(device, lost)
        console.log(`A phone lost its Live Activity (${whereOf(row)}).`)
      }
      failures.delete(device)
      rows()
      plan(0)
      return true
    },
    unsubscribe(device) {
      const row = core.live.of(device)
      if (row === null) return
      core.live.remove(device)
      rows()
      farewell(row)
    },
    setToken(device, activity, token) {
      if (!core.live.setToken(device, activity, { token, at: now() })) return
      failures.delete(device)
      rows()
      plan(0)
    },
    dropToken(device, activity) {
      core.live.dropToken(device, activity)
      rows()
    },
    check() {
      failures.clear()
      plan(0)
    },
    async endBefore(change) {
      leaving += 1
      try {
        failures.clear()
        plan(0)
        if (canEnd()) {
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(limit)
              waiting.delete(done)
              resolve()
            }
            const limit = setTimeout(done, times.leaveMs)
            waiting.add(done)
          })
        }
        change()
      } finally {
        leaving -= 1
        plan(0)
      }
    },
    stop() {
      stopping = true
      offThreads()
      timer?.stop()
      for (const leave of leaves.values()) leave()
      leaves.clear()
    },
  }
}
