// The end of the commands that a stopped turn of Codex left running.
//
// `turn/interrupt` ends the turn and leaves its commands on, on purpose:
// Codex keeps each one as a "background terminal" (measured on Codex CLI
// 0.167.1 and 0.172.0). `thread/backgroundTerminals/terminate` ends one, with
// SIGKILL to the process group of its shell. A child that made a group of its
// own (`setsid`) runs on, so the runner ends that one itself. Codex gives no
// process id for a terminal (`osPid` is null), so the process tree tells which
// processes were under the shells that ended.

import { processTable, sameStart, type Row } from "../claude/process"

const lookMs = 50

/** The rows under the processes `roots`, at any depth, without the roots. */
function under(rows: readonly Row[], roots: ReadonlySet<number>): Row[] {
  const found = new Set(roots)
  const result: Row[] = []
  let grew = true
  while (grew) {
    grew = false
    for (const row of rows) {
      if (found.has(row.pid) || !found.has(row.ppid)) continue
      found.add(row.pid)
      result.push(row)
      grew = true
    }
  }
  return result
}

/**
 * Ends commands of the Codex process `pid`, and resolves when their processes
 * are gone. `terminate` tells Codex to end them, and gives how many it ended.
 * It touches only processes that were under `pid` before. `over` ends the
 * wait: the caller then takes another way.
 */
export async function endCommands(
  pid: number,
  terminate: () => Promise<number>,
  over: () => boolean,
): Promise<void> {
  const before = under(await processTable(), new Set([pid]))
  const ended = await terminate()
  // Codex from npm is a script that starts the real Codex in its own group.
  // Each command has a group of its own.
  const codex = new Set([
    pid,
    ...before.filter((row) => row.pgid === pid).map((row) => row.pid),
  ])
  const shells = before.filter(
    (row) => codex.has(row.ppid) && !codex.has(row.pid),
  )
  while (!over()) {
    const now = new Map((await processTable()).map((row) => [row.pid, row]))
    const runs = (row: Row) => {
      const same = now.get(row.pid)
      return same !== undefined && sameStart(same.startedAt, row.startedAt)
    }
    const gone = shells.filter((row) => !runs(row)).map((row) => row.pid)
    const left = under(before, new Set(gone)).filter(runs)
    if (gone.length >= ended && left.length === 0) return
    for (const row of left) {
      try {
        process.kill(row.pid, "SIGKILL")
      } catch {
        // It ended already.
      }
    }
    await Bun.sleep(lookMs)
  }
}
