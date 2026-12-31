// The folders of the bare repositories that a push and a fetch use (runner
// issue 31), and of the config that each `gh` call reads (`login.ts`). They
// are in the data folder, not in the temp folder: whoever can write such a
// folder can change its config while git runs there, and an agent can write
// the temp folder. The data folder stays outside every folder that
// an agent can write (runner spec 5.9, with its limits).
import { rmSync } from "node:fs"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { join, resolve } from "node:path"

import { GitError } from "./git"

/** The folder of the bare repositories, in the data folder. */
const FOLDER = "network-git"

/** Runs `work` in a new folder, mode 0700, and removes the folder after it. */
export async function inScratch<T>(
  dataFolder: string,
  work: (dir: string) => Promise<T>,
): Promise<T> {
  // Absolute: git runs in the folder, and gets its path too.
  const parent = resolve(dataFolder, FOLDER)
  let dir: string
  try {
    await mkdir(parent, { recursive: true, mode: 0o700 })
    dir = await mkdtemp(join(parent, "run-"))
  } catch {
    throw new GitError(
      "The runner could not make a temporary folder in its data folder.",
    )
  }
  try {
    return await work(dir)
  } finally {
    // Cleanup must not hide an error or strand a push that landed.
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Removes the folders that a crash left. Only at the start of the runner,
 * and after the store took its lock: before it, a second runner would remove
 * the folders of the one that runs.
 */
export function clearScratch(dataFolder: string) {
  try {
    rmSync(join(dataFolder, FOLDER), { recursive: true, force: true })
  } catch (error) {
    console.error("The old folders of git could not be removed.", error)
  }
}
