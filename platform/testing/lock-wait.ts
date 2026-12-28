// Waits until a backend of the test database waits on a lock. Race tests
// use it to hold one write until the other one is known to wait.

import type { Db } from "@/platform/db/pool"

export type LockWait = {
  /** What the test waits for, for the error when the wait times out. */
  what?: string
  /** Only an advisory lock: of this key, or of any key but this one. */
  advisory?: { key: number } | { notKey: number }
  /** Not this backend, for example one that a test killed. */
  notPid?: number
  /** Ends the wait with null, for a race that the other side won. */
  signal?: AbortSignal
  /** The most the wait takes. The default stays under the 20s test timeout. */
  ms?: number
}

/**
 * The pid of a backend of this database that waits on a lock, or null when
 * `signal` stops the wait first. Only this database counts (through the
 * database name in pg_stat_activity): the test files share one server.
 */
export function waitForLockWait(
  db: Db,
  wait?: Omit<LockWait, "signal">,
): Promise<number>
export function waitForLockWait(db: Db, wait: LockWait): Promise<number | null>
export async function waitForLockWait(
  db: Db,
  {
    what = "backend that waits on a lock",
    advisory,
    notPid,
    signal,
    ms = 15_000,
  }: LockWait = {},
): Promise<number | null> {
  const where = ["NOT l.granted", "a.datname = current_database()"]
  const values: unknown[] = []
  if (advisory !== undefined) {
    where.push("l.locktype = 'advisory'")
    if ("key" in advisory) {
      values.push(advisory.key)
      where.push(`l.classid = 0 AND l.objid = $${values.length}`)
    } else {
      values.push(advisory.notKey)
      where.push(`NOT (l.classid = 0 AND l.objid = $${values.length})`)
    }
  }
  if (notPid !== undefined) {
    values.push(notPid)
    where.push(`l.pid <> $${values.length}`)
  }
  const text = `SELECT l.pid FROM pg_locks l
    JOIN pg_stat_activity a ON a.pid = l.pid
    WHERE ${where.join(" AND ")} LIMIT 1`
  const start = performance.now()
  while (signal?.aborted !== true) {
    const [row] = await db.query<{ pid: number }>(text, values)
    if (row !== undefined) return row.pid
    if (performance.now() - start > ms)
      throw new Error(`No ${what} after ${ms}ms.`)
    await Bun.sleep(10)
  }
  return null
}
