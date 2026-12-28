// The settings of automations (automations spec 5.10): the limits, the
// defaults of a new automation, and the default mode of the owner for each
// provider. One row holds what the owner changed.

import {
  defaultModeOf,
  rankedProviders,
  type AutomationResult,
  type AutomationSettings,
  type AutomationSettingsPatch,
} from "@jrnxf/tiller/chat/protocol"

import {
  defaultLimits,
  type AutomationLimits,
} from "../../shared/automations/limits"
import { run, type Db } from "./pool"
import { automationSettings } from "./schema"
import { inTransaction, ormOf } from "./transaction"

type Row = typeof automationSettings.$inferSelect

function toSettings(row: Row | undefined): AutomationSettings {
  return {
    limits: {
      minGapMs: row?.minGapMs ?? defaultLimits.minGapMs,
      runsPerDay: row?.runsPerDay ?? defaultLimits.runsPerDay,
      active: row?.active ?? defaultLimits.active,
    },
    defaults: {
      // The CHECK of the table holds the text to its type.
      result: (row?.result as AutomationResult | null) ?? "fresh_session",
      quiet: row?.quiet ?? true,
    },
    modes: {
      ...Object.fromEntries(
        rankedProviders.map((provider) => [provider, defaultModeOf(provider)]),
      ),
      ...(row?.modes as Record<string, string> | undefined),
    },
  }
}

/** The settings of the owner, with the default of each one not set. */
export async function readAutomationSettings(
  db: Pick<Db, "orm">,
): Promise<AutomationSettings> {
  const [row] = await run(db.orm.select().from(automationSettings))
  return toSettings(row)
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
    const modes = new Map(
      Object.entries((before?.modes ?? {}) as Record<string, string>),
    )
    for (const [provider, mode] of Object.entries(patch.modes ?? {})) {
      if (mode === null) modes.delete(provider)
      else modes.set(provider, mode)
    }
    const [row] = await run(
      tx
        .update(automationSettings)
        .set({
          ...patch.limits,
          ...patch.defaults,
          modes: Object.fromEntries(modes),
        })
        .returning(),
    )
    return toSettings(row)
  })
}
