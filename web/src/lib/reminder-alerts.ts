// The alert of a due reminder in the Mac app (automations spec 5.6). The
// window follows the runner of this Mac and each machine that the owner added,
// asks for each reminder before it shows it, and says what became of it. So a
// runner counts a reminder as sent only when the alert showed.
//
// An alert that came with the window in front of an owner who makes no input can
// be one that they read, or one that they left a moment ago. So the window then
// says when their next input comes, or that they count as away. Until then the
// runner holds the push of the phone back.
//
// With "Alert on this Mac when a thread needs you" off, the window follows no
// runner. The runner then knows that no alert can show here.
import {
  alertAnswerSchema,
  QUIET_MAX_MS,
  REMINDER_EVENT,
  reminderAlertSchema,
  type AlertReport,
  type ReminderAlert,
} from "@jrnxf/tiller/chat/protocol"
import { sendTo } from "@shared/machine/send-to"

import { followLive } from "@/api/live-stream"
import { otherMachines } from "@/api/other-machines"
import { runnerRequest } from "@/api/runner-settings"
import { FAKE_BASE, toBridge } from "@/api/thread-sources"
import { machineId } from "@/lib/machine-id"
import {
  askOwner,
  followOwner,
  type Owner,
  ownerInFront,
} from "@/lib/owner-here"
import { recall, remember } from "@/lib/remember"
import { followWindowSettings, windowSettings } from "@/lib/window-settings"

import type { ShellApi } from "../../../desktop/contract"

const SHOWN = "reminder-alerts-shown"

/** A runner asks again for 24h. No owner has so many reminders in a day. */
const KEPT = 500

/** A run whose alert showed. */
type Shown = {
  run: string
  /** Whether the owner was here then. */
  front: boolean
  /**
   * When the reminder came, on the clock of `Owner`, and the runner that gave
   * it, by its base. It stays until an input of the owner came or they count as
   * away, so a reload of the window goes on with the wait.
   */
  waits?: { since: number; source: string } | undefined
}

type Send = ReturnType<typeof runnerRequest>

/** A refusal that a next try does not change: an older runner, say. */
class Refused extends Error {}

async function say(send: Send, run: string, body: AlertReport) {
  const response = await send(`/v1/alerts/${encodeURIComponent(run)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  const { status } = response
  if (status === 400 || status === 404) {
    throw new Refused(`The runner answered ${status}.`)
  }
  return alertAnswerSchema.parse(await response.json())
}

/**
 * How long the push waits for an owner who had the window in front when the
 * reminder came at `since`. Undefined: an input came after it.
 */
function quietOf(
  owner: Owner | null | undefined,
  since: number,
): { ms: number } | undefined {
  if (!owner) return { ms: 0 }
  if (owner.inputAt >= since) return undefined
  const ms = Math.max(Math.round(owner.awayAt - performance.now()), 0)
  return { ms: Math.min(ms, QUIET_MAX_MS) }
}

/** Follows the reminders until the returned function runs. */
export function startReminderAlerts(
  shell: Pick<ShellApi, "notify" | "readOwner">,
): () => void {
  const machine = machineId()
  /** The alerts that showed. The storage can be blocked, so also here. */
  let shown = (recall<Shown[]>(SHOWN) ?? []).map(
    ({ waits: wait, ...one }): Shown => ({
      ...one,
      waits: wait && { ...wait, since: 0 },
    }),
  )

  /** The waits for an input of the owner, by run, with the stop of each. */
  const waits = new Map<string, () => void>()

  function keep(one: Shown): void {
    shown = [...shown.filter(({ run }) => run !== one.run), one].slice(-KEPT)
    remember(SHOWN, shown)
  }

  /** Tells the runner of the next input of the owner, or that they are away. */
  function follows(send: Send, { run, waits: wait }: Shown): void {
    if (wait === undefined || waits.has(run)) return
    let state: "seen" | "away" | null = null
    let saying = false
    const end = () => {
      waits.get(run)?.()
      waits.delete(run)
      keep({ run, front: state !== "away" })
    }
    const stop = followOwner(shell, (owner) => {
      state ??=
        owner === null ? "away" : owner.inputAt >= wait.since ? "seen" : null
      if (state === null || saying) return
      saying = true
      say(send, run, { state, machine })
        .then(end)
        .catch((error: unknown) => {
          // The runner restarts, say. It hears it at the next answer.
          saying = false
          const over = performance.now() - wait.since > QUIET_MAX_MS
          if (over || error instanceof Refused) end()
        })
    })
    waits.set(run, stop)
  }

  async function take(
    source: string,
    send: Send,
    reminder: ReminderAlert,
  ): Promise<void> {
    const since = performance.now()
    const report = (body: AlertReport) => say(send, reminder.run, body)
    // It showed, and the runner did not hear of it. The owner can have come
    // back since, so what counts is where they were then.
    const before = shown.find((one) => one.run === reminder.run)
    if (before !== undefined) {
      const { front, waits: wait } = before
      const quiet =
        front && wait !== undefined
          ? quietOf(await askOwner(shell), wait.since)
          : undefined
      await report({ state: "shown", machine, front, quiet })
      return
    }
    if (!(await report({ state: "claim", machine })).show) return
    const { automation, run, thread, title, body } = reminder
    const [owner, showed] = await Promise.all([
      ownerInFront(shell),
      shell
        .notify({
          title,
          line: body,
          run,
          ...(thread === null ? { automation } : { thread }),
        })
        .catch(() => false),
    ])
    if (!showed) {
      await report({ state: "failed", machine })
      return
    }
    const front = owner !== null
    const quiet = front ? quietOf(owner, since) : undefined
    const one: Shown = {
      run,
      front,
      waits: quiet && { since, source },
    }
    keep(one)
    try {
      await report({ state: "shown", machine, front, quiet })
    } finally {
      follows(send, one)
    }
  }

  const follow = (source: string, send: Send) => {
    for (const one of shown) {
      if (one.waits?.source === source) follows(send, one)
    }
    return followLive({
      fetch: (input, init) => send(input.slice(FAKE_BASE.length), init),
      url: `${FAKE_BASE}/v1/alerts/events?machine=${machine}`,
      onFrame: (name, data) => {
        if (name !== REMINDER_EVENT) return
        // A failure is no answer, and the runner gives the reminder again.
        Promise.resolve()
          .then(() =>
            take(source, send, reminderAlertSchema.parse(JSON.parse(data))),
          )
          .catch((error: unknown) => {
            console.warn(`[reminders] no alert: ${String(error)}`)
          })
      },
    })
  }

  /** The runners that the window follows now, by their base. */
  const following = new Map<string, () => void>()
  const sync = () => {
    const wanted = new Map<string, () => () => void>()
    if (windowSettings().alertNeedsYou) {
      wanted.set("", () => follow("", runnerRequest(toBridge)))
      for (const { origin, fetch } of otherMachines.open()) {
        wanted.set(origin, () =>
          follow(origin, runnerRequest(sendTo(origin, fetch))),
        )
      }
    }
    for (const [key, stop] of following) {
      if (wanted.has(key)) continue
      stop()
      following.delete(key)
    }
    for (const [key, start] of wanted) {
      if (!following.has(key)) following.set(key, start())
    }
  }
  const stops = [otherMachines.subscribe(sync), followWindowSettings(sync)]
  sync()
  return () => {
    for (const stop of [...stops, ...following.values(), ...waits.values()])
      stop()
  }
}
