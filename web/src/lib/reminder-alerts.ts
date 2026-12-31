// The alert of a due reminder in the Mac app (automations spec 5.6). The
// window follows the runner of this Mac and each machine that the owner added,
// asks for each reminder before it shows it, and says what became of it. So a
// runner counts a reminder as sent only when the alert showed.
//
// With "Alert on this Mac when a thread needs you" off, the window follows no
// runner. The runner then knows that no alert can show here.
import {
  alertAnswerSchema,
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
import { recall, remember } from "@/lib/remember"
import { followWindowSettings, windowSettings } from "@/lib/window-settings"

import type { ShellApi } from "../../../desktop/contract"

const MACHINE = "reminder-alerts-machine"
const SHOWN = "reminder-alerts-shown"

/** A runner asks again for 24h. No owner has so many reminders in a day. */
const KEPT = 500

/** How long the shell has to say that the owner is here. */
const HERE_MS = 1_000

/** A run whose alert showed, and whether the owner was here then. */
type Shown = { run: string; front: boolean }

type Send = ReturnType<typeof runnerRequest>

/** The id of this computer: every window of the app reads the same one. */
function machineId(): string {
  const kept = recall<string>(MACHINE)
  if (kept !== null) return kept
  const id = crypto.randomUUID()
  remember(MACHINE, id)
  return id
}

/**
 * The owner has the window in front and is at the Mac. With no answer of the
 * shell they are not: a push too many is better than a reminder that is lost.
 */
async function ownerInFront(
  shell: Pick<ShellApi, "isOwnerHere">,
): Promise<boolean> {
  if (!document.hasFocus()) return false
  let timer: number | undefined
  const late = new Promise<boolean>((resolve) => {
    timer = window.setTimeout(() => resolve(false), HERE_MS)
  })
  try {
    return await Promise.race([shell.isOwnerHere(), late])
  } catch {
    return false
  } finally {
    window.clearTimeout(timer)
  }
}

/** Follows the reminders until the returned function runs. */
export function startReminderAlerts(
  shell: Pick<ShellApi, "notify" | "isOwnerHere">,
): () => void {
  const machine = machineId()
  /** The alerts that showed. The storage can be blocked, so also here. */
  let shown = recall<Shown[]>(SHOWN) ?? []

  async function take(send: Send, reminder: ReminderAlert): Promise<void> {
    const report = async (body: AlertReport) => {
      const response = await send(
        `/v1/alerts/${encodeURIComponent(reminder.run)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      )
      return alertAnswerSchema.parse(await response.json())
    }
    // It showed, and the runner did not hear of it. The owner can have come
    // back since, so what counts is where they were then.
    const before = shown.find((one) => one.run === reminder.run)
    if (before !== undefined) {
      await report({ state: "shown", machine, front: before.front })
      return
    }
    if (!(await report({ state: "claim", machine })).show) return
    const { automation, run, thread, title, body } = reminder
    const [front, showed] = await Promise.all([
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
    if (showed) {
      shown = [...shown, { run, front }].slice(-KEPT)
      remember(SHOWN, shown)
    }
    await report(
      showed
        ? { state: "shown", machine, front }
        : { state: "failed", machine },
    )
  }

  const follow = (send: Send) =>
    followLive({
      fetch: (input, init) => send(input.slice(FAKE_BASE.length), init),
      url: `${FAKE_BASE}/v1/alerts/events?machine=${machine}`,
      onFrame: (name, data) => {
        if (name !== REMINDER_EVENT) return
        // A failure is no answer, and the runner gives the reminder again.
        Promise.resolve()
          .then(() => take(send, reminderAlertSchema.parse(JSON.parse(data))))
          .catch((error: unknown) => {
            console.warn(`[reminders] no alert: ${String(error)}`)
          })
      },
    })

  /** The runners that the window follows now, by their base. */
  const following = new Map<string, () => void>()
  const sync = () => {
    const wanted = new Map<string, () => () => void>()
    if (windowSettings().alertNeedsYou) {
      wanted.set("", () => follow(runnerRequest(toBridge)))
      for (const { origin, fetch } of otherMachines.open()) {
        wanted.set(origin, () => follow(runnerRequest(sendTo(origin, fetch))))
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
    for (const stop of [...stops, ...following.values()]) stop()
  }
}
