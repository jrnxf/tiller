// The file list of a thread for the @ list (thread protocol spec 5.25).
//
// The runner lists the files of the folder of the thread's place that git
// does not ignore, as Claude Code, Cursor, Codex and T3 Code do, and gives
// the best 50 matches of the query (decision 0019):
// 1. git walks the folder: `ls-files` with the tracked and the untracked
//    files, less the ignored ones. A folder that is in no work tree gets the
//    same walk with an empty repository of the runner, so the ignore rule is
//    the same. Each call takes `SAFE_CONFIG` and `NO_TRACE`, so no file
//    system monitor, hook or trace2 target of a config that the agent can
//    write runs or writes.
// 2. git never goes into a link: it lists a link as one path. The runner
//    keeps a link only when its real path is inside the real folder, with no
//    `.git` part, and is a file or a folder (the rule of T3 Code). A path
//    whose folder is not at its own real path is dropped, so nothing below
//    a link is listed, even when a folder became a link after git ran.
//    After one trailing `/` is stripped, a path of git with an empty, `.`,
//    `..` or `.git` part (in any case), a control or format character, or
//    more than 4096 UTF-16 units, is dropped: an index that git did not
//    write can hold such paths. So is a path that is not UTF-8.
// 3. 25,000 paths at most, 8 MiB of git output at most, and 5s for git.
// 4. One list for each folder, kept 10s.
import {
  FILE_LIST_MAX,
  FILE_PATH_MAX,
  FILE_ROWS_MAX,
  fileQuerySchema,
  type FileAnswer,
  type FileRow,
} from "@jrnxf/tiller/chat/protocol"
import { go, snapshot, type SnapshotKey } from "fuzzysort"
import { existsSync } from "node:fs"
import { lstat, mkdir, realpath, stat } from "node:fs/promises"
import { dirname, join, relative, sep } from "node:path"

import { NO_TRACE, safeGit } from "../github/git"
import { realFolder } from "../repositories/path"
import { MissingTool, trustedPath } from "../system/tools"

import type { Runner } from "../core/core"

/** How long one list of a folder is kept. */
const LIST_KEEP_MS = 10_000
/** The most bytes of git output that the runner reads. */
const OUTPUT_LIMIT_BYTES = 8 * 1024 * 1024
/** The time limit of one git run, as the watch of the branch has. */
const GIT_LIMIT_MS = 5_000
/** The paths that one batch of `lstat` takes. */
const STAT_BATCH = 256

/** What a find gives: no such thread, a bad query, or the rows. */
export type FileFind =
  | { kind: "unknown" }
  | { kind: "invalid"; message: string }
  | { kind: "list"; answer: FileAnswer }

export type FileLists = {
  /**
   * The best rows of the file list of the thread for `q`. A thread with no
   * place folder, or whose folder is gone, gets an empty list.
   */
  find(thread: string, q: string | null): Promise<FileFind>
  /**
   * The best rows of the file list of a folder for `q`, before a thread runs
   * in it. The caller checks the trust of the folder and gives its real
   * path. Null: no folder that may be listed, so an empty list.
   */
  findIn(folder: string | null, q: string | null): Promise<FileFind>
}

type Listed = {
  rows: FileRow[]
  truncated: boolean
  snap: SnapshotKey<FileRow>
}

type GitRun = {
  code: number
  paths: string[]
  err: string
  truncated: boolean
  timedOut: boolean
}

const EMPTY: FileAnswer = { files: [], truncated: false }

/**
 * The file lists of the runner. `data` is the data folder of the runner,
 * which holds the empty repository for a folder in no work tree.
 */
export function openFileLists(options: {
  data: string
  core: Pick<Runner, "state" | "shows">
}): FileLists {
  const { core } = options
  const lists = new Map<string, { at: number; listed: Promise<Listed> }>()
  let empty: Promise<string> | null = null

  /** The empty repository, made once. Its walk honors `.gitignore`. */
  function emptyRepository(): Promise<string> {
    empty ??= (async () => {
      const folder = join(options.data, "file-list", "empty.git")
      if (existsSync(join(folder, "HEAD"))) return folder
      await mkdir(dirname(folder), { recursive: true })
      const child = Bun.spawn(
        [...safeGit(), "init", "--bare", "--quiet", folder],
        { stdin: "ignore", stdout: "ignore", stderr: "pipe", env: gitEnv() },
      )
      const [err, code] = await Promise.all([
        new Response(child.stderr).text(),
        child.exited,
      ])
      if (code !== 0)
        throw new Error(`git init ended with code ${code}: ${err}`)
      return folder
    })().catch((error: unknown) => {
      empty = null
      throw error
    })
    return empty
  }

  async function walk(folder: string): Promise<Listed> {
    try {
      return await walkOnce(folder)
    } catch (error) {
      // A git older than 2.45 gives an empty list, as a failed git does.
      if (!(error instanceof MissingTool)) throw error
      console.warn(`The file list of a folder failed: ${error.message}`)
      return listedOf([], false)
    }
  }

  async function walkOnce(folder: string): Promise<Listed> {
    let run = await lsFiles(folder, [])
    if (run.code === 128 && /not a git repository/i.test(run.err)) {
      const repository = await emptyRepository()
      run = await lsFiles(folder, [
        `--git-dir=${repository}`,
        `--work-tree=${folder}`,
      ])
    }
    if (run.timedOut) {
      console.warn(
        `The file list of a folder took more than ${GIT_LIMIT_MS / 1000}s and stopped.`,
      )
      return listedOf([], true)
    }
    if (run.code !== 0 && !run.truncated) {
      console.warn(
        `The file list of a folder failed: git ended with code ${run.code}.`,
      )
      return listedOf([], false)
    }
    return listedOf(await keep(folder, run.paths), run.truncated)
  }

  function listOf(folder: string): Promise<Listed> {
    const now = Date.now()
    for (const [key, held] of lists) {
      if (now - held.at >= LIST_KEEP_MS) lists.delete(key)
    }
    const held = lists.get(folder)
    if (held !== undefined) return held.listed
    const listed = walk(folder)
    lists.set(folder, { at: now, listed })
    // A failed walk is not kept.
    listed.catch(() => lists.delete(folder))
    return listed
  }

  async function findIn(
    folder: string | null,
    q: string | null,
  ): Promise<FileFind> {
    const query = fileQuerySchema.safeParse(q ?? "")
    if (!query.success) {
      return {
        kind: "invalid",
        message: query.error.issues[0]?.message ?? "q is not valid.",
      }
    }
    if (folder === null) return { kind: "list", answer: EMPTY }
    const listed = await listOf(folder)
    const files =
      query.data === ""
        ? listed.rows.slice(0, FILE_ROWS_MAX)
        : go(query.data, listed.snap, { limit: FILE_ROWS_MAX }).map(
            (result) => result.obj,
          )
    return { kind: "list", answer: { files, truncated: listed.truncated } }
  }

  return {
    async find(thread, q) {
      if (core.state(thread) === null) return { kind: "unknown" }
      const { cwd, roots } = await core.shows.folders(thread)
      // The home folder of a thread with no place is no root.
      return findIn(roots.includes(cwd) ? realFolder(cwd) : null, q)
    },
    findIn,
  }
}

function listedOf(rows: FileRow[], truncated: boolean): Listed {
  return { rows, truncated, snap: snapshot(rows, { key: "path" }) }
}

/**
 * The environment of git: no repository of the runner's own environment, a
 * trusted `PATH`, no optional lock, and no trace2 target.
 */
function gitEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  // A runner started from another checkout must not use its repository.
  for (const key of [
    "GIT_DIR",
    "GIT_COMMON_DIR",
    "GIT_WORK_TREE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_INDEX_FILE",
  ]) {
    delete env[key]
  }
  return {
    ...env,
    // A program that git runs comes from a trusted folder too.
    PATH: trustedPath(),
    GIT_OPTIONAL_LOCKS: "0",
    LC_ALL: "C",
    ...NO_TRACE,
  }
}

/**
 * Runs `git ls-files` in `folder`, and reads at most 25,000 paths and 8 MiB.
 * Past either limit, or past 5s, git is stopped.
 */
async function lsFiles(
  folder: string,
  repository: readonly string[],
): Promise<GitRun> {
  const child = Bun.spawn(
    [
      ...safeGit(),
      ...repository,
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--deduplicate",
    ],
    {
      cwd: folder,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: gitEnv(),
    },
  )
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill()
  }, GIT_LIMIT_MS)
  const chunks: Uint8Array[] = []
  let bytes = 0
  let ends = 0
  let truncated = false
  const reader = child.stdout.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      bytes += value.byteLength
      for (const byte of value) if (byte === 0) ends += 1
      if (ends > FILE_LIST_MAX || bytes > OUTPUT_LIMIT_BYTES) {
        truncated = true
        child.kill()
        break
      }
    }
  } finally {
    reader.releaseLock()
  }
  const [err, code] = await Promise.all([
    new Response(child.stderr).text(),
    child.exited,
  ])
  clearTimeout(timer)
  // A path on disk is bytes. Each path decodes on its own, and one that is
  // not UTF-8 is dropped: decoded with loss, its row would show another name,
  // or the name of another file that holds U+FFFD.
  // `ignoreBOM` keeps a leading U+FEFF, so the format character check
  // drops the path, where a dropped U+FEFF would name another file.
  const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  const all = Buffer.concat(chunks)
  const paths: string[] = []
  // The rest after the last NUL is a cut path, so it is not read.
  for (let at = 0, nul = all.indexOf(0); nul !== -1; nul = all.indexOf(0, at)) {
    const raw = all.subarray(at, nul)
    at = nul + 1
    if (paths.length === FILE_LIST_MAX) break
    try {
      paths.push(strict.decode(raw))
    } catch {
      // Not UTF-8: no row.
    }
  }
  return {
    code,
    paths,
    err,
    truncated,
    timedOut,
  }
}

/**
 * A control or format character, such as a tab or a right-to-left
 * override: the row would show a name that is not its path.
 */
const HIDDEN_CHARACTER = /[\p{Cc}\p{Cf}]/u

/**
 * Whether a path of git is a plain path inside the folder: no empty, `.`,
 * `..` or `.git` part, in any case (the Mac folds case). An absolute path
 * starts with an empty part. The rule of `submodulePaths`
 * (runner/github/git.ts), but it drops a path that it would change, so a
 * row is always the path that git gave, and it looks for `.git` in each
 * part, as the link rule below does.
 */
function plainPath(path: string): boolean {
  return path.split("/").every((part) => {
    const lower = part.toLowerCase()
    return lower !== "" && lower !== "." && lower !== ".." && lower !== ".git"
  })
}

/** Whether `path` is a real path strictly inside the real folder `root`. */
function inside(root: string, path: string): boolean {
  const base = root.endsWith(sep) ? root : root + sep
  return path.startsWith(base) && path.length > base.length
}

/**
 * The rows that the list keeps, with a row for each folder above a kept
 * path. A link is kept only when its real path is inside the folder, with
 * no `.git` part in any case, and is a file or a folder: its row has the
 * kind of its target. A path whose folder is not at its own real path is
 * dropped.
 */
async function keep(
  folder: string,
  paths: readonly string[],
): Promise<FileRow[]> {
  const parents = new Map<string, Promise<boolean>>()
  /** Whether the folder of `path` is at its own real path inside `folder`. */
  function plainParent(path: string): Promise<boolean> {
    const parent = dirname(path)
    if (parent === ".") return Promise.resolve(true)
    let known = parents.get(parent)
    if (known === undefined) {
      const full = join(folder, parent)
      known = realpath(full).then(
        (real) => real === full,
        () => false,
      )
      parents.set(parent, known)
    }
    return known
  }

  async function kindOf(raw: string): Promise<FileRow | null> {
    // git ends a nested repository that it does not go into with `/`.
    const path = raw.endsWith("/") ? raw.slice(0, -1) : raw
    if (path.length > FILE_PATH_MAX || HIDDEN_CHARACTER.test(path)) return null
    if (!plainPath(path) || !(await plainParent(path))) return null
    const full = join(folder, path)
    const info = await lstat(full).catch(() => null)
    if (info === null) return null
    if (info.isFile()) return { path, kind: "file" }
    if (info.isDirectory()) return { path, kind: "folder" }
    if (!info.isSymbolicLink()) return null
    const real = await realpath(full).catch(() => null)
    if (real === null || !inside(folder, real)) return null
    // In any case, as `plainPath`: on the Mac, git takes a `.GIT` folder as
    // `.git`, and the real path keeps the case on disk.
    const parts = relative(folder, real).split(sep)
    if (parts.some((part) => part.toLowerCase() === ".git")) return null
    const target = await stat(real).catch(() => null)
    if (target?.isFile() === true) return { path, kind: "file" }
    if (target?.isDirectory() === true) return { path, kind: "folder" }
    return null
  }

  const kept: FileRow[] = []
  for (let at = 0; at < paths.length; at += STAT_BATCH) {
    const rows = await Promise.all(paths.slice(at, at + STAT_BATCH).map(kindOf))
    for (const row of rows) if (row !== null) kept.push(row)
  }
  const seen = new Set(kept.map((row) => row.path))
  const folders: FileRow[] = []
  for (const row of kept) {
    for (
      let parent = dirname(row.path);
      parent !== ".";
      parent = dirname(parent)
    ) {
      if (seen.has(parent)) break
      seen.add(parent)
      folders.push({ path: parent, kind: "folder" })
    }
  }
  return [...kept, ...folders].toSorted((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )
}
