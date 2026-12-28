// The settings of automations (automations spec 5.10): the limits, the
// defaults of a new automation, and the default mode of the owner for each
// provider. One row holds what the owner changed.

import { patchedModes, settingsOf } from "../../shared/automations/settings"
import { run, type Db } from "./pool"
import { automationSettings } from "./schema"
import { inTransaction, ormOf } from "./transaction"

import type {
  AutomationSettings,
  AutomationSettingsPatch,
} from "@jrnxf/tiller/chat/protocol"

import type { AutomationLimits } from "../../shared/automations/limits"
import type { ChangedSettings } from "../../shared/automations/settings"

/** The settings of the owner, with the default of each one not set. */
export async function readAutomationSettings(
  db: Pick<Db, "orm">,
): Promise<AutomationSettings> {
  const [row] = await run(db.orm.select().from(automationSettings))
  return settingsOf(row as ChangedSettings | undefined)
}

/**
 * The limits of the owner, for the `limits` option of the writes of
 * `./automations` and for the daily cap of a fire.
 */
export async function readAutomationLimits(db: Db): Promise<AutomationLimits> {
  return (await readAutomationSettings(db)).limits
}

/** Changes the settings that the patch names, and gives all of them back. */
export async function changeAutomationSettings(
  db: Db,
  patch: AutomationSettingsPatch,
): Promise<AutomationSettings> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    await run(tx.insert(automationSettings).values({}).onConflictDoNothing())
    // The lock keeps the modes of two patches at one time.
    const [before] = await run(
      tx.select().from(automationSettings).for("update"),
    )
    const modes = patchedModes(
      (before?.modes ?? {}) as Record<string, string>,
      patch.modes,
    )
    const [row] = await run(
      tx
        .update(automationSettings)
        .set({
          ...patch.limits,
          ...patch.defaults,
          modes,
        })
        .returning(),
    )
    return settingsOf(row as ChangedSettings | undefined)
  })
}
