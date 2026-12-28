// The one way the runner runs a Drizzle query. A failed query throws a
// `DrizzleQueryError` whose message holds every parameter: the text of the
// owner's messages and of the agent's work. `run` throws the SQLite error
// in its place, so a log line never holds them.
import { DrizzleQueryError } from "drizzle-orm"

/** Runs one query of the bun-sqlite driver, which runs at once. */
export function run<T>(query: () => T): T {
  try {
    return query()
  } catch (error) {
    throw error instanceof DrizzleQueryError && error.cause
      ? error.cause
      : error
  }
}
