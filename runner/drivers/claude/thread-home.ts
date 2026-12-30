import {
  HOME_FILES_MAX,
  type ThreadHome,
  type ThreadHomeAnswer,
  type ThreadPlace,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
// The own folder of a Claude thread with no folder (runner issue 29, case
// 2). Such a thread runs in an empty folder of its own, inside the sandbox
// of Claude Code, and its agent writes only in that folder. The folder is
// `<parent of the data folder>/homes/<thread>`: in the data folder, the
// deny rule of runner spec 5.9 would block each write of the agent.
//
// The runner makes and removes the folder itself. So, as for
// the copies of runner spec 5.9, it follows no link that it did not make: a
// link or a file in place of a folder stops the start, and a remove takes
// such an entry away, never what a link names.
import { chmodSync, lstatSync, mkdirSync, realpathSync } from "node:fs"
import { lstat, opendir, realpath, rm } from "node:fs/promises"
import { dirname, join } from "node:path"

/** The folder of the own folders of the threads, beside the data folder. */
export const HOMES_FOLDER = "homes"

// The thread names a folder: only a uuid does (protocol, `thread`).
const THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The own folder of a thread, for the real path of the data folder. */
export function threadHomeOf(dataFolder: string, thread: string): string {
  if (!THREAD.test(thread)) throw new Error(`"${thread}" is not a thread id.`)
  return join(dirname(dataFolder), HOMES_FOLDER, thread)
}

/**
 * Where the Claude driver runs a thread of `place`. A thread with no folder
 * runs in its own folder (runner spec 5.11). A worktree runs in its own
 * folder, and takes its project settings, hooks and `.mcp.json` from its
 * main checkout (runner spec 5.12, spec section 2).
 */
export function claudePlace(
  place: ThreadPlace,
  dataFolder: string,
  thread: string,
): {
  cwd: string
  folderless: boolean
  folder?: string
  projectConfigRoot?: string
} {
  if (place.folder === undefined) {
    return { cwd: threadHomeOf(dataFolder, thread), folderless: true }
  }
  return {
    cwd: place.folder,
    folderless: false,
    folder: place.folder,
    ...(place.worktree === undefined
      ? {}
      : { projectConfigRoot: place.worktree.main }),
  }
}

/** The runner cannot make the own folder of a thread, or it is not its own. */
export class ThreadHomeRefused extends Error {
  constructor(path: string, cause: string) {
    super(
      `The folder ${path} of a thread with no folder ${cause}. Remove it, and start the thread again.`,
    )
    this.name = "ThreadHomeRefused"
  }
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code
}

/**
 * Makes the own folder of a thread, mode 0700, and gives its path. It
 * throws `ThreadHomeRefused` when the folder, or `homes` above it, is a
 * link, is not a folder, belongs to another user, or has another real path.
 * A folder that is there already stays, with what the agent left in it, so
 * a resume finds its files.
 */
export function makeThreadHome(dataFolder: string, thread: string): string {
  const home = threadHomeOf(dataFolder, thread)
  const uid = process.getuid?.()
  for (const path of [dirname(home), home]) {
    try {
      // No `recursive`: the parent of the data folder is there, and a link
      // at the path itself gives EEXIST, not a folder in its target.
      mkdirSync(path, { mode: 0o700 })
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error
    }
    const stat = lstatSync(path)
    if (!stat.isDirectory())
      throw new ThreadHomeRefused(path, "is a link or a file, not a folder")
    if (uid !== undefined && stat.uid !== uid) {
      throw new ThreadHomeRefused(path, "belongs to another user")
    }
    if ((stat.mode & 0o777) !== 0o700) chmodSync(path, 0o700)
  }
  // A link above `homes` makes it a folder somewhere else.
  const expected = join(realpathSync(dirname(dataFolder)), HOMES_FOLDER, thread)
  if (realpathSync(home) !== expected) {
    throw new ThreadHomeRefused(home, `has the real path ${realpathSync(home)}`)
  }
  return home
}

/**
 * The own folder of a thread and its count of files (no-folder threads spec
 * 4.3), or null when the thread has none. It changes nothing and goes into
 * no link: a link in place of the folder, or of `homes` above it, gives null,
 * and a link inside the folder is no file. A folder below that the runner
 * cannot read counts as empty.
 */
export async function readThreadHome(
  dataFolder: string,
  thread: string,
  max = HOME_FILES_MAX,
): Promise<ThreadHome | null> {
  if (!THREAD.test(thread)) return null
  const path = threadHomeOf(dataFolder, thread)
  try {
    for (const one of [dirname(path), path]) {
      if (!(await lstat(one)).isDirectory()) return null
    }
    const parent = await realpath(dirname(dataFolder))
    if ((await realpath(path)) !== join(parent, HOMES_FOLDER, thread)) {
      return null
    }
  } catch (error) {
    const code = codeOf(error)
    if (code === "ENOENT" || code === "ENOTDIR") return null
    throw error
  }
  let files = 0
  const folders = [path]
  for (let next = folders.pop(); next !== undefined; next = folders.pop()) {
    try {
      // The type of an entry is its own, never the type of a link's target.
      for await (const entry of await opendir(next)) {
        if (entry.isDirectory()) folders.push(join(next, entry.name))
        else if (entry.isFile()) {
          if (files === max) return { path, files, more: true }
          files += 1
        }
      }
    } catch {
      // The agent removed it since, or took the read right away.
    }
  }
  return { path, files }
}

/** The answer of `GET /v1/threads/:thread/home`. */
export async function threadHomeAnswer(
  dataFolder: string,
  summary: Pick<ThreadSummary, "id" | "place"> | null,
): Promise<ThreadHomeAnswer> {
  if (summary === null || summary.place.folder !== undefined) {
    return { home: null }
  }
  return { home: await readThreadHome(dataFolder, summary.id) }
}

/**
 * Removes the own folder of a deleted thread, with each entry in it. A link
 * or a file in its place goes as the entry alone, never what a link names,
 * and a folder at another real path stays. A thread with a folder has none,
 * and a thread id that is not a uuid names none.
 */
export async function removeThreadHome(
  dataFolder: string,
  thread: string,
): Promise<void> {
  if (!THREAD.test(thread)) return
  const home = threadHomeOf(dataFolder, thread)
  // A link or a file at `homes` leads elsewhere: the runner removes nothing
  // through it.
  try {
    if (!(await lstat(dirname(home))).isDirectory()) return
  } catch (error) {
    const code = codeOf(error)
    if (code === "ENOENT" || code === "ENOTDIR") return
    throw error
  }
  let isFolder: boolean
  try {
    isFolder = (await lstat(home)).isDirectory()
  } catch (error) {
    const code = codeOf(error)
    if (code === "ENOENT" || code === "ENOTDIR") return
    throw error
  }
  // `rm` with no `recursive` takes a link away, never what it names.
  if (!isFolder) return rm(home, { force: true })
  const expected = join(
    await realpath(dirname(dataFolder)),
    HOMES_FOLDER,
    thread,
  )
  if ((await realpath(home)) !== expected) return
  // `rm` removes a link inside the folder, never what it names.
  await rm(home, { recursive: true, force: true, maxRetries: 3 })
}
