// The act of an automation that runs an agent (automations spec 5.4). It
// works in the transaction of its fire, and puts each command in the mailbox
// with `storeFromServiceIn` of platform/hub/mailbox.ts. The run tracker
// (./track.ts) finds what became of it.

import {
  type AutomationFrom,
  type Command,
  RUNNER_FEATURES,
  type ThreadSummary,
  type TurnOptions,
} from "@jrnxf/tiller/chat/protocol"
import { randomUUID } from "node:crypto"

import { firstMessageOf } from "../../shared/automations/first-message"
import { AutomationError } from "../../shared/automations/limits"
import { checkAutomationMode } from "../../shared/automations/modes"
import { readRunnerIn, unarchiveIdOf } from "../db/automation-runs"
import { readAutomationSettings } from "../db/automation-settings"
import { setAutomationThreadIn } from "../db/automations"
import { readCopyRow } from "../db/copy-reads"
import { moveMailboxIn } from "../db/mailbox"
import { storeFromServiceIn } from "../hub/mailbox"

import type { AutomationRecord } from "../../shared/automations/record"
import type { Orm } from "../db/pool"
import type { AutomationAct, AutomationFire } from "../triggers/automation"

/** The columns that a run has, and a reminder does not. */
type RunTarget = {
  runner: string
  provider: string
  model: string
  mode: string
}

function targetOf(automation: AutomationRecord): RunTarget {
  const { runner, provider, model, permissionMode: mode } = automation
  // A CHECK of the table holds the four for each run.
  if (runner === null || provider === null || model === null || mode === null) {
    throw new Error(`The run ${automation.id} has no place to run in.`)
  }
  return { runner, provider, model, mode }
}

/**
 * "Check the deploy, Dec 26": the day of the due time, in its own zone. An
 * event has no zone, and the service knows none of the owner, so it is UTC.
 */
function titleOf({ automation, dueAt }: AutomationFire): string {
  const { trigger } = automation
  const day = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: trigger.kind === "time" ? trigger.rule.timeZone : "UTC",
  }).format(dueAt)
  return `${automation.name}, ${day}`
}

/**
 * The summary of the thread that the run goes on in, or null when the run
 * makes a new one: the automation has none yet, or it is gone, or it cannot
 * take the run, because the owner chose another Mac or provider since.
 */
async function goesOnIn(
  tx: Orm,
  automation: AutomationRecord,
  target: RunTarget,
): Promise<ThreadSummary | null> {
  if (automation.result === "new_thread" || automation.thread === null) {
    return null
  }
  const row = await readCopyRow({ orm: tx }, automation.thread)
  if (row === null || row.copy.goneAt !== null) return null
  const summary = row.copy.summary as ThreadSummary
  return row.copy.runnerId === target.runner &&
    summary.provider === target.provider
    ? summary
    : null
}

export const actRun: AutomationAct = async (tx, fire) => {
  const { automation, run, now, events } = fire
  const target = targetOf(automation)
  const { runner, provider, model, mode } = target
  // The default mode of the owner can be narrower than at the save.
  try {
    const settings = await readAutomationSettings({ orm: tx })
    checkAutomationMode({ provider, mode }, settings)
  } catch (error) {
    if (!(error instanceof AutomationError)) throw error
    return { kind: "refused", code: error.code, message: error.message }
  }

  const host = await readRunnerIn(tx, runner)
  // An older runner has no `quiet` tool to serve. Its runs all have news.
  const quiet =
    automation.quiet === true &&
    host?.features.includes(RUNNER_FEATURES.automationQuiet) === true
  const from: AutomationFrom = {
    kind: "automation",
    automation: automation.id,
    name: automation.name,
    run,
    ...(quiet ? { quiet } : {}),
  }
  const send = (command: Command) =>
    storeFromServiceIn(tx, { command, runner, from, at: now.getTime() })
  const message = {
    id: randomUUID(),
    text: firstMessageOf(automation, { events, quiet }),
  }
  const options: TurnOptions = {
    model,
    ...(automation.effort === null ? {} : { effort: automation.effort }),
    permissionMode: mode,
  }

  const summary = await goesOnIn(tx, automation, target)
  if (summary === null) {
    const thread = randomUUID()
    const stored = await send({
      type: "thread.create",
      id: run,
      thread,
      runner,
      place: automation.place ?? {},
      provider,
      ...options,
      model,
      title: titleOf(fire),
      message,
    })
    if (stored.kind === "refused") return { ...stored, ...stored.reason }
    if (automation.result !== "new_thread") {
      await setAutomationThreadIn(tx, automation.id, thread)
    }
    return { kind: "sent", command: run, thread }
  }

  // An older runner drops the two fields in silence. The turn would then see
  // the runs before it, or run in the mode of the thread, which can be wider
  // than the mode of the automation.
  const thread = summary.id
  if (host?.features.includes(RUNNER_FEATURES.turnSetup) !== true) {
    return {
      kind: "refused",
      code: "runner_too_old",
      message: `${host?.name ?? "This Mac"} has an older tiller, which cannot run an automation in a thread that exists. Update tiller on it.`,
    }
  }
  // The owner asked for the result, so the thread comes back to the list. It
  // goes first: it also makes a removed worktree again.
  const unarchive = unarchiveIdOf(run)
  if (summary.archived) {
    const stored = await send({
      type: "thread.update",
      id: unarchive,
      thread,
      archived: false,
    })
    if (stored.kind === "refused") return { ...stored, ...stored.reason }
  }
  const stored = await send({
    type: "message.send",
    id: run,
    thread,
    draft: message,
    how: "auto",
    options,
    ...(automation.result === "fresh_session" ? { session: "fresh" } : {}),
  })
  if (stored.kind === "refused") {
    if (summary.archived) {
      await moveMailboxIn(tx, { type: "take_back", command: unarchive })
    }
    return { ...stored, ...stored.reason }
  }
  return { kind: "sent", command: run, thread }
}
