// The act of a reminder (automations spec 5.6). No model runs. It works in
// the transaction of its fire: it puts the line of the thread in the mailbox
// of the runner, and it gives the push, which goes out after the commit.
//
// The push is the reminder. So nothing about the line stops it: a runner
// that is away or removed, a full mailbox, or an error of the store.

import { REMINDER_TEXT_MAX } from "@jrnxf/tiller/chat/protocol"

import { LATE_AFTER_MS, lateWords } from "../../shared/automations/late"
import { automationUrl } from "../../shared/automations/push"
import { readCopyRow } from "../db/copy-reads"
import { inSavepoint } from "../db/transaction"
import { storeFromServiceIn } from "../hub/mailbox"
import { threadUrl } from "../notify/urls"

import type { AutomationRecord } from "../../shared/automations/record"
import type { Orm } from "../db/pool"
import type { AutomationAct, AutomationFire } from "../triggers/automation"

export const actReminder: AutomationAct = async (tx, fire, log) => {
  const { automation, dueAt, now } = fire
  const thread = await threadOf(tx, automation)
  const stored = thread !== null && (await storeLine(tx, fire, thread, log))
  const late = now.getTime() - dueAt.getTime()
  const text = textOf(fire)
  return {
    kind: "done",
    ...(stored ? { thread: thread.id } : {}),
    push: {
      title: automation.name,
      body:
        late > LATE_AFTER_MS ? `${text} (late by ${lateWords(late)})` : text,
      url:
        thread === null ? automationUrl(automation.id) : threadUrl(thread.id),
    },
  }
}

/** The text of the owner, with one more line for the events. */
function textOf(
  { automation, events }: AutomationFire,
  max = Infinity,
): string {
  const { prompt } = automation
  if (events === undefined) return prompt
  const line = `\n${events.words}`
  if (prompt.length + line.length <= max) return prompt + line
  // The events are the news, so the text gives way.
  const room = Math.max(0, max - line.length - 1)
  const start = prompt.slice(0, room).replace(/[\uD800-\uDBFF]$/, "")
  return `${start}…${line}`.slice(0, max)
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
  const { automation, run, dueAt, now } = fire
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
          text: textOf(fire, REMINDER_TEXT_MAX),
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
