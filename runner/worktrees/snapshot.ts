// The lifetime of a worktree (runner spec 5.12, issue 14). An archive keeps
// each change of the worktree in a commit of a ref of its own, then removes
// the folder. An unarchive makes the folder again on its branch and puts
// back only the paths that the snapshot changed. The runner never removes a
// folder whose changes it did not keep (spec rule 10).
//
// The snapshot uses no stash: the stash list is shared by all worktrees of
// a repository, so a stash of one thread could take, or be taken by, the
// stash of another.
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { filteredPaths, noFilters } from "../thread/changes"
import {
  lastLine,
  pathBytes,
  read,
  readNul,
  run,
  runNoFilters,
  WORKTREE_GIT_LIMIT_MS,
} from "./git"
import { type Holders, readLock, unlockWorktree } from "./lock"

/** The prefix of the ref of a snapshot: `refs/tiller/snapshots/<thread>`. */
export const SNAPSHOT_REFS = "refs/tiller/snapshots/"

/** One untracked file over this size keeps the folder (GitHub blocks it). */
export const FILE_LIMIT_BYTES = 100 * 1024 * 1024

/** Untracked files over this size in all keep the folder (reversible pick 13). */
export const TOTAL_LIMIT_BYTES = 1024 * 1024 * 1024

/**
 * The time limit of a step that reads or writes each file of the
 * worktree: the add of the snapshot, and the removal of the folder.
 */
const TREE_LIMIT_MS = 300_000

/**
 * The author of a snapshot commit. It is no commit of the owner, so it
 * needs no name of the owner, and it works with no `user.name` set.
 */
const AUTHOR = {
  GIT_AUTHOR_NAME: "tiller",
  GIT_AUTHOR_EMAIL: "tiller@localhost",
  GIT_COMMITTER_NAME: "tiller",
  GIT_COMMITTER_EMAIL: "tiller@localhost",
}

/** The ref of the snapshot of a thread. */
export function snapshotRef(thread: string): string {
  return `${SNAPSHOT_REFS}${thread}`
}

/** The stat of a file that git names (`readNul`), or null with none. */
function statOf(folder: string, name: string) {
  try {
    // The folder is text, and only the name of git is bytes.
    const path = [Buffer.from(`${folder}/`, "utf8"), pathBytes(name)]
    return lstatSync(Buffer.concat(path))
  } catch {
    return null
  }
}

/**
 * The first changed or new file of the worktree that a filter program of
 * the config takes, or null. The runner runs no such program, so a
 * snapshot would keep the file as it is on the disk: a file that a filter
 * encrypts would go into git as plain text. An owner commit refuses such a
 * file too. It throws when git cannot answer.
 */
async function filteredChange(folder: string): Promise<string | null> {
  const signal = AbortSignal.timeout(WORKTREE_GIT_LIMIT_MS)
  const { config, drivers } = await noFilters(folder, signal)
  if (drivers.size === 0) return null
  const changed = await readNul(
    folder,
    ["ls-files", "--modified", "--others", "--exclude-standard", "-z"],
    { env: config },
  )
  if (changed === null) throw new Error("git cannot list the changed files.")
  // A deleted file has no bytes to keep.
  const there = changed.filter((name) => statOf(folder, name) !== null)
  const found = await filteredPaths(folder, there, drivers, signal, {}, true)
  return found[0] ?? null
}

/**
 * Why the untracked files of the worktree are too much to keep, or null
 * (spec 5.12, "The size limit"). It reads the untracked files that git does
 * not ignore. A file that cannot be read, and a folder that holds a
 * repository of its own, keep the folder too: the snapshot would not hold
 * them. So does a changed file with a filter (`filteredChange`).
 */
export async function cannotKeep(folder: string): Promise<string | null> {
  const names = await readNul(folder, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ])
  if (names === null) return "git cannot list the untracked files."
  let total = 0
  for (const name of names) {
    // `ls-files` names a folder with a repository of its own, which `add`
    // keeps only as a commit id.
    if (name.endsWith("/")) {
      return `${name} holds a git repository of its own, which a snapshot cannot keep.`
    }
    const size = statOf(folder, name)?.size
    if (size === undefined) return `${name} cannot be read.`
    if (size > FILE_LIMIT_BYTES) {
      return `${name} is over ${FILE_LIMIT_BYTES / 1024 / 1024} MiB.`
    }
    total += size
    if (total > TOTAL_LIMIT_BYTES) {
      return `The untracked files are over ${TOTAL_LIMIT_BYTES / 1024 / 1024 / 1024} GiB in all.`
    }
  }
  const filtered = await filteredChange(folder)
  return filtered === null
    ? null
    : `${filtered} uses a git filter, and a snapshot runs none.`
}

/**
 * Keeps each change of the worktree `folder` in a commit of the whole tree,
 * tracked and untracked files, with the HEAD as parent, in the ref of the
 * thread. It writes through a temp index, so the index of the worktree and
 * the files stay as they are. A worktree with no change gets no commit and
 * no ref: `commit` is null. A ref of an earlier archive that a crash left
 * goes into the reflog of the ref. Each of the `others`, the threads that
 * share the worktree, gets a ref of its own on the commit, so the delete of
 * one thread does not lose the files of another.
 */
export async function takeSnapshot(
  folder: string,
  thread: string,
  others: readonly string[] = [],
): Promise<{ commit: string | null } | { error: string }> {
  const ref = snapshotRef(thread)
  if ((await read(folder, ["check-ref-format", ref])) === null) {
    return { error: `${ref} is not a valid ref name.` }
  }
  const head = await read(folder, ["rev-parse", "--verify", "HEAD^{commit}"])
  if (head === null) return { error: "The worktree has no HEAD commit." }
  const temp = mkdtempSync(join(tmpdir(), "tiller-snapshot-"))
  try {
    const index = join(temp, "index")
    // A call that writes the temp index runs no filter: git can read a file
    // of the worktree through its filter there, in `write-tree` too.
    const env = { GIT_INDEX_FILE: index }
    // A copy of the index of the worktree, so that index stays as the
    // agent left it. The copy keeps its sparse bits: a sparse checkout has
    // no file outside its cone, and an add from a bare HEAD would count
    // each one as deleted. With no index, the temp index reads HEAD.
    const own = await read(folder, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    ])
    if (own !== null && existsSync(own)) {
      copyFileSync(own, index)
    } else {
      const seeded = await runNoFilters(folder, ["read-tree", head], { env })
      if (seeded.code !== 0) return { error: lastLine(seeded) }
    }
    const added = await runNoFilters(folder, ["add", "--all", "--", "."], {
      env,
      limitMs: TREE_LIMIT_MS,
    })
    if (added.code !== 0) return { error: lastLine(added) }
    const tree = await runNoFilters(folder, ["write-tree"], { env })
    if (tree.code !== 0) return { error: lastLine(tree) }
    const treeId = tree.out.trim()
    const headTree = await read(folder, ["rev-parse", "HEAD^{tree}"])
    if (headTree === treeId) return { commit: null }
    const commit = await run(
      folder,
      [
        "commit-tree",
        "--no-gpg-sign",
        "-p",
        head,
        "-m",
        `Snapshot of the worktree of thread ${thread}`,
        treeId,
      ],
      { env: AUTHOR },
    )
    if (commit.code !== 0) return { error: lastLine(commit) }
    const id = commit.out.trim()
    for (const name of [ref, ...others.map(snapshotRef)]) {
      const kept = await run(folder, [
        "update-ref",
        "--create-reflog",
        "-m",
        "archive",
        name,
        id,
      ])
      if (kept.code !== 0) return { error: lastLine(kept) }
    }
    return { commit: id }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

/** The commit of the ref of the snapshot of a thread, or null. */
export function readSnapshot(
  main: string,
  thread: string,
): Promise<string | null> {
  return read(main, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${snapshotRef(thread)}^{commit}`,
  ])
}

/** The parent of a snapshot commit, or null. */
export function snapshotParent(
  main: string,
  snapshot: string,
): Promise<string | null> {
  return read(main, ["rev-parse", "--verify", "--quiet", `${snapshot}^`])
}

/**
 * The ref of the snapshot of a thread that a crash left between the
 * removal and the write of the row: its parent is the tip of the branch.
 * Null for no ref, and for a ref that an earlier unarchive kept.
 */
export async function crashSnapshot(
  main: string,
  branch: string,
  thread: string,
): Promise<string | null> {
  const snapshot = await readSnapshot(main, thread)
  if (snapshot === null) return null
  const parent = await snapshotParent(main, snapshot)
  const tip = await read(main, [
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${branch}^{commit}`,
  ])
  return parent !== null && parent === tip ? snapshot : null
}

/** True when the HEAD of `folder` holds the parent of the snapshot. */
export async function onBranch(
  folder: string,
  snapshot: string,
): Promise<boolean> {
  const done = await run(folder, [
    "merge-base",
    "--is-ancestor",
    `${snapshot}^`,
    "HEAD",
  ])
  return done.code === 0
}

/**
 * Puts the whole tree of a snapshot back over the worktree `folder`, whose
 * HEAD is still the parent of the snapshot: for a removal that failed half
 * way. Null when done, else the last line of git.
 */
export async function putBack(
  folder: string,
  snapshot: string,
): Promise<string | null> {
  if (!existsSync(join(folder, ".git"))) return "The folder has no .git file."
  const done = await runNoFilters(
    folder,
    [
      "restore",
      "--no-recurse-submodules",
      "--source",
      snapshot,
      "--worktree",
      "--",
      ":/",
    ],
    { limitMs: TREE_LIMIT_MS },
  )
  return done.code === 0 ? null : lastLine(done)
}

/** Deletes the ref of the snapshot of a thread. Null when done. */
export async function deleteSnapshot(
  main: string,
  thread: string,
): Promise<string | null> {
  const done = await run(main, ["update-ref", "-d", snapshotRef(thread)])
  return done.code === 0 ? null : lastLine(done)
}

/**
 * Removes the worktree `folder` of the main checkout `main`. The branch
 * stays. Null when done, else the last line of git.
 *
 * The second `--force` takes the lock of the thread and the folder in one
 * git call. So no crash can leave the folder with no lock, and no failed
 * unlock can stop the removal. A lock of the owner gets one `--force`, which
 * git refuses.
 */
export async function removeWorktree(
  main: string,
  folder: string,
  holders: Holders,
): Promise<string | null> {
  const own = (await readLock(main, folder, holders))?.kind === "own"
  const force = own ? ["--force", "--force"] : ["--force"]
  const done = await run(main, ["worktree", "remove", ...force, folder], {
    limitMs: TREE_LIMIT_MS,
  })
  return done.code === 0 ? null : lastLine(done)
}

/**
 * Forgets the worktree of a thread whose folder is gone, so a new
 * `worktree add` can take its folder and its branch. A prune skips a locked
 * worktree, so the lock of the thread goes first. The prune also forgets
 * each other worktree of the main checkout that is gone and has no lock.
 */
export async function forgetWorktree(
  main: string,
  folder: string,
  holders: Holders,
): Promise<void> {
  await unlockWorktree(main, folder, holders)
  await run(main, ["worktree", "prune"])
}

/**
 * Puts back the paths that the snapshot `snapshot` changed into the
 * worktree `folder`, which an unarchive made again on its branch. A changed
 * file comes back changed, a deleted file is deleted again, and an
 * untracked file comes back untracked. A path that a commit after the
 * archive also changed keeps the file of the branch: `kept` lists those,
 * and the caller keeps the ref for them. No filter runs, as in the checkout.
 */
export async function restoreSnapshot(
  folder: string,
  snapshot: string,
): Promise<{ kept: string[] } | { error: string }> {
  const changed = await readNul(folder, [
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    `${snapshot}^`,
    snapshot,
  ])
  if (changed === null) return { error: "git cannot read the snapshot." }
  const after = await readNul(folder, [
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    `${snapshot}^`,
    "HEAD",
  ])
  if (after === null) return { error: "git cannot read the branch." }
  const landed = new Set(after)
  const kept = changed.filter((name) => landed.has(name))
  const restore = changed.filter((name) => !landed.has(name))
  // `git restore` refuses a restore with no path, and a restore of the
  // whole tree would undo each commit that landed after the archive.
  if (restore.length === 0) return { kept }
  const done = await runNoFilters(
    folder,
    [
      "restore",
      "--no-recurse-submodules",
      "--source",
      snapshot,
      "--worktree",
      "--pathspec-from-file=-",
      "--pathspec-file-nul",
    ],
    {
      // A name such as `*.ts` is a path, not a pattern.
      env: { GIT_LITERAL_PATHSPECS: "1" },
      input: pathBytes(restore.join("\0")),
      limitMs: TREE_LIMIT_MS,
    },
  )
  if (done.code !== 0) return { error: lastLine(done) }
  return { kept }
}
