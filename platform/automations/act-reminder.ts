// The act of a reminder (automations spec 5.6). No model runs. It works in
// the transaction of its fire: it puts the line of the thread in the mailbox
// of the runner, and it gives the push, which goes out after the commit.
//
// The push is the reminder. So nothing about the line stops it: a runner
// that is away or removed, a full mailbox, or an error of the store.

import { automationUrl } from "../../shared/automations/push"
import { reminderLine, reminderPush } from "../../shared/automations/reminder"
import { readCopyRow } from "../db/copy-reads"
import { inSavepoint } from "../db/transaction"
import { storeFromServiceIn } from "../hub/mailbox"
import { threadUrl } from "../notify/urls"

import type { AutomationRecord } from "../../shared/automations/record"
import type { Orm } from "../db/pool"
import type { AutomationAct, AutomationFire } from "../triggers/automation"

export const actReminder: AutomationAct = async (tx, fire, log) => {
  const { automation, dueAt, now, events } = fire
  const thread = await threadOf(tx, automation)
  const stored = thread !== null && (await storeLine(tx, fire, thread, log))
  return {
    kind: "done",
    ...(stored ? { thread: thread.id } : {}),
    push: reminderPush({
      name: automation.name,
      prompt: automation.prompt,
      events,
      dueAt,
      now,
      url:
        thread === null ? automationUrl(automation.id) : threadUrl(thread.id),
    }),
  }
}

type LineThread = { id: string; runner: string }

/** The thread that gets the line. Null for none, or one that was deleted. */
async function threadOf(
  tx: Orm,
  { thread, runner }: AutomationRecord,
): Promise<LineThread | null> {
  if (thread === null || runner === null) return null
  const row = await readCopyRow({ orm: tx }, thread)
  // A thread with no copy yet is new: its runner has it.
  return row !== null && row.copy.goneAt !== null
    ? null
    : { id: thread, runner }
}

/**
 * Puts the line in the mailbox. False when the mailbox did not take it. An
 * error of the store does not end the fire.
 */
async function storeLine(
  tx: Orm,
  fire: AutomationFire,
  { id: thread, runner }: LineThread,
  log: (message: string) => void,
): Promise<boolean> {
  const { automation, run, dueAt, now, events } = fire
  const { id, name } = automation
  const failed = (why: string) => {
    log(`The line of the reminder ${id} is not in the mailbox: ${why}`)
    return false
  }
  try {
    const stored = await inSavepoint(tx, () =>
      storeFromServiceIn(tx, {
        command: {
          id: run,
          thread,
          type: "reminder.post",
          text: reminderLine({ prompt: automation.prompt, events }),
          dueAt: dueAt.getTime(),
          automation: { id, name },
        },
        runner,
        from: { kind: "automation", automation: id, name, run },
        at: now.getTime(),
      }),
    )
    return stored.kind === "held" || failed(stored.reason.code)
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error))
  }
}
