// The push of this runner (no server spec 5.6). It tells the paired devices
// that a thread needs the owner and what the clock has to say. The rule of a
// thread is in shared/notify/thread-push.ts. A reminder also goes to the open
// windows of the Mac app (./windows.ts).
//
// Each fact of a thread is claimed in the store before its send. So a second
// check or a restart of the runner sends nothing. A fact is claimed with no
// device too: one that turns its notifications on later hears no old news.
// A push that waits for its next try is in the store, so a restart keeps it.
//
// A browser gets a Web Push, and the phone app gets an alert of Apple. The rule,
// the claims and the tries are the same. Only the address and the text differ.
//
// The log names a device by its id and a push service by its host. No key, no
// endpoint, no token and no text of a thread goes there.
import {
  isSettled,
  isSnoozeHeld,
  QUIET_MAX_MS,
} from "@jrnxf/tiller/chat/protocol"
import { randomUUID } from "node:crypto"

import { type AppleBox, threadAlert } from "../../shared/notify/alert-text"
import { buildApplePayload } from "../../shared/notify/apple-push"
import {
  CLAIM_KEEP_MS,
  PUSH_MAX_AGE_MS,
  cutCardText,
  entryKey,
  threadEndOf,
  type ThreadPush,
  threadPushOf,
} from "../../shared/notify/thread-push"
import {
  buildPayload,
  hostOf,
  sendPush,
  type PushNotice,
  type PushOutcome,
  type PushTarget,
  type VapidDetails,
} from "../../shared/notify/web-push"
import { RELAY_APP } from "../../shared/relay/contract"
import { makePushAgent } from "./address"
import { openAppleSender, type AppleSender } from "./apple"
import { openAppleKey } from "./apple-key"
import { openPushKeys, type PushKeyFile } from "./keys"
import { startLive, type Live, type LiveTimes } from "./live"
import { openRelay, RELAY_URL } from "./relay"
import { openWindows, type AppWindows, type Seen } from "./windows"

import type {
  AppleKeyPut,
  AppleKeyState,
  AppleKeyTest,
  ApplePushSubscribe,
  PushKeys,
  PushReport,
  PushState,
  PushSubscribe,
  SeenBody,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

import type { AppleHosts } from "../../shared/notify/apple-request"
import type { RelayToken } from "../../shared/relay/contract"
import type { AutomationNews, Taken } from "../clock/clock"
import type { Runner } from "../core/core"
import type {
  ApplePushRow,
  PushRetry,
  PushSubscriptionRow,
} from "../store/push"

/**
 * How long an open stream of a thread holds its push back. The page writes
 * the seen mark at most once each 2s, and only when the owner has the window
 * in front. So a window that stays open on a desk does not mute the phone.
 */
const LOOK_MS = 3_000

/** The waits before the next tries of a push that did not go out. */
const RETRY_MS: readonly number[] = [5_000, 30_000, 120_000, 600_000]

/**
 * How long a subscription counts as new. FCM can answer 410 for one of the
 * first seconds and then take it: 5 of 11 new ones did, and the longest took
 * about 4s (measured, no server spec 2.6). The page subscribes one time, so a
 * removal then would keep the phone quiet until the owner opens the app again.
 */
const NEW_SUBSCRIPTION_MS = 60_000

const PRUNE_EVERY_MS = 60 * 60 * 1000

/** How long a stop waits for the sends that run. */
const STOP_WAIT_MS = 1_000

/** The sends whose report the runner can time. */
const KEPT_SENDS = 100

export type SendPush = (
  target: PushTarget,
  payload: string,
  vapid: VapidDetails,
) => Promise<PushOutcome>

export type PushOptions = {
  /** The data folder, for the key pair. */
  folder: string
  /** The name of this machine, for the alerts of the phone app. */
  name: string
  core: Pick<
    Runner,
    | "access"
    | "clock"
    | "id"
    | "live"
    | "push"
    | "ready"
    | "thread"
    | "threads"
    | "watch"
    | "watched"
  >
  /**
   * True while the door is on. For a door that is off, no push goes out but the
   * end of a Live Activity.
   */
  isOn: () => boolean
  /** The public origin of the door of this machine, or null with none. */
  origin: () => string | null
  now?: () => number
  /** In place of the send over HTTPS. */
  send?: SendPush
  /** In place of the servers of Apple. */
  appleHosts?: AppleHosts
  /** In place of the relay of this build. */
  relay?: { url: string; lookMs?: number }
  lookMs?: number
  /** How long an open app has to claim a reminder. */
  claimMs?: number
  /** In place of the waits before the next tries. */
  retryMs?: readonly number[]
  /** In place of the waits of the Live Activity. */
  liveTimes?: Partial<LiveTimes>
}

export type Push = {
  /** The paths of the open windows of the Mac app, for the socket only. */
  windows: AppWindows["paths"]
  /** What a device sees of its own push. */
  state(device: string): PushState
  /**
   * Writes the subscription of a device. `gone`: the device is. `key_changed`:
   * it was made with a key that this runner does not sign with now.
   */
  subscribe(
    device: string,
    origin: string,
    body: PushSubscribe,
  ): "ok" | "gone" | "key_changed"
  /** The same for the phone app. */
  subscribeApple(device: string, body: ApplePushSubscribe): "ok" | "gone"
  /** Its Live Activity ends too. */
  unsubscribe(device: string): void
  /** The Live Activity of the phone app. */
  live: Pick<
    Live,
    "check" | "dropToken" | "setToken" | "subscribe" | "unsubscribe"
  >
  /** False when the device has no subscription. */
  setThreadEnds(device: string, on: boolean): boolean
  /**
   * A device got a push. False when it has no subscription. One of another
   * runner says nothing about the pushes of this one.
   */
  report(device: string, push: PushReport): boolean
  /** When each device last said that a push came, by the id of the device. */
  lastReports(): ReadonlyMap<string, number | null>
  /** The key pair, for another machine of the owner. Never for the door. */
  keys(): PushKeys
  /** Signs with the pair of the home, when it can (runner/push/keys.ts). */
  takeKeys(keys: PushKeys): ReturnType<PushKeyFile["take"]>
  /**
   * This machine leaves its home: it forgets the pair of the home, and each
   * subscription that needs that pair or that a page of another machine made.
   */
  leaveHome(): void
  /** The push key of Apple, for the socket only. No answer holds the key. */
  apple: {
    state(): AppleKeyState
    /** False when the text is no key of Apple. */
    put(key: AppleKeyPut): boolean
    /** The Live Activities end first, for a short time at the most. */
    remove(): Promise<void>
    /**
     * Turns the relay on or off. Gives why it stays off, or null. For off, the
     * Live Activities end first.
     */
    setRelay(on: boolean): Promise<string | null>
    /** Sends one alert to each phone. */
    test(): Promise<AppleKeyTest>
  }
  /**
   * A window has the thread in front, and its owner made no input since `seq`
   * came (protocol 5.16). The push of the thread waits for the mark until they
   * count as away. A wait of 0 ends the one of this window.
   */
  quiet(thread: string, seq: number, wait: NonNullable<SeenBody["quiet"]>): void
  stop(): Promise<void>
}

type Send = Pick<PushRetry, "notice" | "fact">

type Reminder = Extract<AutomationNews, { kind: "reminder" }>

const isStoreApp = ({ topic }: { topic: string }) => topic === RELAY_APP

function textOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The claim of a reminder that waited for the owner: false while its push is
 * news, and true once they dealt with it.
 */
const waitOf = (run: string) => `reminder:${run}:waited`

export function startPush(options: PushOptions): Push {
  const { core, isOn } = options
  const now = options.now ?? Date.now
  const lookMs = options.lookMs ?? LOOK_MS
  const retryMs = options.retryMs ?? RETRY_MS
  const keys = openPushKeys(options.folder)
  const agent = makePushAgent()
  const send: SendPush =
    options.send ??
    ((target, payload, vapid) => sendPush(target, payload, { vapid, agent }))

  const appleKey = openAppleKey(options.folder)
  const apple = openAppleSender({
    key: appleKey.read,
    hosts: options.appleHosts,
    now,
  })
  const relay = openRelay({
    folder: options.folder,
    url: options.relay?.url ?? RELAY_URL,
    lookMs: options.relay?.lookMs,
    tokens: relayTokens,
    now,
  })
  /** The key of the owner goes before the relay. */
  const hasKey = () => appleKey.read() !== null
  const toApple: Pick<AppleSender, "send"> = {
    send: (request) =>
      !hasKey() && relay.isOn() ? relay.send(request) : apple.send(request),
  }

  // An app that opens takes the reminders that nobody saw.
  const windows = openWindows({
    onOpen: () => core.clock.tellAgain(),
    onQuiet: (run, machine, ms) => hold(run, 0, { window: machine, ms }),
    onSeen: seenLate,
    claimMs: options.claimMs,
  })

  /** From the start of a stop: a try that waits stays in the store. */
  let ending = false
  /** The alerts of Apple that run are cut, and the store is still open. */
  let stopping = false
  let stopped = false
  const running = new Set<Promise<unknown>>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const sent = new Map<string, { device: string; at: number }>()
  /** The last failure of each device, so a log says it one time. */
  const failures = new Map<string, string>()
  /** What the last full check of each thread read. The same gives the same. */
  const checked = new Map<string, string>()
  /** The pushes that wait to see whether the owner looks at the thread. */
  const looks = new Map<string, { key: string; seq: number; over: boolean }>()
  /**
   * The windows with a quiet owner, by window, of each thread (`Push.quiet`)
   * and of each run of a reminder.
   * `until` is a time of `performance.now()`: the clock of the machine can go
   * back, and the hold would then last that much longer.
   */
  const quiets = new Map<string, Map<string, { seq: number; until: number }>>()

  /**
   * How long a push waits for the owner, in ms: of the entries up to `seq` of
   * a thread, or of a run of a reminder.
   */
  function quietLeft(of: string, seq = 0): number {
    let last = 0
    for (const one of quiets.get(of)?.values() ?? []) {
      if (one.seq >= seq) last = Math.max(last, one.until)
    }
    return Math.max(Math.ceil(last - performance.now()), 0)
  }

  function forgetQuiets(): void {
    for (const [thread, of] of quiets) {
      for (const [id, { until }] of of)
        if (until <= performance.now()) of.delete(id)
      if (of.size === 0) quiets.delete(thread)
    }
  }

  function track(work: Promise<unknown>): void {
    const safe = work.catch((error: unknown) => {
      console.error(`A push failed: ${textOf(error)}`)
    })
    running.add(safe)
    void safe.finally(() => running.delete(safe))
  }

  function later(ms: number, does: () => void): void {
    if (ending) return
    const timer = setTimeout(() => {
      timers.delete(timer)
      does()
    }, ms)
    timer.unref()
    timers.add(timer)
  }

  const live = startLive({
    core,
    sender: toApple,
    canSend: () => hasKey() || relay.isOn(),
    isOn,
    now,
    retryMs,
    times: options.liveTimes,
    track,
    isStopped: () => stopped,
  })

  /** A credential that ended takes no push: a lost phone goes quiet too. */
  const workingDevices = () =>
    new Set(
      core.access
        .devices()
        .filter(({ expired }) => !expired)
        .map(({ id }) => id),
    )

  /** The subscriptions of the devices whose credential still works. */
  function working(): PushSubscriptionRow[] {
    const rows = core.push.list()
    if (rows.length === 0) return rows
    const devices = workingDevices()
    return rows.filter(({ device }) => devices.has(device))
  }

  /**
   * What the relay has to know. With a key of the owner, that is nothing. An
   * alert counts more than a Live Activity, and a new phone more than an old
   * one.
   */
  function relayTokens(): RelayToken[] {
    if (hasKey()) return []
    const devices = workingDevices()
    const phones = working()
      .filter((row) => row.kind === "apple")
      .filter(isStoreApp)
      .toSorted((a, b) => b.madeAt - a.madeAt)
    const lives = core.live
      .list()
      .filter((row) => devices.has(row.device) && isStoreApp(row))
    return [
      ...phones,
      ...lives.map((row) => ({ ...row, token: row.startToken })),
      ...lives.flatMap((row) =>
        row.token === null ? [] : { ...row, token: row.token },
      ),
    ].map(({ environment, token }) => ({ environment, token }))
  }

  /** The subscriptions that get a push now. */
  function targets(): PushSubscriptionRow[] {
    return stopped || !isOn() ? [] : working()
  }

  /**
   * The notice for the page that subscribed. A phone whose page comes from
   * another machine opens the thread there, so its link names this machine.
   */
  function noticeFor(notice: PushNotice, origin: string): PushNotice {
    if (origin === options.origin()) return notice
    const url = new URL(notice.url, origin)
    if (url.origin !== origin) return notice
    url.searchParams.set("machine", core.id)
    return { ...notice, url: url.href }
  }

  /** One Web Push. */
  async function sendWeb(
    row: Extract<PushSubscriptionRow, { kind: "web" }>,
    notice: PushNotice,
    id: string,
  ): Promise<PushOutcome> {
    const { auth, endpoint, origin, p256dh } = row
    const payload = buildPayload(noticeFor(notice, origin), origin, {
      id,
      runner: core.id,
    })
    const outcome = await send(
      { endpoint, keys: { p256dh, auth } },
      payload,
      keys.read(),
    )
    if (outcome.state === "gone" && now() - row.madeAt < NEW_SUBSCRIPTION_MS) {
      const message = `status ${outcome.status} for a new subscription`
      return { state: "failed", message, again: true }
    }
    return outcome
  }

  /** The words of an alert of Apple. */
  function alertOf(row: ApplePushRow, { fact, notice }: Send): AppleBox {
    const asks = fact !== null && "thread" in fact ? fact : null
    if (asks !== null) {
      // The words of a card are read now, so no table keeps a copy of them.
      const push = pushOf(asks.thread, [row])?.push
      const summary = core.thread(asks.thread)
      if (push?.key === asks.key && summary !== null) {
        return threadAlert(push, summary, options.name)
      }
    }
    return {
      title: notice.title,
      subtitle: "",
      body: notice.body,
      thread:
        asks?.thread ?? /^\/threads\/([\w-]+)$/.exec(notice.url)?.[1] ?? null,
      kind: null,
      answerable: false,
    }
  }

  /** One alert of Apple. */
  async function sendApple(
    row: ApplePushRow,
    what: Send,
    id: string,
  ): Promise<PushOutcome> {
    const payload = buildApplePayload(alertOf(row, what), {
      id,
      runner: core.id,
      key: row.key,
    })
    const outcome = await toApple.send({
      environment: row.environment,
      token: row.token,
      topic: row.topic,
      type: "alert",
      priority: 10,
      expiresAt: now() + PUSH_MAX_AGE_MS,
      id,
      payload,
    })
    if (outcome.state !== "gone") return outcome
    // The phone wrote its token again after the time that Apple names, or while
    // the alert was on its way.
    return (outcome.since !== null && outcome.since <= row.madeAt) ||
      (!stopped && (core.push.of(row.device)?.madeAt ?? 0) > row.madeAt)
      ? {
          state: "failed",
          message: `${outcome.reason} for an older subscription`,
          again: true,
        }
      : { state: "gone", status: outcome.since === null ? 400 : 410 }
  }

  /** One send to one device, with what follows its outcome. */
  async function deliver(
    row: PushSubscriptionRow,
    what: Send,
  ): Promise<PushOutcome> {
    const { device } = row
    const id = randomUUID()
    sent.set(id, { device, at: now() })
    for (const old of sent.keys()) {
      if (sent.size <= KEPT_SENDS) break
      sent.delete(old)
    }
    const outcome =
      row.kind === "web"
        ? await sendWeb(row, what.notice, id)
        : await sendApple(row, what, id)
    const where = `device ${device}, ${row.kind === "web" ? hostOf(row.endpoint) : `Apple ${row.environment}`}`
    switch (outcome.state) {
      case "sent":
        failures.delete(device)
        console.log(`A push went out (${where}).`)
        break
      case "gone":
        failures.delete(device)
        // The store is closed after a stop. The next send finds it again.
        if (!stopped) {
          core.push.remove(
            device,
            row.kind === "web" ? row.endpoint : row.token,
          )
        }
        console.log(
          `The push service answered ${outcome.status}, so the subscription is removed (${where}).`,
        )
        break
      case "failed":
        if (failures.get(device) !== outcome.message) {
          failures.set(device, outcome.message)
          console.error(`A push failed: ${outcome.message} (${where}).`)
        }
    }
    return outcome
  }

  /** Sends to one device, and tries again later when that can work. */
  async function sendTo(
    row: PushSubscriptionRow,
    { notice, fact }: Send,
    tries = 0,
    at = now(),
  ): Promise<void> {
    const outcome = await deliver(row, { notice, fact })
    if (
      stopped ||
      outcome.state !== "failed" ||
      !outcome.again ||
      tries >= retryMs.length
    ) {
      return
    }
    const retry: PushRetry = {
      id: randomUUID(),
      device: row.device,
      notice,
      fact,
      tries: tries + 1,
      at,
    }
    core.push.addRetry(retry)
    plan(retry)
  }

  function plan(retry: PushRetry): void {
    // One with no try yet waits until the owner counts as away. After a start
    // of the runner that time can be over, and the window needs a moment. The
    // clock can have gone back since, so the wait is never over the longest hold.
    const wait =
      retry.tries === 0
        ? Math.min(Math.max(retry.at - now(), lookMs), QUIET_MAX_MS + lookMs)
        : (retryMs[retry.tries - 1] ?? 0)
    later(wait, () => {
      try {
        sendAgain(retry)
      } catch (error) {
        console.error(`The next try of a push failed: ${textOf(error)}`)
        // It is still in the store, unless this try took it.
        plan(retry)
      }
    })
  }

  /**
   * The next try. It leaves the store before its send, as a claim does: one
   * that a stop of the runner cuts off can have come, and is not sent again.
   */
  function sendAgain(retry: PushRetry): void {
    const { id, device, notice, fact, tries, at } = retry
    if (stopped) return
    if (tries === 0 && fact !== null) {
      // Another computer has it in front since.
      const left =
        "reminder" in fact
          ? quietLeft(fact.reminder)
          : quietLeft(fact.thread, core.thread(fact.thread)?.seq ?? 0)
      if (left > 0) {
        plan({ ...retry, at: now() + left })
        return
      }
    }
    if (fact !== null && "reminder" in fact) {
      // The clock gives the reminder again until each device has it.
      if (takeHeld(fact.reminder)) core.clock.tellAgain(fact.reminder)
      return
    }
    if (!core.push.takeRetry(id)) return
    if (now() - at > PUSH_MAX_AGE_MS) return
    // It can have a new subscription, or none, by now.
    const row = targets().find((one) => one.device === device)
    if (row === undefined) return
    const body = bodyNow({ notice, fact }, row)
    if (body === null) return
    track(sendTo(row, { notice: { ...notice, body }, fact }, tries, at))
  }

  /** What a push that waited says now, or null when its fact is over. */
  function bodyNow(
    { notice, fact }: Send,
    row: PushSubscriptionRow,
  ): string | null {
    if (fact === null || "reminder" in fact) return notice.body
    const summary = core.thread(fact.thread)
    if (summary === null) return null
    // The owner put the thread away in the wait.
    if (isSnoozeHeld(summary, now())) return null
    if (isSettled(summary) && settledAt(summary) > 0) return null
    // The fact can be over, and the device can have its switch off.
    const found = pushOf(fact.thread, [row])
    if (found?.push.key === fact.key) {
      // The owner came back to the computer and saw it.
      return found.read ? null : notice.body
    }
    const log = core.push.log(fact.thread)
    if (log === null) return null
    const { id: logId, seq, entries } = log
    const seenSeq = summary.seenSeq ?? 0
    return cutCardText({ summary, logId, seq, seenSeq, entries }, fact.key)
  }

  /**
   * When the owner settled a thread, or 0. A settle of the runner itself does
   * not count: its pull request ended, say, and nobody saw the thread.
   */
  function settledAt({ id, settled }: ThreadSummary): number {
    if (settled === undefined) return 0
    return core.push.settledByItself(id, settled.at) ? 0 : settled.at
  }

  /** False once the owner dealt with a reminder on any device. */
  function isNews({ run, thread }: Reminder): boolean {
    const fired = core.clock.reminded(run)
    if (fired === null) return false
    if (thread === null) return true
    const summary = core.thread(thread)
    if (summary === null) return false
    const { seenSeq = 0, snooze } = summary
    // A thread that they put away before still gives its reminders.
    const at = fired.at.getTime()
    if (settledAt(summary) > at || (snooze?.at ?? 0) > at) return false
    return fired.line === null || seenSeq < fired.line
  }

  function sendAll(rows: readonly PushSubscriptionRow[], what: Send): void {
    for (const row of rows) track(sendTo(row, what))
  }

  /**
   * Holds a push back for `left` ms. It is in the store, so a restart of the
   * runner in that time keeps it.
   */
  function sendLater(device: string, what: Send, left: number): void {
    const id = randomUUID()
    const waiting: PushRetry = {
      id,
      device,
      ...what,
      tries: 0,
      at: now() + left,
    }
    core.push.addRetry(waiting)
    plan(waiting)
  }

  /** The push that a thread asks for now, or null. */
  function pushOf(
    thread: string,
    rows: readonly PushSubscriptionRow[],
  ): {
    push: ThreadPush
    seq: number
    seenSeq: number
    /** The owner saw the card or the result. A stop with no entry has none. */
    read: boolean
    endAt: number
  } | null {
    const summary = core.thread(thread)
    if (summary === null) return null
    const end = threadEndOf(summary, now())
    const since = rows
      .map((row) => row.threadEndsSince)
      .filter((at) => at !== null)
    if (!summary.needsYou && (end === null || since.length === 0)) return null
    const log = core.push.log(thread)
    if (log === null) return null
    const seenSeq = summary.seenSeq ?? 0
    const push = threadPushOf({
      summary,
      logId: log.id,
      seq: log.seq,
      stopSeq: log.stopSeq,
      seenSeq,
      entries: log.entries,
      now: now(),
      threadEndSince: since.length === 0 ? null : Math.min(...since),
      childRuns:
        end !== null &&
        core
          .threads()
          .some((one) => one.parent === thread && one.turn !== undefined),
    })
    return push === null
      ? null
      : {
          push,
          seq: log.seq,
          seenSeq,
          read: log.entries.some(
            ({ seq }) => seq <= seenSeq && entryKey(log.id, seq) === push.key,
          ),
          endAt: end?.at ?? 0,
        }
  }

  function check(thread: string): void {
    if (stopped) return
    const summary = core.thread(thread)
    if (summary === null) {
      checked.delete(thread)
      looks.delete(thread)
      return
    }
    // A thread that works changes many times a second.
    if (!summary.needsYou && threadEndOf(summary, now()) === null) return
    const mark = [
      summary.seq,
      summary.state,
      summary.stateSince,
      summary.needsYou,
      summary.turn,
    ].join()
    if (checked.get(thread) === mark) return
    // Each subscription, not only the ones that get a push now: a fact that
    // comes while the door is off counts as told.
    const found = pushOf(thread, core.push.list())
    if (found === null) {
      looks.delete(thread)
      checked.set(thread, mark)
      return
    }
    const { push, seq, seenSeq, endAt } = found
    let seen = false
    let left = 0
    const look = looks.get(thread)
    if (look?.key === push.key) {
      if (!look.over) return
      // The owner can look at the card and close the thread before the wait
      // is over, so the mark counts also with no stream now.
      seen = seenSeq >= look.seq
      left = quietLeft(thread, look.seq)
    } else if (push.silent !== true && core.watched(thread)) {
      const next = { key: push.key, seq, over: false }
      looks.set(thread, next)
      later(lookMs, () => {
        next.over = true
        if (looks.get(thread) === next) attempt(thread)
      })
      return
    }
    looks.delete(thread)
    checked.set(thread, mark)
    if (!core.push.claim(`thread:${thread}:${push.key}`, now())) return
    if (seen || push.silent === true) return
    const rows = targets()
    const done = summary.needsYou === false
    const to = done
      ? rows.filter(
          ({ threadEndsSince }) =>
            threadEndsSince !== null && threadEndsSince <= endAt,
        )
      : rows
    const what: Send = {
      notice: {
        title: push.title,
        body: push.body,
        url: `/threads/${thread}`,
      },
      fact: { thread, key: push.key },
    }
    if (left === 0) {
      sendAll(to, what)
      return
    }
    for (const { device } of to) sendLater(device, what, left)
  }

  /** The pushes of a thread, or of a run of a reminder, with no try yet. */
  function held(of: string): PushRetry[] {
    return core.push.retries().filter(({ fact, tries }) => {
      if (tries > 0 || fact === null) return false
      return ("reminder" in fact ? fact.reminder : fact.thread) === of
    })
  }

  /** A window holds the pushes of `of` back for `ms`, or ends its hold with 0. */
  function hold(
    of: string,
    seq: number,
    { window, ms }: NonNullable<SeenBody["quiet"]>,
  ): void {
    if (stopped) return
    forgetQuiets()
    const windowsOf =
      quiets.get(of) ?? new Map<string, { seq: number; until: number }>()
    quiets.set(of, windowsOf)
    if (ms > 0) {
      // The mark of an input at the last moment needs the time of a look.
      windowsOf.set(window, { seq, until: performance.now() + ms + lookMs })
      return
    }
    windowsOf.delete(window)
    for (const retry of held(of)) sendAgain(retry)
  }

  /** Ends the wait of a reminder. False when another device did it before. */
  function takeHeld(run: string): boolean {
    return held(run).filter(({ id }) => core.push.takeRetry(id)).length > 0
  }

  /**
   * The owner came back and saw the reminder of a run that waited. The push can
   * have failed since, and then no next try follows.
   */
  function seenLate(run: string): void {
    if (stopped) return
    quiets.delete(run)
    const waited = waitOf(run)
    if (core.push.settled(waited) !== false) return
    core.push.settle(waited, true, now())
    takeHeld(run)
    core.clock.tellAgain(run)
  }

  function attempt(thread: string): void {
    try {
      check(thread)
    } catch (error) {
      console.error(`The check of a push failed: ${textOf(error)}`)
    }
  }

  /**
   * Shows a reminder in the open apps, once. The end is in the store before
   * the pushes go out, so a next try for a phone gives no second alert. For
   * `quiet`, the caller writes the end after the wait.
   */
  async function remindApps({
    automation,
    push: { title, body },
    run,
    thread,
  }: Reminder): Promise<Seen> {
    const key = `reminder:${run}:app`
    if (core.push.settled(key) === true) return "shown"
    const seen = await windows.offer({ run, automation, thread, title, body })
    if (seen !== "nobody" && seen !== "quiet" && !stopped) {
      core.push.settle(key, true, now())
    }
    return seen
  }

  /**
   * A reminder comes again until each device has it. The end for each device is
   * in the store, so a try for one device sends no second push to another. A
   * send that a stop cuts off has no end: nobody knows whether it came, and
   * the next start sends it again.
   *
   * The open apps come first. The phone stays quiet when the owner is at a
   * computer with the window in front. With no input since the reminder came
   * they can have left, so the push waits until they count as away. The wait is
   * in the store before the end of the app, so a crash between them loses no
   * push. After the wait each try first asks whether the reminder is still news.
   */
  async function remind(news: Reminder): Promise<Taken> {
    const { over, run } = news
    let again = false
    const keyOf = (device: string) => `reminder:${run}:${device}`
    if (over) {
      const seen = [
        ...core.push.list().map(({ device }) => device),
        "app",
        "seen",
      ]
      return seen.some((one) => core.push.settled(keyOf(one)) === true)
        ? undefined
        : "nobody"
    }
    const waited = waitOf(run)
    const waits = core.push.settled(waited)
    if (waits === true) return undefined
    if (held(run).length > 0) return "again"
    if (waits === false && !isNews(news)) {
      core.push.settle(waited, true, now())
      return undefined
    }
    const push =
      waits === null ? news.push : { ...news.push, body: news.bodyAtFire }
    const app = await remindApps(news)
    if (app === "front") return undefined
    if (app === "quiet" && !stopped) {
      const left = quietLeft(run)
      const rows = targets().filter(
        ({ device }) => core.push.settled(keyOf(device)) === null,
      )
      if (rows.length > 0) core.push.settle(waited, false, now())
      if (left > 0) {
        const what: Send = { notice: push, fact: { reminder: run } }
        for (const { device } of rows) sendLater(device, what, left)
      }
      core.push.settle(keyOf("app"), true, now())
      if (left > 0 && rows.length > 0) return "again"
    }
    // Somebody saw it, also when their device is no target any more.
    const seen = keyOf("seen")
    let out = app !== "nobody" || core.push.settled(seen) === true
    await Promise.all(
      targets().map(async (row) => {
        const key = keyOf(row.device)
        const settled = core.push.settled(key)
        if (settled !== null) {
          if (settled) out = true
          return
        }
        try {
          const outcome = await deliver(row, { notice: push, fact: null })
          if (outcome.state === "sent") out = true
          if (outcome.state === "failed" && outcome.again) again = true
          // One that is gone has no subscription, so no try follows. When its
          // owner turns the notifications on again, it gets this reminder.
          else if (outcome.state !== "gone" && !stopping) {
            core.push.settle(key, outcome.state === "sent", now())
          }
        } catch (error) {
          // No send went out: the file of the key pair cannot be read, say.
          again = true
          console.error(`A push failed: ${textOf(error)}`)
        }
      }),
    )
    if (!out) return "nobody"
    if (!stopped) core.push.settle(seen, true, now())
    return again ? "again" : undefined
  }

  /** True when the push of the thread itself tells this news. */
  function toldByThread(news: AutomationNews): boolean {
    // The wait on an answer is a fact of the thread. Each later one of the
    // same wait is not.
    if (news.kind === "asks") return !news.again
    // A run that was refused wrote nothing in its thread. The thread can have
    // failed before, and then its own push is an old one.
    if (news.kind !== "failed" || !news.turn || news.thread === null) {
      return false
    }
    // A turn can fail while its thread is fine: it met a usage limit, say.
    const summary = core.thread(news.thread)
    return summary !== null && summary.needsYou && summary.state === "failed"
  }

  function appleState(): AppleKeyState {
    let fault: string | null = null
    for (const row of working()) {
      if (row.kind === "apple") fault ??= apple.fault(row.environment)
    }
    return {
      keyId: appleKey.read()?.keyId ?? null,
      fault,
      phones: targets().filter((row) => row.kind === "apple").length,
      relay: relay.state(),
    }
  }

  const offThreads = core.watch(attempt)
  // The owner hears of a pairing on each other device (sign-in spec 5.2).
  const offPaired = core.access.onPaired(({ id, name }) => {
    try {
      sendAll(
        targets().filter(({ device }) => device !== id),
        {
          notice: {
            title: `A new device paired: ${name}`,
            body: "Not you? Remove it in Settings → Phone on your computer.",
            url: "/",
          },
          fact: null,
        },
      )
    } catch (error) {
      console.error(`The push of a pairing failed: ${textOf(error)}`)
    }
  })
  const offNews = core.clock.onNews(
    (news): Taken | Promise<Taken> => {
      if (stopped) return undefined
      if (news.kind === "reminder") {
        const work = remind(news)
        // The clock hears of its failure. Here it only holds the stop.
        track(work.catch(() => undefined))
        return work
      }
      if (!toldByThread(news)) {
        sendAll(targets(), { notice: news.push, fact: null })
      }
      return undefined
    },
    () => windows.reaches() || targets().length > 0,
  )

  function prune(): void {
    try {
      core.push.prune(now() - CLAIM_KEEP_MS)
    } catch (error) {
      console.error(`The prune of the pushes failed: ${textOf(error)}`)
    }
  }
  prune()
  // The threads are read first: a push of a thread that is not here is over.
  void core.ready
    .then(() => {
      if (!stopped) for (const retry of core.push.retries()) plan(retry)
    })
    .catch((error: unknown) => {
      console.error(`The pushes that wait were not read: ${textOf(error)}`)
    })
  const pruning = setInterval(prune, PRUNE_EVERY_MS)
  pruning.unref()

  return {
    windows: windows.paths,
    state(device) {
      const row = core.push.of(device)
      return {
        publicKey: keys.read().publicKey,
        subscription:
          row?.kind === "web"
            ? {
                endpoint: row.endpoint,
                threadEnds: row.threadEndsSince !== null,
              }
            : null,
        apple: {
          ready: hasKey() || relay.isOn(),
          subscription:
            row?.kind === "apple"
              ? { threadEnds: row.threadEndsSince !== null }
              : null,
        },
        live: live.state(device),
        lastPushAt: row?.reportedAt ?? null,
      }
    },
    subscribe(device, origin, { endpoint, publicKey, keys: { auth, p256dh } }) {
      if (publicKey !== keys.read().publicKey) return "key_changed"
      const row = { device, endpoint, p256dh, auth, origin, madeAt: now() }
      return core.push.put(row) ? "ok" : "gone"
    },
    subscribeApple(device, { environment, key, token, topic }) {
      const row = { device, token, environment, topic, key, madeAt: now() }
      return core.push.putApple(row) ? "ok" : "gone"
    },
    unsubscribe(device) {
      core.push.remove(device)
      live.unsubscribe(device)
    },
    live,
    setThreadEnds(device, on) {
      const row = core.push.of(device)
      if (row === null) return false
      // A second "on" keeps its time, so no end between the two is lost.
      if ((row.threadEndsSince !== null) === on) return true
      return core.push.setThreadEnds(device, on ? now() : null)
    },
    report(device, { id, runner }) {
      if (runner !== core.id) return core.push.of(device) !== null
      const at = now()
      if (!core.push.setReported(device, at)) return false
      const push = sent.get(id)
      const age =
        push?.device === device
          ? `${((at - push.at) / 1000).toFixed(1)}s after its send`
          : "from an earlier start"
      console.log(`A push came (device ${device}, ${age}).`)
      return true
    },
    lastReports: () =>
      new Map(core.push.list().map((row) => [row.device, row.reportedAt])),
    keys() {
      const { publicKey, privateKey } = keys.read()
      return { publicKey, privateKey }
    },
    takeKeys: (pair) =>
      keys.take(pair, () => working().some((row) => row.kind === "web")),
    leaveHome() {
      const changed = keys.leave()
      const own = options.origin()
      for (const row of core.push.list()) {
        // The phone app needs no key pair and no page of a home.
        if (row.kind === "apple") continue
        if (changed || row.origin !== own) core.push.remove(row.device)
      }
    },
    apple: {
      state: appleState,
      put(key) {
        if (!appleKey.put(key)) return false
        apple.reset()
        live.check()
        relay.check()
        return true
      },
      remove() {
        const old = appleKey.read()
        return live.endBefore(() => {
          // The owner added another key in the meantime, and that one stays.
          if (appleKey.read() !== old) return
          appleKey.remove()
          apple.reset()
          relay.check()
        })
      },
      async setRelay(on) {
        if (on) {
          const problem = await relay.turnOn()
          if (problem === null) live.check()
          return problem
        }
        let off: Promise<void> | undefined
        const turnOff = () => {
          off = relay.turnOff()
        }
        // With a key of the owner, the activities do not need the relay.
        if (hasKey()) turnOff()
        else await live.endBefore(turnOff)
        await off
        return null
      },
      async test() {
        const notice = {
          title: "Test alert",
          body: `Alerts from ${options.name} reach this phone.`,
          url: "/",
        }
        const work = Promise.all(
          targets()
            .filter((row) => row.kind === "apple")
            .map((row) => deliver(row, { notice, fact: null })),
        )
        track(work)
        const outcomes = await work
        const bad = outcomes.find((one) => one.state !== "sent")
        return {
          sent: outcomes.filter((one) => one.state === "sent").length,
          problem:
            bad === undefined
              ? null
              : bad.state === "failed"
                ? bad.message
                : "Apple does not know the phone any more. Open the app on it.",
          state: appleState(),
        }
      },
    },
    quiet(thread, seq, wait) {
      if (core.thread(thread) !== null) hold(thread, seq, wait)
    },
    async stop() {
      if (stopped) return
      ending = true
      live.stop()
      offThreads()
      offNews()
      offPaired()
      windows.stop()
      clearInterval(pruning)
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      let wait: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.allSettled(running),
        new Promise<void>((resolve) => {
          wait = setTimeout(resolve, STOP_WAIT_MS)
        }),
      ])
      clearTimeout(wait)
      stopping = true
      // An alert that did not start goes to the store for the next start.
      await Promise.all([apple.close(), relay.close()])
      // Each outcome reaches the store before the next task.
      await Bun.sleep(0)
      stopped = true
    },
  }
}
