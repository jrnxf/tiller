// The mode check at the send (automations spec 5.9). A command of an
// automation can wait up to 12h for its runner. The owner can narrow the
// default mode in that time, and the runner holds no copy of that setting. So
// the hub checks the mode again right before each send, also when it sends a
// command again after a lost line. A command that is too wide never leaves.

import {
  type Command,
  defaultModeOf,
  type Refusal,
} from "@jrnxf/tiller/chat/protocol"

import {
  AutomationError,
  type AutomationErrorCode,
} from "../../shared/automations/limits"
import { checkAutomationMode } from "../../shared/automations/modes"
import { unarchiveIdOf } from "../db/automation-runs"
import { readAutomationSettings } from "../db/automation-settings"
import { readCopyRow } from "../db/copy-reads"

import type { Db } from "../db/pool"

/** The code of each refusal of this check. No runner gives it. */
export const REFUSED_AT_SEND: AutomationErrorCode = "mode_too_wide"

/**
 * Why the hub must not send this command now, or null when it can. `waiting`
 * is each command that waits for the runner. A run can take its thread out of
 * the archive first, so that command goes only when the run goes.
 */
export async function sendRefusal(
  db: Db,
  first: Command,
  waiting: readonly Command[],
): Promise<Refusal | null> {
  const command =
    first.type === "thread.update"
      ? waiting.find(
          ({ id, thread }) =>
            thread === first.thread && unarchiveIdOf(id) === first.id,
        )
      : first
  if (command === undefined) return null
  if (command.type !== "thread.create" && command.type !== "message.send") {
    return null
  }
  if (command.from?.kind !== "automation") return null
  let provider: string | undefined
  let mode: string | undefined
  if (command.type === "thread.create") {
    provider = command.provider
    mode = command.permissionMode ?? defaultModeOf(provider)
  } else {
    // The run goes on in a thread that the hub has a copy of, and it names
    // its mode.
    const row = await readCopyRow(db, command.thread)
    const summary = row?.copy.summary as { provider?: string } | undefined
    provider = summary?.provider
    mode = command.options?.permissionMode
  }
  if (provider === undefined || mode === undefined) {
    return {
      code: REFUSED_AT_SEND,
      message: "The hub cannot tell the permission mode of this run.",
    }
  }
  try {
    const settings = await readAutomationSettings(db)
    checkAutomationMode({ provider, mode }, settings)
    return null
  } catch (error) {
    if (!(error instanceof AutomationError)) throw error
    return { code: REFUSED_AT_SEND, message: error.message }
  }
}
