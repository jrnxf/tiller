// What a due time of an automation does (automations spec 5.4). The act
// writes nothing: a run gives the command that starts it, and the row of the
// run keeps that command until the core took it (./clock.ts).
import { firstMessageOf } from "../../shared/automations/first-message"
import { AutomationError } from "../../shared/automations/limits"
import { checkAutomationMode } from "../../shared/automations/modes"
import { runTitle } from "../../shared/automations/run"

import type {
  AutomationFrom,
  Refusal,
  TurnOptions,
} from "@jrnxf/tiller/chat/protocol"

import type { FiredEvents } from "../../shared/automations/first-message"
import type { AutomationRecord } from "../../shared/automations/record"
import type { RunCommand } from "../store/schema"
import type { ClockStore, Work } from "./work"

/** One firing of an automation. */
export type Fire = {
  automation: AutomationRecord
  /** The id of its row in the history, and of its command. */
  run: string
  dueAt: Date
  /** What an event trigger fires on. */
  events?: FiredEvents | undefined
}

export type Acted =
  | { kind: "sends"; command: RunCommand }
  /** It cannot start. The history says why, and nothing tries it again. */
  | ({ kind: "refused" } & Refusal)

export type Act = (work: Work, fire: Fire) => Acted

export const act: Act = (work, fire) =>
  fire.automation.kind === "run" ? startRun(work, fire) : remind()

/**
 * The place of the reminders: one line in a thread and one push, with no
 * turn of a model (automations spec 5.6). They are not built yet.
 */
function remind(): Acted {
  return {
    kind: "refused",
    code: "not_built",
    message: "This version of tiller cannot send a reminder yet.",
  }
}

/**
 * The thread that the next run goes on in, or null when the run makes a new
 * one: the automation has none yet, or it is gone, or it cannot take the run,
 * because the owner chose another provider since.
 */
export function goesOnIn(
  store: Pick<ClockStore, "thread">,
  { result, thread, provider }: AutomationRecord,
): string | null {
  if (result === "new_thread" || thread === null) return null
  return store.thread(thread)?.provider === provider ? thread : null
}

function startRun(work: Work, { automation, run, dueAt, events }: Fire): Acted {
  const { provider, model, permissionMode: mode } = automation
  // A CHECK of the table holds the three for each run.
  if (provider === null || model === null || mode === null) {
    throw new Error(`The run ${run} has no agent to start.`)
  }
  // The default mode of the owner can be narrower than at the save.
  try {
    checkAutomationMode({ provider, mode }, work.store.automations.settings())
  } catch (error) {
    if (!(error instanceof AutomationError)) throw error
    return { kind: "refused", code: error.code, message: error.message }
  }

  const quiet = automation.quiet === true
  const from: AutomationFrom = {
    kind: "automation",
    automation: automation.id,
    name: automation.name,
    run,
    ...(quiet ? { quiet } : {}),
  }
  const message = {
    id: crypto.randomUUID(),
    text: firstMessageOf(automation, { events, quiet }),
  }
  const options: TurnOptions = {
    model,
    ...(automation.effort === null ? {} : { effort: automation.effort }),
    permissionMode: mode,
  }

  const thread = goesOnIn(work.store, automation)
  if (thread === null) {
    return {
      kind: "sends",
      command: {
        type: "thread.create",
        id: run,
        thread: crypto.randomUUID(),
        runner: work.runner,
        place: automation.place ?? {},
        provider,
        ...options,
        model,
        title: runTitle(automation, dueAt),
        message,
        from,
      },
    }
  }
  return {
    kind: "sends",
    command: {
      type: "message.send",
      id: run,
      thread,
      draft: message,
      how: "auto",
      options,
      ...(automation.result === "fresh_session" ? { session: "fresh" } : {}),
      from,
    },
  }
}
