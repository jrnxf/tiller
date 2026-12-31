// The lock of a thread worktree (runner spec 5.12, "The lock"). git refuses
// to remove or move a locked worktree, and a prune skips it, so a cleanup by
// an agent or by hand does not take the folder of a thread. The reason names
// the thread, so the runner drops only the lock that it made, never one of
// the owner.
import { realpathSync } from "node:fs"
import { basename, dirname, join } from "node:path"

import { lastLine, pathBytes, readNul, run } from "./git"

/** The start of the reason of the lock of a thread: it marks our own. */
function ownMark(thread: string): string {
  return `tiller thread ${thread}: `
}

/**
 * The threads whose lock counts as our own: the thread, and each other thread
 * that works in the same worktree (a branch and its first thread). One of
 * them made the lock.
 */
export type Holders = string | readonly string[]

function isOwn(reason: string, holders: Holders): boolean {
  const threads = typeof holders === "string" ? [holders] : holders
  return threads.some((thread) => reason.startsWith(ownMark(thread)))
}

/**
 * The reason that git prints when it refuses. git adds "use 'remove -f -f'
 * to override or unlock first", so the reason says what to do instead.
 */
export function lockReason(thread: string): string {
  return `${ownMark(thread)}this folder belongs to a thread. Do not unlock or force it. Archive the thread in tiller, which keeps its changes and removes the folder. For a thread that is archived already, delete it in tiller.`
}

/**
 * The reason that git itself writes while a `worktree add` with no `--lock`
 * runs. A crash of a runner from before the lock can leave it, and nobody
 * needs it then.
 */
const CUT_ADD = "initializing"

/**
 * The lock of a worktree: none, the one of its thread with the path that git
 * knows, or another one.
 */
export type WorktreeLock =
  | { kind: "none" }
  | { kind: "own"; path: string }
  | { kind: "other"; reason: string }

/**
 * The real path of a folder that can be gone: the part that exists is
 * resolved. git lists the real path, and the root of the worktrees can be
 * behind a link. macOS gives a name back in either form of Unicode.
 */
function realPath(path: string): string {
  try {
    return realpathSync(path).normalize("NFC")
  } catch {
    const parent = dirname(path)
    return parent === path
      ? path
      : join(realPath(parent), basename(path)).normalize("NFC")
  }
}

/**
 * Reads the lock of the worktree `folder`, also when the folder is gone.
 * Null when git cannot list the worktrees. A folder that git does not know
 * has no lock.
 */
export async function readLock(
  main: string,
  folder: string,
  holders: Holders,
): Promise<WorktreeLock | null> {
  const fields = await readNul(main, ["worktree", "list", "--porcelain", "-z"])
  if (fields === null) return null
  const real = realPath(folder)
  let path = ""
  for (const field of fields) {
    const text = pathBytes(field).toString("utf8")
    if (text.startsWith("worktree ")) {
      path = text.slice("worktree ".length)
    } else if (
      (text === "locked" || text.startsWith("locked ")) &&
      realPath(path) === real
    ) {
      const reason = text.slice("locked ".length)
      return isOwn(reason, holders) || reason === CUT_ADD
        ? { kind: "own", path }
        : { kind: "other", reason }
    }
  }
  return { kind: "none" }
}

/**
 * Locks the worktree `folder` for its thread. A worktree that is locked
 * already keeps its lock and its reason. Null when it is locked, else the
 * last line of git.
 */
export async function lockWorktree(
  main: string,
  folder: string,
  thread: string,
): Promise<string | null> {
  const lock = await readLock(main, folder, thread)
  if (lock !== null && lock.kind !== "none") return null
  const reason = lockReason(thread)
  const done = await run(main, ["worktree", "lock", "--reason", reason, folder])
  return done.code === 0 ? null : lastLine(done)
}

/** Drops the lock of a holder, and no other one. */
export async function unlockWorktree(
  main: string,
  folder: string,
  holders: Holders,
): Promise<void> {
  const lock = await readLock(main, folder, holders)
  if (lock?.kind === "own") await run(main, ["worktree", "unlock", lock.path])
}
