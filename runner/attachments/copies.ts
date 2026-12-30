// The copies of the attachments that a driver gets (runner issue 10, spec
// 5.9, "What the driver gets"). The agent reads, changes or removes its
// copy, and the stored file stays as it was (rule 8). Each copy is
// `threads/<thread>/files/<first 12 hex of the id>/<name>` of the data
// folder. A copy is a clone where the file system has one (APFS, btrfs,
// xfs), so it costs no space, and a plain copy of the bytes elsewhere
// (`./copy-at.ts`).
//
// The runner reads only the stored file. `read` of a driver file reads the
// bytes from the store, never from the copy: the agent can replace its copy
// with a link to any file, or with a larger file.
//
// The agent can write in the folder of the copies (the Bash sandbox of
// Claude Code lets it write in `additionalDirectories`), and the runner runs
// outside the sandbox. So the runner never writes or removes through a link
// that the agent made: a copy goes only into a folder whose real path is
// its own path, and the remove of a thread takes a link away, never what it
// names. A file that gets no copy goes to the agent with no path.
//
// A looping shell of the agent can swap the folder of a copy for a link
// between the check and the copy (issue 20). So the runner opens the folder
// with no link followed, checks the path of the open folder, and copies
// into it by its descriptor (`./copy-at.ts`), never by its path.
import { constants } from "node:fs"
import {
  lstat,
  mkdir,
  open,
  realpath,
  rm,
  rmdir,
  type FileHandle,
} from "node:fs/promises"
import { extname, join } from "node:path"

import { folderCalls, type FolderCalls } from "./copy-at"
import { isAttachmentId, type AttachmentStore } from "./store"

import type { AttachmentRef } from "@jrnxf/tiller/chat/protocol"

import type { DriverFile } from "../queue/types"

/** The folder of the folders of the threads, in the data folder. */
export const THREADS_FOLDER = "threads"

/** The folder of the copies of one thread, in the folder of the thread. */
export const FILES_FOLDER = "files"

/** The longest name of a file on APFS and most other file systems, in bytes. */
const NAME_BYTES = 255

/** The longest extension that a cut of a long name keeps. */
const EXTENSION_BYTES = 32

const THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type AttachmentCopies = {
  /**
   * The folder of the copies of a thread. The Claude driver passes it in
   * `additionalDirectories`, so the agent reads a copy in each mode.
   */
  folder(thread: string): string
  /**
   * The copy of each file, in the order of the refs, with the media type of
   * each image. It makes the copy of an id and a name one time: a later
   * message with the same file gets the same copy, as the agent left it.
   * It throws when the store lost a file.
   */
  files(thread: string, refs: readonly AttachmentRef[]): Promise<DriverFile[]>
  /** Removes the copies of a thread (spec 5.9, "The sweep"). */
  remove(thread: string): Promise<void>
  /**
   * The real path of the folder of the copies of a thread, or null when it
   * is missing or a link of the agent is in a part of its path. It makes
   * nothing, so a link at `threads/<thread>` gets no folder in its target.
   */
  realFolder(thread: string): Promise<string | null>
}

export type AttachmentCopiesOptions = {
  /** The data folder of the runner. */
  folder: string
  store: AttachmentStore
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8")
}

/**
 * The name of a copy. The upload takes up to 255 characters with no `/`
 * and no control character (`./limits.ts`), so a name never leaves its
 * folder. `.` and `..` name a folder, not a file. A name of over 255 bytes
 * loses the end of its stem and keeps its extension, so the file system
 * takes it.
 */
export function copyName(name: string): string {
  const safe = name === "." || name === ".." ? name.replaceAll(".", "_") : name
  if (byteLength(safe) <= NAME_BYTES) return safe
  const found = extname(safe)
  const extension = byteLength(found) <= EXTENSION_BYTES ? found : ""
  const stem = Array.from(safe.slice(0, safe.length - extension.length))
  while (stem.length > 0 && byteLength(stem.join("") + extension) > NAME_BYTES)
    stem.pop()
  return stem.join("") + extension
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code
}

/** What is at a path, with no link followed. */
async function kindAt(path: string): Promise<"none" | "folder" | "other"> {
  try {
    // A link counts as "other": the copy is the agent's, whatever it made
    // of it, and a folder that is a link is no folder of the runner.
    const stat = await lstat(path)
    return stat.isDirectory() ? "folder" : "other"
  } catch (error) {
    // ENOTDIR: a file in place of a folder above it.
    if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return "none"
    throw error
  }
}

/**
 * An error of a path that the agent changed during the call: it removed a
 * folder, or put a file or a link in its place.
 */
function changed(error: unknown): boolean {
  const code = codeOf(error)
  return (
    code === "ENOENT" ||
    code === "ENOTDIR" ||
    code === "EINVAL" ||
    code === "ELOOP" ||
    code === "EEXIST"
  )
}

/**
 * Makes a folder of copies and opens it, when it is a real folder at its
 * own path. A file or a link that the agent put in its place gives null,
 * and the runner writes nothing there.
 */
async function openOwnFolder(
  dir: string,
  expected: string,
  calls: FolderCalls,
): Promise<FileHandle | null> {
  let handle: FileHandle
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    // O_NOFOLLOW: a link at `<12 hex>` fails. O_DIRECTORY: so does a file.
    handle = await open(
      dir,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    )
  } catch (error) {
    if (changed(error)) return null
    throw error
  }
  // The check comes after the open, and reads the path of the open folder
  // from the kernel, not the path again. A link at `files` or above it
  // that came and went gives the path of the folder that the open reached.
  // Two guards hold: the open refuses a link at `<12 hex>`, and the check
  // refuses an open folder that is not at its own path.
  if ((await calls.pathOf(handle.fd)) === expected) return handle
  await handle.close()
  return null
}

export function makeAttachmentCopies(
  options: AttachmentCopiesOptions,
): AttachmentCopies {
  const { store } = options

  function threadFolder(thread: string): string {
    // The thread names a folder: only a uuid does (protocol, `thread`).
    if (!THREAD.test(thread)) throw new Error(`"${thread}" is not a thread id.`)
    return join(options.folder, THREADS_FOLDER, thread)
  }

  function folder(thread: string): string {
    return join(threadFolder(thread), FILES_FOLDER)
  }

  async function copyOf(
    thread: string,
    ref: AttachmentRef,
  ): Promise<DriverFile> {
    if (!isAttachmentId(ref.id))
      throw new Error("An attachment id is not a hash.")
    const opened = await store.open(ref.id)
    if (opened === null) {
      throw new Error(`The file ${ref.name} is gone from the runner.`)
    }
    const { row, file } = opened
    const source = file.name
    if (source === undefined) throw new Error("The stored file has no path.")
    const hex = ref.id.slice(0, 12)
    const dir = join(folder(thread), hex)
    // The real path of the data folder: on macOS the temp folder is a link.
    const expected = join(
      await realpath(options.folder),
      THREADS_FOLDER,
      thread,
      FILES_FOLDER,
      hex,
    )
    const name = copyName(ref.name)
    let path: string | null = null
    let noCopy: DriverFile["noCopy"]
    const calls = folderCalls()
    const handle =
      calls === null ? null : await openOwnFolder(dir, expected, calls)
    if (calls === null) {
      noCopy = "failed"
    } else if (handle === null) {
      noCopy = "blocked"
    } else {
      try {
        // A copy that came first stays, as the agent left it, and a link at
        // the name is never followed. An entry at the name keeps its path.
        const done = await calls.copy(source, handle.fd, name)
        if (typeof done === "object") {
          console.warn(`The copy of an attachment failed: ${done.fault}.`)
          noCopy = "failed"
        } else if (
          done === "copied" ||
          (await kindAt(join(dir, name))) !== "none"
        ) {
          path = join(dir, name)
        } else {
          noCopy = "blocked"
        }
      } finally {
        await handle.close()
      }
    }
    return {
      id: row.id,
      name: ref.name,
      kind: row.kind,
      bytes: row.bytes,
      path,
      ...(noCopy === undefined ? {} : { noCopy }),
      ...(row.mediaType === null ? {} : { mediaType: row.mediaType }),
      ...(row.width === null ? {} : { width: row.width }),
      ...(row.height === null ? {} : { height: row.height }),
      // The size goes first, so a stored file that changed is never read.
      read: async () => {
        const stored = Bun.file(source)
        if (stored.size !== row.bytes) return null
        const bytes = await stored.bytes()
        return bytes.byteLength === row.bytes ? bytes : null
      },
    }
  }

  return {
    folder,
    async realFolder(thread) {
      const expected = join(
        await realpath(options.folder),
        THREADS_FOLDER,
        thread,
        FILES_FOLDER,
      )
      try {
        return (await realpath(folder(thread))) === expected ? expected : null
      } catch (error) {
        const code = codeOf(error)
        if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") {
          return null
        }
        throw error
      }
    },
    async files(thread, refs) {
      const files: DriverFile[] = []
      for (const ref of refs) files.push(await copyOf(thread, ref))
      return files
    },
    async remove(thread) {
      const own = threadFolder(thread)
      const kind = await kindAt(own)
      if (kind === "none") return
      // A link or a file in place of the folder of the thread: `rm` with
      // no `recursive` takes it away, never what a link names.
      if (kind === "other") return rm(own, { force: true })
      // A link at `threads` makes the folder of the thread a real folder
      // somewhere else: the runner removes nothing there.
      const real = join(await realpath(options.folder), THREADS_FOLDER, thread)
      if ((await realpath(own)) !== real) return
      // `rm` removes a link inside the folder, never what it names.
      await rm(join(own, FILES_FOLDER), { recursive: true, force: true })
      // The folder of the thread goes when nothing else is in it.
      await rmdir(own).catch(() => undefined)
    },
  }
}
