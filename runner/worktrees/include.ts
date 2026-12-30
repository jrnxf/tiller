// The copy of the ignored files of a new worktree (runner issue 30, runner
// spec 5.12). A new worktree has no ignored file, such as `.env`. The
// runner copies each file of the main checkout that `.worktreeinclude` names
// and git ignores, as Claude Code, the Codex app, Conductor and Orca do.
//
// The copy runs no code: `git ls-files` and `git check-ignore` run no filter,
// and each git call takes `SAFE_CONFIG`. It follows no symbolic link, at the
// source or at the destination, and it never writes over a file.
import { constants } from "node:fs"
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  realpath,
  unlink,
} from "node:fs/promises"
import { dirname, join, relative, sep } from "node:path"

import { readNul } from "./git"

/** The file of the copy list, at the root of the main checkout. */
export const INCLUDE_FILE = ".worktreeinclude"

/** The limits of Orca: the list file, and the copy of each worktree. */
export const INCLUDE_LIMITS = {
  fileBytes: 256 * 1024,
  totalBytes: 2 * 1024 ** 3,
  entries: 50_000,
}

/** The time limit of each git call of the copy list, in ms. */
const LIST_LIMIT_MS = 60_000

/** The size of each read of a copy. */
const CHUNK_BYTES = 1024 * 1024

/** What a copy did. */
export type IncludeResult =
  | { kind: "none" }
  | { kind: "copied"; copied: number; skipped: string[] }
  | { kind: "refused"; reason: string }

const utf8 = new TextDecoder("utf-8", { fatal: true })

/** A name of git (one character for each byte) as UTF-8, or null. */
function utf8Name(name: string): string | null {
  try {
    return utf8.decode(Buffer.from(name, "latin1"))
  } catch {
    return null
  }
}

function inside(path: string, root: string): boolean {
  return (
    path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
  )
}

async function lstatOrNull(path: string) {
  try {
    return await lstat(path)
  } catch {
    return null
  }
}

/**
 * The regular file at `rel` in `main`, with its size and mode, or the
 * reason to skip it: a source that is a link, or that is under one, is not
 * copied. The real path of the source must be `main` plus `rel`.
 */
async function source(
  main: string,
  rel: string,
): Promise<{ size: number; mode: number } | { skip: string }> {
  const parts = rel.split("/")
  let path = main
  for (const [index, part] of parts.entries()) {
    path = join(path, part)
    const stat = await lstatOrNull(path)
    if (stat === null) return { skip: `${rel}: it is gone` }
    if (stat.isSymbolicLink()) {
      return { skip: `${rel}: it is a symbolic link, or under one` }
    }
    const last = index === parts.length - 1
    if (last && !stat.isFile()) return { skip: `${rel}: not a regular file` }
    if (!last && !stat.isDirectory()) return { skip: `${rel}: it is gone` }
    if (last) {
      const real = await realpath(path).catch(() => null)
      if (real !== join(main, rel)) {
        return { skip: `${rel}: its real path is outside the main checkout` }
      }
      return { size: stat.size, mode: stat.mode & 0o777 }
    }
  }
  return { skip: `${rel}: an empty path` }
}

/**
 * Makes the folders of `rel` in the worktree, one at a time. The real path
 * of each one must be inside the worktree, so a tracked link to a folder
 * outside it cannot send a write there. False when one is not.
 */
async function destinationFolder(
  worktree: string,
  rel: string,
): Promise<boolean> {
  const folders = dirname(rel)
  if (folders === ".") return true
  let path = worktree
  for (const part of folders.split("/")) {
    path = join(path, part)
    if ((await lstatOrNull(path)) === null) {
      await mkdir(path).catch(() => undefined)
    }
    const real = await realpath(path).catch(() => null)
    if (real === null || !inside(real, worktree)) return false
  }
  return true
}

/**
 * Copies one file. The destination opens with `O_CREAT | O_EXCL |
 * O_NOFOLLOW`, so a file or a link there stays as it is, and the source with
 * `O_NOFOLLOW`. The copy keeps the mode bits `0o777` of the source.
 */
async function copyOne(from: string, to: string, mode: number): Promise<void> {
  const input = await open(from, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    if (!(await input.stat()).isFile()) throw new Error("not a regular file")
    const output = await open(
      to,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      mode,
    )
    try {
      // The mode of `open` passes the umask.
      await output.chmod(mode)
      await fill(input, output)
    } catch (error) {
      // A half copy would stay, as a later copy skips a file that is there.
      // This open made the file: O_EXCL refuses one that was there.
      await output.close()
      await unlink(to).catch(() => undefined)
      throw error
    }
    await output.close()
  } finally {
    await input.close()
  }
}

/** Copies the bytes of one open file into another, in chunks. */
async function fill(input: FileHandle, output: FileHandle): Promise<void> {
  const buffer = Buffer.allocUnsafe(CHUNK_BYTES)
  for (;;) {
    const { bytesRead } = await input.read(buffer, 0, CHUNK_BYTES, null)
    if (bytesRead === 0) return
    let written = 0
    while (written < bytesRead) {
      const { bytesWritten } = await output.write(
        buffer,
        written,
        bytesRead - written,
      )
      written += bytesWritten
    }
  }
}

/**
 * The files of `main` that `.worktreeinclude` names and git ignores, or the
 * reason that the runner copies none. Null with no list file.
 */
async function listed(
  main: string,
): Promise<{ names: string[] } | { reason: string } | null> {
  const file = join(main, INCLUDE_FILE)
  const stat = await lstatOrNull(file)
  if (stat === null) return null
  if (!stat.isFile()) {
    return { reason: `${INCLUDE_FILE} is not a regular file.` }
  }
  if (stat.size > INCLUDE_LIMITS.fileBytes) {
    return {
      reason: `${INCLUDE_FILE} is over ${INCLUDE_LIMITS.fileBytes / 1024} KiB.`,
    }
  }
  const others = await readNul(
    main,
    ["ls-files", "-z", "--others", "--ignored", `--exclude-from=${file}`],
    { limitMs: LIST_LIMIT_MS },
  )
  if (others === null) return { reason: "git could not list the files." }
  if (others.length === 0) return { names: [] }
  if (others.length > INCLUDE_LIMITS.entries) {
    return {
      reason: `${INCLUDE_FILE} names more than ${INCLUDE_LIMITS.entries} files.`,
    }
  }
  // Only a path that git ignores: a pattern of the list cannot copy a file
  // that the repository means to track.
  const ignored = await readNul(main, ["check-ignore", "-z", "--stdin"], {
    limitMs: LIST_LIMIT_MS,
    input: Buffer.from(`${others.join("\0")}\0`, "latin1"),
    // `check-ignore` exits 1 when it names no path.
    accept: [1],
  })
  if (ignored === null) {
    return { reason: "git could not check which files it ignores." }
  }
  return { names: ignored }
}

/**
 * Copies the ignored files that `.worktreeinclude` of the main checkout
 * names into a new worktree (runner issue 30, items 1 and 2). Over a
 * limit, it copies nothing.
 */
export async function copyIncluded(
  mainFolder: string,
  worktreeFolder: string,
): Promise<IncludeResult> {
  const main = await realpath(mainFolder).catch(() => null)
  const worktree = await realpath(worktreeFolder).catch(() => null)
  if (main === null || worktree === null) {
    return { kind: "refused", reason: "A folder of the copy is gone." }
  }
  const list = await listed(main)
  if (list === null) return { kind: "none" }
  if ("reason" in list) return { kind: "refused", reason: list.reason }
  const skipped: string[] = []
  const files: { rel: string; mode: number }[] = []
  let total = 0
  for (const name of list.names) {
    const rel = utf8Name(name)
    if (rel === null) {
      skipped.push(`${JSON.stringify(name)}: not a UTF-8 path`)
      continue
    }
    const found = await source(main, rel)
    if ("skip" in found) {
      skipped.push(found.skip)
      continue
    }
    total += found.size
    if (total > INCLUDE_LIMITS.totalBytes) {
      return {
        kind: "refused",
        reason: `The files that ${INCLUDE_FILE} names are over 2 GiB.`,
      }
    }
    files.push({ rel, mode: found.mode })
  }
  let copied = 0
  for (const { rel, mode } of files) {
    const to = join(worktree, rel)
    if (!inside(to, worktree) || relative(worktree, to).startsWith("..")) {
      skipped.push(`${rel}: outside the worktree`)
      continue
    }
    if (!(await destinationFolder(worktree, rel))) {
      skipped.push(`${rel}: its folder is outside the worktree`)
      continue
    }
    try {
      await copyOne(join(main, rel), to, mode)
      copied += 1
    } catch (error) {
      const code = (error as { code?: unknown }).code
      skipped.push(
        code === "EEXIST"
          ? `${rel}: a file is there already`
          : code === "ELOOP"
            ? `${rel}: a symbolic link is there`
            : `${rel}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  return { kind: "copied", copied, skipped }
}
