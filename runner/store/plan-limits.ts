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
  list(): { provider: string; windows: ReadWindow[] }[]
  /** Replaces the windows of a provider. With no window, its row goes. */
  save(provider: string, windows: readonly ReadWindow[]): void
}

export function planLimitRows(orm: BunSQLiteDatabase): PlanLimitRows {
  return {
    list: () =>
      run(() => orm.select().from(planLimits).all()).map((row) => ({
        provider: row.provider,
        windows: JSON.parse(row.windows) as ReadWindow[],
      })),

    save(provider, windows) {
      if (windows.length === 0) {
        run(() =>
          orm.delete(planLimits).where(eq(planLimits.provider, provider)).run(),
        )
        return
      }
      const text = JSON.stringify(windows)
      run(() =>
        orm
          .insert(planLimits)
          .values({ provider, windows: text })
          .onConflictDoUpdate({
            target: planLimits.provider,
            set: { windows: text },
          })
          .run(),
      )
    },
  }
}
