// The wake of a reminder (reminders spec 4.5): it starts run B, a fresh run of
// an agent in code, which passes the normal admission. The fire task
// (reminder.ts) takes it as an option.

import { lateWords } from "../automations/late"
import { markReminderFiredIn } from "../db/reminders"
import { reminderLimits } from "../reminders/check"
import { checkWakeInput, checkWakeRepository } from "../reminders/check-wake"
import { RunRejectedError, type Executor } from "../runs/executor"

import type { Registry } from "../registry"
import type { Wake } from "./reminder"

// A reason of the executor that can pass: the service stops, or GitHub did
// not answer. The queue tries the job again.
const passingRejections = new Set(["closed", "unavailable"])

export function createWake({
  registry,
  executor,
}: {
  registry: Pick<Registry, "getAgent">
  executor: Pick<Executor, "submit">
}): Wake {
  return async (reminder, { late, now, lock }) => {
    const agentId = reminder.agentId ?? ""
    if (late > reminderLimits.catchUpMs) {
      return {
        kind: "missed",
        failure: `It was due ${lateWords(late)} ago, past the catch-up window of ${lateWords(reminderLimits.catchUpMs)}.`,
      }
    }
    // A deploy can change the agent between the set and the fire (owner
    // decision 8): its input, or whether it has a fixed repository.
    const agent = registry.getAgent(agentId)
    let input
    let repository
    try {
      input = checkWakeInput(agentId, agent, reminder.input ?? undefined)
      repository = checkWakeRepository(
        agentId,
        agent,
        reminder.repository ?? undefined,
      )
    } catch (error) {
      return {
        kind: "failed",
        failure: error instanceof Error ? error.message : String(error),
      }
    }
    try {
      // At most once: the run and the mark commit in one transaction, under
      // the lock of the row. A crash before the commit stores neither, and a
      // retry after it finds the row fired.
      await executor.submit(
        {
          agentId,
          trigger: {
            kind: "reminder",
            detail: { reminderId: reminder.id, late },
          },
          ...(input === null ? {} : { input }),
          ...(repository === null ? {} : { repository }),
        },
        {
          before: lock,
          after: (client, run) =>
            markReminderFiredIn(client, reminder.id, {
              at: now,
              runId: run.id,
            }),
        },
      )
    } catch (error) {
      if (
        error instanceof RunRejectedError &&
        !passingRejections.has(error.reason)
      ) {
        return { kind: "failed", failure: error.message }
      }
      throw error
    }
    return { kind: "fired" }
  }
}
