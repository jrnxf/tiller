// The work on one worktree folder, one job at a time. A branch and its first
// thread share the folder (edit and branch spec 5), and each thread has a lane
// of its own. So an archive, an unarchive, a delete and the start of a branch
// each read who uses the folder and act on it here.
const lanes = new Map<string, Promise<unknown>>()

/**
 * Waits for each job of a folder that holds `path`, and says whether there was
 * one. The start of a turn calls it, so it starts in no folder that an archive
 * removes. A job must never wait for that turn.
 */
export async function folderFree(path: string): Promise<boolean> {
  let waited = false
  for (;;) {
    const jobs = [...lanes].filter(([folder]) => isIn(folder, path))
    if (jobs.length === 0) return waited
    waited = true
    await Promise.all(jobs.map(([, job]) => job))
    // The lane goes after its last job settled.
    await Promise.resolve()
  }
}

/** Whether `path` is the folder, or a path in it. */
export function isIn(folder: string, path: string): boolean {
  return path === folder || path.startsWith(`${folder}/`)
}

/** Runs `work` after each job that the folder has now. */
export function inFolder<T>(
  folder: string,
  work: () => T | Promise<T>,
): Promise<T> {
  const done = (lanes.get(folder) ?? Promise.resolve()).then(work)
  const settled = done.catch(() => undefined)
  lanes.set(folder, settled)
  void settled.then(() => {
    if (lanes.get(folder) === settled) lanes.delete(folder)
  })
  return done
}
