// What the log of a thread says of the run of an automation (automations spec
// 5.4): the message of its command, and the entries of its turns that say how
// the work went.
import { and, asc, desc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm"

import { run } from "./run"
import { entries } from "./schema"

import type { Entry } from "@jrnxf/tiller/chat/protocol"
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

export type RunLogReads = {
  /** The turn that the message of a command is in, and its time, or null. */
  message(thread: string, command: string): { turn: string; at: number } | null
  /**
   * The entries of a turn that say how it ended, what it asked the owner and
   * which notes it left, in order.
   */
  turn(thread: string, turn: string): Entry[]
  /** The turn that goes on with a cut turn after the entry `after`, or null. */
  resumed(thread: string, after: number): string | null
}

// The body of an entry is JSON text, and the type of its event is in it.
const type = sql<string>`json_extract(${entries.body}, '$.event.type')`

const FACTS = [
  "approval",
  "approval.update",
  "automation.note",
  "automation.quiet",
  "question",
  "question.update",
  "rate_limit.sample",
  "result",
  "run.cancel",
  "run.start",
  "steer",
  "user.message",
]

export function runLogReads(orm: BunSQLiteDatabase): RunLogReads {
  return {
    message(thread, command) {
      const row = run(() =>
        orm
          .select({ body: entries.body, turn: entries.turn })
          .from(entries)
          .where(
            and(
              eq(entries.thread, thread),
              isNotNull(entries.turn),
              eq(type, "user.message"),
              eq(
                sql`json_extract(${entries.body}, '$.event.command')`,
                command,
              ),
            ),
          )
          .orderBy(desc(entries.seq))
          .limit(1)
          .get(),
      )
      if (row === undefined || row.turn === null) return null
      const { at } = JSON.parse(row.body) as Entry
      return { turn: row.turn, at }
    },

    turn: (thread, turn) =>
      run(() =>
        orm
          .select({ body: entries.body })
          .from(entries)
          .where(
            and(
              eq(entries.thread, thread),
              eq(entries.turn, turn),
              inArray(type, FACTS),
            ),
          )
          .orderBy(asc(entries.seq))
          .all(),
      ).map(({ body }) => JSON.parse(body) as Entry),

    resumed(thread, after) {
      const row = run(() =>
        orm
          .select({ turn: entries.turn })
          .from(entries)
          .where(
            and(
              eq(entries.thread, thread),
              gt(entries.seq, after),
              eq(type, "run.start"),
              sql`json_extract(${entries.body}, '$.event.resumed') = true`,
            ),
          )
          .orderBy(asc(entries.seq))
          .limit(1)
          .get(),
      )
      return row?.turn ?? null
    },
  }
}
