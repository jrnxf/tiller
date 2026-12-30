// The last plan limits of each provider (more drivers spec 5.8), so they are
// there after a restart of the runner. runner/limits owns the rules.
import { eq } from "drizzle-orm"

import { run } from "./run"
import { planLimits } from "./schema"

import type { PlanLimitWindow } from "@jrnxf/tiller/chat/protocol"
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/** A window with the time of its reading, in Unix seconds. */
export type ReadWindow = PlanLimitWindow & { at: number }

export type PlanLimitRows = {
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
  return {
    list: () =>
      run(() => orm.select().from(planLimits).all()).map((row) => ({
        provider: row.provider,
        account: row.account ?? undefined,
        windows: JSON.parse(row.windows) as ReadWindow[],
      })),

    save(provider, account, windows) {
      if (windows.length === 0) {
        run(() =>
          orm.delete(planLimits).where(eq(planLimits.provider, provider)).run(),
        )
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
