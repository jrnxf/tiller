// The folders that the agents of the threads can write (runner spec 5.11,
// issue 29). A sandbox of a thread lets its agent write the folder of the
// thread and guards only a few entries at its top (the Codex workspace-write
// preset guards `.git`, `.codex` and `.agents`). So a git folder, or a file
// that a later thread loads, below such a folder is not the owner's alone.
import { join } from "node:path"

import { covers, realFolder } from "./path"

import type { Store } from "../store/store"

/**
 * The distinct real folders of the threads that are not archived and have
 * a folder, of each provider. A folder that is gone counts for nothing. A
 * thread with no folder does not count: a Codex thread runs in the home
 * folder, and as a writer it would refuse each repository there, and a
 * Claude or ACP thread runs in a folder of its own (issues 24 and 29).
 */
export function threadFolders(store: Pick<Store, "threads">): string[] {
  const folders = new Set<string>()
  for (const thread of store.threads()) {
    if (thread.archived) continue
    const folder = thread.place.folder
    if (folder === undefined) continue
    const real = realFolder(folder)
    if (real !== null) folders.add(real)
  }
  return [...folders]
}

/**
 * The thread folder of `folders` whose agent can write the real path
 * `path`: a folder that covers it, outside the `.git` at the top of that
 * folder, which the sandbox guards. Null when there is none.
 */
export function writerOf(
  folders: readonly string[],
  path: string,
): string | null {
  return (
    folders.find(
      (folder) => covers(folder, path) && !covers(join(folder, ".git"), path),
    ) ?? null
  )
}
