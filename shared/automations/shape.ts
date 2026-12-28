// The shape of an automation (automations spec 5.1 and 5.14): the rules of a
// body that a schema cannot write, because they need the row of before or two
// fields at once.
import {
  type AutomationCreate,
  type AutomationPatch,
  REMINDER_TEXT_MAX,
} from "@jrnxf/tiller/chat/protocol"

import { AutomationError } from "./limits"

import type { z } from "zod"

import type { AutomationRecord } from "./record"

const invalid = (message: string) => new AutomationError("invalid", message)

/** The refusal of a body that its schema refused, with its first problem. */
export function badBody(error: z.ZodError): AutomationError {
  const issue = error.issues[0]
  const message = issue?.message ?? "check the fields"
  const field = issue?.path.length ? `field "${issue.path.join(".")}"` : "body"
  // A message of the schemas is a sentence. A message of zod is not.
  return invalid(
    message.endsWith(".") ? message : `The ${field} is not valid: ${message}.`,
  )
}

/**
 * The patch of an automation that moves to another runner or folder. The
 * thread of a run stays in the old one, so the next run starts a new thread.
 */
export function movedPatch(
  before: AutomationRecord,
  patch: AutomationPatch,
): AutomationPatch {
  const { runner, place, thread } = patch
  const moves =
    (runner !== undefined && runner !== before.runner) ||
    (place !== undefined && !Bun.deepEquals(place, before.place))
  // A form sends each field, also the thread that stays.
  const names = thread !== undefined && thread !== before.thread
  if (!moves || names || before.thread === null) return patch
  if (before.kind === "run") return { ...patch, thread: null }
  throw invalid("A reminder moves to another runner together with its thread.")
}

/**
 * Refuses a reminder whose runner does not fit. On a GitHub event it needs
 * one: nobody else reads GitHub for it, so it would never fire (event triggers
 * spec 5.8). At a time, only a thread gives it one.
 */
export function checkReminderRunner({
  trigger,
  runner,
  thread,
}: Pick<AutomationRecord, "trigger" | "runner" | "thread">): void {
  if (trigger.kind === "event" && runner === null) {
    throw invalid(
      "A reminder on a GitHub event needs a Mac that reads GitHub. Choose a Mac.",
    )
  }
  const alone = thread === null && trigger.kind === "time"
  if (alone ? runner !== null : runner === null) {
    throw invalid(
      "A reminder names a thread together with its runner, or neither.",
    )
  }
}

/**
 * Refuses a change whose row does not fit its kind (spec 5.1). A create has
 * this from its schema.
 */
export function checkShape(after: AutomationRecord): void {
  if (after.kind === "run") {
    if (after.runner === null) throw invalid("An automation needs a runner.")
    return
  }
  const { place, result, provider, model, effort, permissionMode } = after
  const ofRun = [place, result, provider, model, effort, permissionMode]
  const { quiet, dailyCap } = after
  if ([...ofRun, quiet, dailyCap].some((value) => value !== null)) {
    throw invalid(
      "A reminder runs no agent, so it takes only a name, a text, a trigger and a thread.",
    )
  }
  if (after.prompt.length > REMINDER_TEXT_MAX) {
    throw invalid(
      `The text of a reminder has at most ${REMINDER_TEXT_MAX} characters.`,
    )
  }
  checkReminderRunner(after)
}

/** The runner of a new automation, and the thread that it writes in. */
export function targetOf(body: AutomationCreate): {
  runner: string | null
  thread: string | null
} {
  if (body.kind === "run") {
    return { runner: body.runner, thread: body.thread ?? null }
  }
  const { line, runner } = body
  if (line === undefined) return { runner: runner ?? null, thread: null }
  if (runner !== undefined && runner !== line.runner) {
    throw invalid("A reminder with a thread takes the runner of that thread.")
  }
  return line
}
