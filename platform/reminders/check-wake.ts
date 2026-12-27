// The rules of a wake that need its agent (reminders spec 4.1 and 4.4). They
// go with the agents in code. The other rules are in check.ts.

import { reminderTriggerOf, type Agent, type Json } from "../define"
import { repositoryPattern } from "../repo/name"
import { ReminderError, type CheckWake } from "./check"

/** The check of a wake, for `checkReminder`. */
export function wakeCheckOf(
  getAgent: (id: string) => Agent | undefined,
): CheckWake {
  return ({ agentId, input, repository }) => {
    const agent = getAgent(agentId)
    return {
      input: checkWakeInput(agentId, agent, input),
      repository: checkWakeRepository(agentId, agent, repository),
    }
  }
}

/**
 * Checks that `agent` takes a wake with this input, and returns the input to
 * store. `agent` is undefined when the registry has no agent `agentId`. The
 * fire task calls it again at the fire time, as a deploy can change the agent
 * between the two times (owner decision 8).
 */
export function checkWakeInput(
  agentId: string,
  agent: Agent | undefined,
  /** Undefined when the wake has no input. */
  input: Json | undefined,
): Json | null {
  if (agent === undefined) {
    throw new ReminderError(`The agent "${agentId}" does not exist.`)
  }
  const trigger = reminderTriggerOf(agent.triggers)
  if (trigger === undefined) {
    throw new ReminderError(
      `The agent "${agentId}" takes no wake: it has no reminder() trigger.`,
    )
  }
  if (trigger.input === undefined) {
    if (input !== undefined && input !== null) {
      throw new ReminderError(
        `The agent "${agentId}" takes no input for a wake. Leave the input out.`,
      )
    }
    return null
  }
  // A wake with no input passes undefined, so an optional schema takes it.
  // The store keeps the input as given, not the parsed output: the fire task
  // checks it again, and a transform of the schema need not take its own
  // output.
  const result = trigger.input.safeParse(input)
  if (!result.success) {
    const problems = result.error.issues
      .slice(0, 3)
      .map((issue) =>
        issue.path.length === 0
          ? issue.message
          : `${issue.path.join(".")}: ${issue.message}`,
      )
      .join("; ")
    throw new ReminderError(
      `The input does not fit the reminder() trigger of "${agentId}": ${problems}.`,
    )
  }
  return input ?? null
}

/**
 * Checks that a wake of `agent` names the right repository, and returns the
 * one to store (M4 6.15). An agent with no fixed repository needs one. An
 * agent with a fixed repository takes none, or that same one, and stores
 * none, so a deploy that moves it moves the wake too. An agent with no
 * workspace takes none. The fire task calls it again at the fire time, as
 * a deploy can change the agent between the two times. Each message is one
 * sentence: the fire task stores it as the reason of a failed wake.
 */
export function checkWakeRepository(
  agentId: string,
  agent: Agent | undefined,
  /** Undefined when the wake names no repository. */
  repository: string | undefined,
): string | null {
  if (agent === undefined) {
    throw new ReminderError(`The agent "${agentId}" does not exist.`)
  }
  const { workspace } = agent
  if (workspace === undefined) {
    if (repository === undefined) return null
    throw new ReminderError(
      `The agent "${agentId}" has no workspace, so a wake of it takes no repository.`,
    )
  }
  if (workspace.repository !== undefined) {
    if (repository === undefined || repository === workspace.repository) {
      return null
    }
    throw new ReminderError(
      `The agent "${agentId}" works only on ${workspace.repository}, so a wake of it cannot name ${repository}.`,
    )
  }
  if (repository === undefined) {
    throw new ReminderError(
      `The agent "${agentId}" has no fixed repository, so a wake of it must name one, as "owner/name".`,
    )
  }
  if (!repositoryPattern.test(repository)) {
    throw new ReminderError(
      `The repository "${repository}" is not in the form "owner/name".`,
    )
  }
  return repository
}
