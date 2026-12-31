// listEditors() and openInEditor() of the preload: "Open in" of the thread
// view (desktop shell issue 17). It opens the folder of a thread, or one
// file in it, in an editor that the owner installed, or shows it in Finder.
//
// The window gives only the id of the thread and a path. The folder comes
// from the runner of this Mac, on its socket, so a thread of another runner
// opens nothing. The real path of the file must stay
// inside the work tree of that folder, so a `..` part, an absolute path
// elsewhere or a symbolic link out of it opens nothing. A path names a file
// only: a folder or a `.code-workspace` file would open as a workspace.
//
// The app comes from the table here, never from the window, so the rule of
// links.ts (only `https:` and `mailto:` from the window) stays. An editor
// starts with `open -a <app> <path>`, as GitHub Desktop starts it, with no
// dialog. Only a line needs the editor URL, and VS Code asks the owner to
// confirm each such URL until the owner allows local paths.
// Finder only shows an item: `shell.openPath` would run the default app of
// a file (a `.command` file runs in Terminal) or start a folder that is an
// app bundle.

import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  threadHomeAnswerSchema,
} from "@jrnxf/tiller/chat/protocol"
import { app, shell } from "electron"
import { execFile } from "node:child_process"
import {
  access,
  constants,
  lstat,
  open,
  readlink,
  realpath,
  stat,
} from "node:fs/promises"
import { request as httpRequest, type IncomingMessage } from "node:http"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, relative, sep } from "node:path"

import {
  type Editor,
  type OpenInEditorRequest,
  type OpenInEditorResult,
} from "../contract"
import { runnerSocket } from "./bridge"
import { type Feature } from "./feature"

/**
 * The apps of "Open in", in the order of the menu: the editors that Claude
 * Code desktop names, then Finder. Each editor opens a file at a line with
 * `<scheme>://file/<path>:<line>`. The VS Code docs give that form, and Zed
 * parses it (`crates/zed/src/zed/open_listener.rs`). No source gives the
 * form of Cursor: it is assumed from the VS Code fork.
 */
const EDITORS = [
  { id: "vscode", scheme: "vscode" },
  { id: "vscode-insiders", scheme: "vscode-insiders" },
  { id: "cursor", scheme: "cursor" },
  { id: "zed", scheme: "zed" },
] as const

const FINDER = "finder"
/** `open` of macOS, by its full path, so no `PATH` entry can stand in. */
const OPEN = "/usr/bin/open"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_PATH = 4096
const MAX_LINE = 10_000_000
const CALL_TIMEOUT_MS = 5000
/** The thread list of a busy runner is large, but not this large. */
const MAX_ANSWER_BYTES = 32 * 1024 * 1024

type Refusal = { ok: false; code: string }

function refuse(code: string): Refusal {
  console.warn(`[editor] opened nothing: ${code}`)
  return { ok: false, code }
}

/** The app that opens a scheme, or null when none does. */
async function appOf(
  scheme: string,
): Promise<{ name: string; path: string; icon: string | null } | null> {
  try {
    const info = await app.getApplicationInfoForProtocol(`${scheme}://`)
    const icon = info.icon.isEmpty()
      ? null
      : info.icon.resize({ width: 32, height: 32 }).toDataURL()
    return { name: info.name, path: info.path, icon }
  } catch {
    return null
  }
}

/**
 * The installed editors, then Finder. Two schemes that one app opens show
 * once, under the name of that app: a VS Code fork may take `vscode://`.
 */
export async function listEditors(): Promise<Editor[]> {
  const found = await Promise.all(EDITORS.map((editor) => appOf(editor.scheme)))
  const seen = new Set<string>()
  const editors: Editor[] = []
  for (const [i, editor] of EDITORS.entries()) {
    const info = found[i]
    if (info === null || info === undefined || seen.has(info.path)) continue
    seen.add(info.path)
    editors.push({ id: editor.id, name: info.name, icon: info.icon })
  }
  editors.push({ id: FINDER, name: "Finder", icon: null })
  return editors
}

/** The request, or null when the window sent something else. */
function readRequest(raw: unknown): OpenInEditorRequest | null {
  if (typeof raw !== "object" || raw === null) return null
  const { thread, editor, path, line, base } = raw as Record<string, unknown>
  if (typeof thread !== "string" || !UUID.test(thread)) return null
  if (typeof editor !== "string") return null
  if (
    path !== undefined &&
    (typeof path !== "string" ||
      path === "" ||
      path.length > MAX_PATH ||
      path.includes("\0"))
  ) {
    return null
  }
  if (
    line !== undefined &&
    (typeof line !== "number" ||
      !Number.isInteger(line) ||
      line < 1 ||
      line > MAX_LINE)
  ) {
    return null
  }
  if (base !== undefined && base !== "top" && base !== "folder") return null
  return { thread, editor, path, line, base }
}

/** A `GET` on the socket of the runner of this Mac. */
function readRunner(path: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      socketPath: runnerSocket(),
      method: "GET",
      path,
      headers: {
        [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
        accept: "application/json",
      },
      agent: false,
    })
    const timer = setTimeout(() => {
      request.destroy(new Error(`no answer in ${CALL_TIMEOUT_MS}ms`))
    }, CALL_TIMEOUT_MS)
    request.on("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
    request.on("response", (answer: IncomingMessage) => {
      const chunks: Buffer[] = []
      let size = 0
      answer.on("data", (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_ANSWER_BYTES) {
          request.destroy(new Error("the answer is too large"))
          return
        }
        chunks.push(chunk)
      })
      answer.on("end", () => {
        clearTimeout(timer)
        if (answer.statusCode !== 200) {
          reject(new Error(`the runner answered ${answer.statusCode}`))
          return
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")))
        } catch (error) {
          reject(error)
        }
      })
    })
    request.end()
  })
}

/**
 * The folder of a thread of the runner of this Mac, or a refusal code. With
 * `project`, a thread in a worktree gives the main checkout of its
 * repository. The runner writes the path of the worktree and refuses it from
 * a client. An app names the folder of a thread itself when it starts one.
 */
async function folderOf(
  thread: string,
  of: "thread" | "project" = "thread",
): Promise<string | Refusal> {
  let body: unknown
  try {
    body = await readRunner("/v1/threads")
  } catch {
    return refuse("runner_unreachable")
  }
  const threads = (body as { threads?: unknown } | null)?.threads
  if (!Array.isArray(threads)) return refuse("runner_unreachable")
  const summary = (threads as unknown[]).find(
    (one) => (one as { id?: unknown } | null)?.id === thread,
  ) as
    | { place?: { folder?: unknown; worktree?: { main?: unknown } } }
    | undefined
  if (summary === undefined) return refuse("thread_not_here")
  const { place } = summary
  const folder =
    of === "project" && place?.worktree !== undefined
      ? place.worktree.main
      : place?.folder
  if (typeof folder !== "string" || !isAbsolute(folder)) {
    return refuse("no_folder")
  }
  return folder
}

/**
 * The top of the work tree of a thread folder. The rule: walk up from the
 * thread folder to the first folder with a `.git` that git would read (see
 * gitEntry). Git passes over a stray `.git` below the real top, such as
 * a dangling link or an empty folder, and a walk that stopped there would
 * make each Changes row resolve from the wrong folder. Git stops with an
 * error at a `.git` file that it cannot read, such as an empty file. The
 * walk passes over that file too, and the thread has no Changes rows. If
 * the folder with `.git` is the home folder or above it, the top is the
 * thread folder. If a folder from there down to the thread folder has an
 * owner other than this user or root, is writable by group or others, or
 * has the sticky bit, the top is the thread folder too. It applies with or
 * without a repository: a "Choose a folder" thread has none, and its
 * Changes paths start at the git top too.
 *
 * topOf gives two folders. `git` is the folder that holds the `.git`, or
 * the thread folder when there is none. Git names each Changes path from
 * there, so `base: "top"` reads a path from `git`. `top` is the folder
 * that the real path must stay inside. A thread in `~/proj` under a
 * `~/.git` of dotfiles gets `git` `~` and `top` `~/proj`: the row
 * `proj/a.ts` opens, and the row `.zshrc` (`~/.zshrc`) opens nothing. A
 * thread folder that is the home folder, with a `.git` there, gets the
 * home folder as its top. It runs no git: a repository can set a program
 * in its config.
 */
async function topOf(folder: string): Promise<{ git: string; top: string }> {
  let home = homedir()
  try {
    home = await realpath(home)
  } catch {
    // No real path: compare the path as it is.
  }
  for (let dir = folder; ; dir = dirname(dir)) {
    if (await gitEntry(join(dir, ".git"))) {
      const wide = !inside(dir, home) && (await unshared(dir, folder))
      return { git: dir, top: wide ? dir : folder }
    }
    if (dirname(dir) === dir) return { git: folder, top: folder }
  }
}

/** The real path of a folder, or a refusal when no folder is there. */
async function realFolderOf(folder: string): Promise<string | Refusal> {
  try {
    const real = await realpath(folder)
    if ((await stat(real)).isDirectory()) return real
  } catch {
    // Gone, or not readable: the same refusal.
  }
  return refuse("folder_gone")
}

/** The most bytes git reads of a `.git` file (`read_gitfile_gently`). */
const GITFILE_MAX = 1 << 20

/** The most bytes read of a `commondir` file, which holds one path. */
const COMMONDIR_MAX = 4096

/** The bytes of `HEAD` that git reads (`validate_headref`). */
const HEAD_MAX = 255

/**
 * True when git would take `entry`, a `.git` path, as a repository, as
 * `setup_git_directory_gently_1` in git's `setup.c` does. A folder must
 * pass gitDirectory. A file must be a regular file that starts with
 * `gitdir: ` and names a folder that passes gitDirectory, with a relative
 * path read from the folder of the file (`read_gitfile_gently`). A link
 * counts as what it leads to, as git's `stat` does. It runs no git.
 */
async function gitEntry(entry: string): Promise<boolean> {
  let info
  try {
    info = await stat(entry)
  } catch {
    return false
  }
  if (info.isDirectory()) return gitDirectory(entry)
  if (!info.isFile() || info.size === 0 || info.size > GITFILE_MAX) {
    return false
  }
  const text = await readStart(entry, GITFILE_MAX)
  if (text?.startsWith("gitdir: ") !== true) return false
  const named = text.slice("gitdir: ".length).replace(/[\r\n]+$/, "")
  if (named === "") return false
  return gitDirectory(isAbsolute(named) ? named : join(dirname(entry), named))
}

/**
 * True when `dir` passes `is_git_directory` in git's `setup.c`: `HEAD`
 * holds a valid ref, and `objects` and `refs` are folders that this user
 * can enter under the common folder. A linked worktree names its common
 * folder in a `commondir` file, relative to `dir` or absolute.
 */
async function gitDirectory(dir: string): Promise<boolean> {
  if (!(await validHead(join(dir, "HEAD")))) return false
  let common = dir
  const named = await readStart(join(dir, "commondir"), COMMONDIR_MAX)
  if (named !== undefined) {
    const path = named.trimEnd()
    if (path === "") return false
    common = isAbsolute(path) ? path : join(dir, path)
  } else if (await exists(join(dir, "commondir"))) {
    return false
  }
  for (const name of ["objects", "refs"]) {
    try {
      await access(join(common, name), constants.X_OK)
    } catch {
      return false
    }
  }
  return true
}

/**
 * True when `head` passes `validate_headref` in git's `setup.c`: a link
 * into `refs/`, a file that starts with `ref:` and names a path in
 * `refs/`, or a file that starts with an object id (SHA-1 or SHA-256). A
 * link to any other place fails, as it does in git.
 */
async function validHead(head: string): Promise<boolean> {
  try {
    if ((await lstat(head)).isSymbolicLink()) {
      return (await readlink(head)).startsWith("refs/")
    }
  } catch {
    return false
  }
  const text = await readStart(head, HEAD_MAX)
  if (text === undefined) return false
  if (text.startsWith("ref:")) {
    return text.slice("ref:".length).trimStart().startsWith("refs/")
  }
  return /^(?:[0-9a-f]{64}|[0-9a-f]{40})/i.test(text)
}

/**
 * The first `max` bytes of a regular file as text, or undefined if it is
 * no regular file or cannot be read. It opens with `O_NONBLOCK` and checks
 * the type of what it opened, so a FIFO that another user put in a shared
 * folder cannot hang the main process.
 */
async function readStart(
  path: string,
  max: number,
): Promise<string | undefined> {
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
    const info = await file.stat()
    if (!info.isFile()) return undefined
    const size = Math.min(info.size, max)
    const buffer = Buffer.alloc(size)
    const { bytesRead } = await file.read(buffer, 0, size, 0)
    return buffer.subarray(0, bytesRead).toString("utf8")
  } catch {
    return undefined
  } finally {
    await file?.close()
  }
}

/** True when a path exists, as a link too. */
async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

/**
 * The mode bits that narrow the top: group write, other write and the
 * sticky bit. The sticky bit gives no write access by itself. It marks a
 * folder that many users share, such as `/private/tmp`, so it only narrows
 * the top.
 */
const SHARED_BITS = 0o1022

/**
 * True when each folder from `from` down to `to`, both included, has this
 * user or root as its owner and no bit of SHARED_BITS. Another user can add
 * a `.git` to a folder that they own, with any mode, or to one that group
 * or others can write, such as `/private/tmp` or `/Users/Shared` (mode
 * 1777). OpenSSH refuses an `authorized_keys` file in a similar way
 * (StrictModes, `safe_path` in `misc.c`). These checks do not stop other
 * users where an ACL lets them write, or on an external disk that ignores
 * owners. They do not stop the agent of the thread, which runs as this
 * user. ACLs are not read. With no uid, it gives false. It reads each
 * folder with `stat`, as `safe_path` does: each one is a part of a real
 * path, and a part that becomes a link later reads as the folder that the
 * path now leads to.
 */
async function unshared(from: string, to: string): Promise<boolean> {
  const user = process.getuid?.()
  if (user === undefined) return false
  for (let dir = to; ; dir = dirname(dir)) {
    try {
      const { mode, uid } = await stat(dir)
      if ((mode & SHARED_BITS) !== 0) return false
      if (uid !== user && uid !== 0) return false
    } catch {
      return false
    }
    if (dir === from) return true
    if (dirname(dir) === dir) return false
  }
}

/** True when `path` is `root` or inside it. Both are real paths. */
function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  )
}

/**
 * The editor URL of a file at a line. Each part of the real path is
 * encoded, so a `#`, a `?` or a `%` in a name stays part of the path and
 * opens that file.
 */
function editorUrl(scheme: string, path: string, line: number): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/")
  return `${scheme}://file${encoded}:${line}`
}

/** Starts an app on a path with `open -a`: an argument list, no shell. */
function launch(appPath: string, target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      OPEN,
      ["-a", appPath, target],
      { timeout: CALL_TIMEOUT_MS },
      (error) => {
        if (error === null) resolve()
        else reject(error)
      },
    )
  })
}

export async function openInEditor(raw: unknown): Promise<OpenInEditorResult> {
  const request = readRequest(raw)
  if (request === null) return refuse("request_invalid")
  const editor = EDITORS.find((one) => one.id === request.editor)
  if (editor === undefined && request.editor !== FINDER) {
    return refuse("editor_unknown")
  }
  const folder = await folderOf(request.thread)
  if (typeof folder !== "string") return folder
  const realFolder = await realFolderOf(folder)
  if (typeof realFolder !== "string") return realFolder
  const { git, top } = await topOf(realFolder)
  let target = realFolder
  if (request.path !== undefined) {
    const base = request.base === "top" ? git : realFolder
    const asked = isAbsolute(request.path)
      ? request.path
      : join(base, request.path)
    let isFolder: boolean
    try {
      target = await realpath(asked)
      isFolder = (await stat(target)).isDirectory()
    } catch {
      return refuse("file_gone")
    }
    if (!inside(top, target)) return refuse("outside_the_folder")
    // A link or a Changes row names a file. A folder, or a workspace file,
    // opens in the editor as a workspace, with its tasks and settings.
    if (isFolder) return refuse("not_a_file")
    if (
      editor !== undefined &&
      target.toLowerCase().endsWith(".code-workspace")
    ) {
      return refuse("workspace_file")
    }
  }
  // The checks above read the disk, then the app opens the path. A symbolic
  // link that the agent swaps in between can still point the app elsewhere.
  // The window cannot do that swap: only a process that writes the work tree.
  if (editor === undefined) {
    shell.showItemInFolder(target)
    console.log("[editor] showed an item in Finder")
    return { ok: true }
  }
  const found = await appOf(editor.scheme)
  if (found === null || !isAbsolute(found.path)) {
    return refuse("editor_missing")
  }
  let appPath: string
  try {
    appPath = await realpath(found.path)
  } catch {
    return refuse("editor_missing")
  }
  // An app inside the top is a file that the agent can write. The check
  // reads the real path: `/tmp` is a link to `/private/tmp`.
  if (inside(top, appPath)) return refuse("editor_in_the_folder")
  // VS Code reads each part between two `:` that is a number as the line
  // (`/web/b:7:3` reads as `/web/b` at line 7, `parseLineAndColumnAware`),
  // so a path with a `:` opens with no line.
  const line = target.includes(":") ? undefined : request.line
  try {
    if (line === undefined) await launch(appPath, target)
    else {
      await shell.openExternal(editorUrl(editor.scheme, target, line))
    }
  } catch {
    return refuse("editor_failed")
  }
  // The id of the editor only: a path names the owner's projects.
  console.log(
    `[editor] opened ${request.path === undefined ? "a folder" : "a file"} in ${editor.id}`,
  )
  return { ok: true }
}

/**
 * Shows the own folder of a thread with no folder in Finder. The path comes
 * from the runner, which gives none through a link.
 */
export async function showThreadHome(
  thread: unknown,
): Promise<OpenInEditorResult> {
  if (typeof thread !== "string" || !UUID.test(thread)) {
    return refuse("request_invalid")
  }
  let body: unknown
  try {
    body = await readRunner(`/v1/threads/${thread}/home`)
  } catch {
    return refuse("runner_unreachable")
  }
  const answer = threadHomeAnswerSchema.safeParse(body)
  if (!answer.success) return refuse("runner_unreachable")
  const path = answer.data.home?.path
  if (path === undefined || !isAbsolute(path)) return refuse("folder_gone")
  shell.showItemInFolder(path)
  console.log("[editor] showed the folder of a thread in Finder")
  return { ok: true }
}

/**
 * Shows the folder of the project of a thread in Finder, for "Open folder"
 * of the project menu. The window names the thread and nothing else, so it
 * cannot name a path, a file or an app.
 */
export async function showProjectFolder(
  thread: unknown,
): Promise<OpenInEditorResult> {
  if (typeof thread !== "string" || !UUID.test(thread)) {
    return refuse("request_invalid")
  }
  const folder = await folderOf(thread, "project")
  if (typeof folder !== "string") return folder
  const target = await realFolderOf(folder)
  if (typeof target !== "string") return target
  shell.showItemInFolder(target)
  console.log("[editor] showed the folder of a project in Finder")
  return { ok: true }
}

export const editorFeature: Feature = {
  name: "editor",
  handlers: {
    listEditors: () => listEditors(),
    openInEditor: (_context, request) => openInEditor(request),
    showThreadHome: (_context, thread) => showThreadHome(thread),
    showProjectFolder: (_context, thread) => showProjectFolder(thread),
  },
}
