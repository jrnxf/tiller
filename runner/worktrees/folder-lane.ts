// The work on one worktree folder, one job at a time. A branch and its first
// thread share the folder (edit and branch spec 5), and each thread has a lane
// of its own. So an archive, an unarchive, a delete and the start of a branch
// each read who uses the folder and act on it here.
const lanes = new Map<string, Promise<unknown>>()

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
