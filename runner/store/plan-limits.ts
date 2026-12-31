// The last plan limits of each provider (more drivers spec 5.8), so they are
// there after a restart of the runner. runner/limits owns the rules.
import { planLimitWindowSchema } from "@jrnxf/tiller/chat/protocol"
import { eq } from "drizzle-orm"
import { z } from "zod"

import { run } from "./run"
import { planLimits } from "./schema"

import type { PlanLimitWindow } from "@jrnxf/tiller/chat/protocol"
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/** A window with the time of its reading, in Unix seconds. */
export type ReadWindow = PlanLimitWindow & { at: number }

const readWindows = z.array(planLimitWindowSchema.extend({ at: z.number() }))

/** The windows of a row, or null when the row is damaged. */
function windowsOf(text: string): ReadWindow[] | null {
  try {
    return readWindows.parse(JSON.parse(text))
  } catch {
    return null
  }
}

export type PlanLimitRows = {
  /** Each row that can be read. A damaged one costs only its own numbers, and
   * it goes, so the next start does not find it again. */
  list(): {
    provider: string
    /** The key of the account of the windows, when the agent named it. */
    account: string | undefined
    windows: ReadWindow[]
  }[]
  /** Replaces the windows of a provider. With no window, its row goes. */
  save(
    provider: string,
    account: string | undefined,
    windows: readonly ReadWindow[],
  ): void
}

export function planLimitRows(orm: BunSQLiteDatabase): PlanLimitRows {
  const remove = (provider: string) =>
    run(() =>
      orm.delete(planLimits).where(eq(planLimits.provider, provider)).run(),
    )

  return {
    list: () =>
      run(() => orm.select().from(planLimits).all()).flatMap((row) => {
        const windows = windowsOf(row.windows)
        if (windows === null) {
          // The error can hold a part of the row, so the log does not.
          console.error(
            "A row of the plan limits is damaged. The runner starts without it.",
          )
          try {
            remove(row.provider)
          } catch {
            // A full disk must not stop the start. The row stays until then.
          }
          return []
        }
        return [
          {
            provider: row.provider,
            account: row.account ?? undefined,
            windows,
          },
        ]
      }),

    save(provider, account, windows) {
      if (windows.length === 0) {
        remove(provider)
        return
      }
      const row = {
        account: account ?? null,
        windows: JSON.stringify(windows),
      }
      run(() =>
        orm
          .insert(planLimits)
          .values({ provider, ...row })
          .onConflictDoUpdate({ target: planLimits.provider, set: row })
          .run(),
      )
    },
  }
}
