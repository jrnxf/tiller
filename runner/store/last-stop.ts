// The last normal stop of the runner (runner spec 5.5). The runner writes the
// end of a cut turn at its next start, so without this value the end does not
// know how long the turn worked.
import { eq } from "drizzle-orm"

import { run } from "./run"
import { runner } from "./schema"

import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/** One run of the runner that ended with a normal stop, in ms. */
export type StoppedRun = { startedAt: number; stoppedAt: number }

export type LastStop = {
  /** Keeps the start and the stop of this run, for the next start. */
  set(stop: StoppedRun): void
  /**
   * The run that `set` kept, or null after a crash. It takes the value out,
   * so one start only gets it.
   */
  take(): StoppedRun | null
}

export function lastStopRow(orm: BunSQLiteDatabase): LastStop {
  return {
    set({ startedAt, stoppedAt }) {
      run(() =>
        orm
          .update(runner)
          .set({ runStartedAt: startedAt, stoppedAt })
          .where(eq(runner.key, 1))
          .run(),
      )
    },
    take: () =>
      orm.transaction(
        (tx) => {
          const row = run(() =>
            tx
              .select({
                startedAt: runner.runStartedAt,
                stoppedAt: runner.stoppedAt,
              })
              .from(runner)
              .where(eq(runner.key, 1))
              .get(),
          )
          if (!row || row.startedAt === null || row.stoppedAt === null) {
            return null
          }
          run(() =>
            tx
              .update(runner)
              .set({ runStartedAt: null, stoppedAt: null })
              .where(eq(runner.key, 1))
              .run(),
          )
          return { startedAt: row.startedAt, stoppedAt: row.stoppedAt }
        },
        { behavior: "immediate" },
      ),
  }
}
