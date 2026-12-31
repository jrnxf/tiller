// The end of the commands that a stopped turn of Codex left running.
//
// `turn/interrupt` ends the turn and leaves its commands on, on purpose:
// Codex keeps each one as a "background terminal" (measured on Codex CLI
// 0.167.1 and 0.172.0). `thread/backgroundTerminals/terminate` ends one, with
// SIGKILL to the process group of its shell. A child that made a group of its
// own (`setsid`) runs on, so the runner ends that one itself. Codex gives no
// process id for a terminal (`osPid` is null), so the process tree tells which
// processes were under the shells that ended.
//
// A shell that ended by itself is in no tree any more, and a child that it left
// in the background can run on: Codex ends the group of such a shell only as
// it reports the end, 40 to 150ms later, and not after an interrupt. Codex
// gives each command the id of its item in `CODEX_TOOL_CALL_ID` and the id of
// its thread in `CODEX_THREAD_ID`, and a child inherits both. So the
// environment of a process proves which command started it.
//
// Two limits. A child in a session of its own can survive a stop that comes in
// about the first 150ms of its command (measured 146 to 151ms, 12 of 12). And
// macOS hides the environment of an Apple binary such as /bin/sleep, so such a
// child is not found there.

import { readdir } from "node:fs/promises"

import { systemTool } from "../../system/tools"
import { processTable, psEnv, sameStart, type Row } from "../claude/process"
import { itemKey } from "./work"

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
    end(left)
    await Bun.sleep(lookMs)
  }
}

function end(rows: readonly Row[]) {
  for (const row of rows) {
    try {
      process.kill(row.pid, "SIGKILL")
    } catch {
      // It ended already.
    }
  }
}

/** The `itemKey` of the command that a process with these variables is of. */
function commandOf(variables: readonly string[]): string {
  const value = (name: string) =>
    variables.find((one) => one.startsWith(name))?.slice(name.length) ?? ""
  return itemKey(value("CODEX_THREAD_ID="), value("CODEX_TOOL_CALL_ID="))
}

/** The processes that a command of `items` started, by their environment. */
async function markedBy(items: ReadonlySet<string>): Promise<Set<number>> {
  const found = new Set<number>()
  if (process.platform === "linux") {
    const names = (await readdir("/proc")).filter((name) => /^\d+$/.test(name))
    await Promise.all(
      names.map(async (name) => {
        // The process ended, or it is of another user.
        const text = await Bun.file(`/proc/${name}/environ`)
          .text()
          .catch(() => "")
        if (items.has(commandOf(text.split("\0")))) found.add(Number(name))
      }),
    )
    return found
  }
  const ps = Bun.spawn(
    [systemTool("ps"), "-A", "-E", "-ww", "-o", "pid=,command="],
    { stdout: "pipe", stderr: "ignore", env: psEnv() },
  )
  for (const line of (await new Response(ps.stdout).text()).split("\n")) {
    const words = line.trim().split(/\s+/)
    if (items.has(commandOf(words))) found.add(Number(words[0]))
  }
  return found
}

/**
 * Ends each process that the commands `items` left behind, and resolves when
 * they are gone. The commands themselves must have ended. It touches only a
 * process that carries the ids of one of them (`itemKey`), and the processes
 * under it.
 */
export async function endLeftovers(
  items: ReadonlySet<string>,
  over: () => boolean,
): Promise<void> {
  if (items.size === 0) return
  while (!over()) {
    const marked = await markedBy(items)
    if (marked.size === 0) return
    // The table comes after the marks, and a zombie is not in it.
    const rows = await processTable()
    const left = [
      ...rows.filter((row) => marked.has(row.pid)),
      ...under(rows, marked),
    ]
    if (left.length === 0) return
    end(left)
    await Bun.sleep(lookMs)
  }
}
