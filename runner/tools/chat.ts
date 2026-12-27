// chat.show on the runner (runner spec 5.10, issue 11): the agent shows a
// file of a folder of its thread to the owner. The runner stores the file
// with the limits of an upload, and writes a `chat.show` entry with its
// reference at the tool call. The model gets one line back, never the bytes.
//
// The model picks the path, so the tool reads only a plain file whose real
// path is inside a folder of the thread (the folder of its place, and its
// `threads/<thread>/files` when that is a real folder at its own path):
// 1. The folders and the path go through `realpath`, so `../`, an absolute
//    path, a link and a link to a folder all end at the real file. A real
//    path outside each folder is refused. A folder that holds the home
//    folder, the temp folder or the data folder of the runner (`/`,
//    `/Users`, `/private` too) is no folder of a thread. On macOS neither
//    is `/System/Volumes/Data`, or any folder in `/var/folders` (the temp
//    folders and caches of each user), but a folder in the temp folder of
//    this user is.
// 2. The open of that real path follows no link in any part of it: on macOS
//    with `O_NOFOLLOW_ANY`. So a folder of the path swapped for a link after
//    the check fails the open. On Linux, which has no such flag, the kernel
//    path of the open file (`/proc/self/fd`) must be inside the folder.
//    The open takes `O_NONBLOCK` too, so a FIFO does not hang it.
// 3. The open file must be a plain file with one link: a hard link can name
//    a file of another folder, and a FIFO or a device is not a file.
// The bytes come from the open file only, never from the path again.

import { plainName } from "@jrnxf/tiller/chat/server"
import { execFile } from "node:child_process"
import { constants } from "node:fs"
import { open, readlink, realpath, type FileHandle } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, isAbsolute, resolve, sep } from "node:path"
import { promisify } from "node:util"
import { z } from "zod"

import { attachmentLimits, MIB } from "../attachments/limits"
import { AttachmentRefused } from "../attachments/store"
import { defineTool, fail, ok, type ThreadTool } from "./tool"

import type { ChatShowEvent, Entry } from "@jrnxf/tiller/chat/protocol"

/** The longest caption, in characters, as on the host. */
export const CAPTION_LENGTH = 200

/**
 * The macOS open flag that refuses a link in any part of the path. Bun's
 * `constants` lack it. It and `O_NOFOLLOW` together give EINVAL.
 */
const O_NOFOLLOW_ANY = 0x20000000

export const OUTSIDE = "The file is outside the folder of this thread."
export const NO_FOLDER =
  "This thread has no folder, so it can show no file. Start a thread in a folder to show a file."
export const NOT_A_FILE =
  "The path names no file: it is a folder or a special file."
const HARD_LINK =
  "The file has more than one hard link, so it may be a file of another folder. Copy it into the folder of this thread, then show the copy."
const NO_SUCH = "No file is at this path."
const LOOP = "The path has a loop of links, so it names no file."
export const NO_TEMP =
  "The runner could not read its temp folder (getconf DARWIN_USER_TEMP_DIR), so it shows no file."
export const NO_GUARD =
  "The runner could not find its home, temp or data folder, so it shows no file."
const NO_PROC =
  "The runner could not check where the open file is (/proc/self/fd), so it shows no file."

/** The chunk of one read of the file. */
const CHUNK = 256 * 1024

const input = z.object({
  path: z
    .string()
    .min(1)
    .max(4096)
    .refine((path) => !path.includes("\0"), "A path has no NUL character.")
    .describe(
      "The file to show: a path inside the folder of this thread, relative to the folder where you work or absolute.",
    ),
  caption: z
    .string()
    .trim()
    .min(1)
    .max(CAPTION_LENGTH)
    .optional()
    .describe("One line that the owner reads under the file."),
})

/** Whether `path` is a real path strictly inside the real folder `root`. */
function inside(root: string, path: string): boolean {
  const base = root.endsWith(sep) ? root : root + sep
  return path.startsWith(base) && path.length > base.length
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code
}

/** A refusal for a file error, or null for an error that is not one. */
function refusalOf(error: unknown): string | null {
  const code = codeOf(error)
  switch (code) {
    case undefined:
      return null
    // A link in a part of the path, from a swap after the check.
    case "ELOOP":
      return OUTSIDE
    case "ENOENT":
    case "ENOTDIR":
      return NO_SUCH
    case "EACCES":
    case "EPERM":
      return "The runner may not read this file."
    // A socket, or another file that has no open.
    case "EOPNOTSUPP":
    case "ENXIO":
    case "ENODEV":
      return NOT_A_FILE
    default:
      return `The runner could not read this file (${code}).`
  }
}

/** The real path of `path`, or null when no folder is there. */
async function realOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch (error) {
    if (refusalOf(error) !== null) return null
    throw error
  }
}

/**
 * The real temp folder of the user on macOS, `/var/folders/<a>/<b>/T`, from
 * `confstr(_CS_DARWIN_USER_TEMP_DIR)`. `tmpdir()` reads `TMPDIR`, which a
 * start over ssh or from a bare shell does not set. Null when it fails. It
 * runs at each show, in about 5ms.
 */
async function darwinUserTemp(): Promise<string | null> {
  try {
    const { stdout } = await promisify(execFile)(
      "/usr/bin/getconf",
      ["DARWIN_USER_TEMP_DIR"],
      // A hung getconf gives null too, so the show is refused. SIGKILL stops
      // a child that ignores SIGTERM.
      { encoding: "utf8", timeout: 2_000, killSignal: "SIGKILL" },
    )
    const temp = stdout.trim()
    return isAbsolute(temp) ? await realOrNull(temp) : null
  } catch {
    return null
  }
}

export type Guards = {
  /** The real folders that no folder of a thread may be or hold. */
  held: string[]
  /** On macOS, the real temp folder of this user: see `isGuarded`. */
  userTemp: string | null
}

/**
 * The macOS volume that holds the data of each user. Its folders reach the
 * same files as `/Users` and `/private`, through firmlinks.
 */
const DARWIN_DATA = "/System/Volumes/Data"

/** The macOS folder that holds the temp folders and caches of each user. */
const DARWIN_USER_FOLDERS = "/private/var/folders"

/**
 * The guards of the folders of a thread: the home folder, the temp folder
 * and the data folder of the runner. On macOS also the folder of the temp
 * folder of this user (`<folder>/T` in `/var/folders`), and each guard as a
 * path through the data volume, so a guard does not depend on how
 * `realpath` maps a firmlink. The data volume holds each of them, so it is
 * refused too. A refusal for the agent when one of these folders has no
 * real path, or getconf fails.
 */
async function guardsOf(data: string): Promise<Guards | string> {
  const held = [
    await realOrNull(homedir()),
    await realOrNull(tmpdir()),
    await realOrNull(data),
  ]
  if (held.some((path) => path === null)) return NO_GUARD
  const real = held.filter((path) => path !== null)
  if (process.platform !== "darwin") return { held: real, userTemp: null }
  const userTemp = await darwinUserTemp()
  if (userTemp === null) return NO_TEMP
  real.push(dirname(userTemp))
  const throughData = real.map((path) => DARWIN_DATA + path)
  return { held: [...real, ...throughData], userTemp }
}

/**
 * Whether a real folder may not be a folder of a thread: it is `/`, it is
 * or holds a held folder, or on macOS it is in `/var/folders` and not
 * inside the temp folder of this user.
 */
export function isGuarded(path: string, guards: Guards): boolean {
  if (path === sep) return true
  if (guards.held.some((one) => path === one || inside(path, one))) return true
  const temp = guards.userTemp
  if (temp === null) return false
  // The path through the data volume is defense in depth: `realpath` maps
  // it to `/private/var/folders` today, so no real path reaches it.
  const userFolders = [DARWIN_USER_FOLDERS, DARWIN_DATA + DARWIN_USER_FOLDERS]
  const inUserFolders = userFolders.some((one) => inside(one, path))
  return inUserFolders && !inside(temp, path)
}

/**
 * The real folders of the thread that exist and are not guarded, or the
 * refusal of `guardsOf`.
 */
async function realFolders(
  folders: readonly string[],
  data: string,
): Promise<string[] | string> {
  const guards = await guardsOf(data)
  if (typeof guards === "string") return guards
  const real: string[] = []
  for (const folder of folders) {
    if (!isAbsolute(folder)) continue
    const path = await realOrNull(folder)
    if (path === null || isGuarded(path, guards)) continue
    real.push(path)
  }
  return real
}

type Opened =
  | { ok: true; handle: FileHandle; real: string; size: number }
  | { ok: false; message: string }

/** Opens `real` with no link followed in any part of it, as a plain read. */
function openNoLink(real: string): Promise<FileHandle> {
  const flags = constants.O_RDONLY | constants.O_NONBLOCK
  if (process.platform === "darwin") return open(real, flags | O_NOFOLLOW_ANY)
  if (process.platform === "linux") {
    return open(real, flags | constants.O_NOFOLLOW)
  }
  throw new Error(`chat.show does not run on ${process.platform}.`)
}

/**
 * Opens the file at `path` (relative to `cwd`) when its real path is inside
 * one of `roots`, with the checks of the head of this file. The caller
 * closes the handle.
 */
async function openInside(
  roots: readonly string[],
  cwd: string,
  path: string,
): Promise<Opened> {
  if (roots.length === 0) return { ok: false, message: NO_FOLDER }
  let real: string
  try {
    real = await realpath(resolve(cwd, path))
  } catch (error) {
    // Here a loop, not a swap: the open has not run.
    if (codeOf(error) === "ELOOP") return { ok: false, message: LOOP }
    const message = refusalOf(error)
    if (message === null) throw error
    return { ok: false, message }
  }
  if (roots.includes(real)) return { ok: false, message: NOT_A_FILE }
  const root = roots.find((one) => inside(one, real))
  if (root === undefined) return { ok: false, message: OUTSIDE }
  let handle: FileHandle
  try {
    handle = await openNoLink(real)
  } catch (error) {
    const message = refusalOf(error)
    if (message === null) throw error
    return { ok: false, message }
  }
  try {
    const opened = await handle.stat()
    if (!opened.isFile()) return await closed(handle, NOT_A_FILE)
    if (opened.nlink !== 1) return await closed(handle, HARD_LINK)
    // Linux has no O_NOFOLLOW_ANY: the kernel names the file that is open.
    if (process.platform === "linux") {
      const named = await readlink(`/proc/self/fd/${handle.fd}`).catch(
        () => null,
      )
      if (named === null) return await closed(handle, NO_PROC)
      if (!inside(root, named)) return await closed(handle, OUTSIDE)
    }
    return { ok: true, handle, real, size: opened.size }
  } catch (error) {
    await handle.close()
    const message = refusalOf(error)
    if (message === null) throw error
    return { ok: false, message }
  }
}

async function closed(handle: FileHandle, message: string): Promise<Opened> {
  await handle.close()
  return { ok: false, message }
}

/** The bytes of the distinct files that the thread showed. */
function shownBytes(log: readonly Entry[] | null): number {
  const files = new Map<string, number>()
  for (const entry of log ?? []) {
    const event = entry.event as Partial<ChatShowEvent> & { type: string }
    if (event.type === "chat.show" && event.file !== undefined) {
      files.set(event.file.id, event.file.bytes)
    }
  }
  let total = 0
  for (const bytes of files.values()) total += bytes
  return total
}

/**
 * The bytes kept for the shows that run now, per thread: two calls at once
 * must not both pass the total. The host locks the chat for the same check.
 */
const reserved = new Map<string, number>()

/** Keeps `bytes` of the total of `thread` until the release. */
function reserve(thread: string, bytes: number): () => void {
  reserved.set(thread, (reserved.get(thread) ?? 0) + bytes)
  let released = false
  return () => {
    if (released) return
    released = true
    const left = (reserved.get(thread) ?? 0) - bytes
    if (left > 0) reserved.set(thread, left)
    else reserved.delete(thread)
  }
}

/**
 * The bytes of the open file as a stream of at most `size` bytes. A file
 * that grew after the check fails the stream with `AttachmentRefused`, so
 * the put throws and keeps no file and no row. It reads at most one byte
 * past `size`.
 */
function streamOf(
  handle: FileHandle,
  size: number,
): ReadableStream<Uint8Array> {
  let read = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      // Up to one byte past `size`, so a file that grew shows it.
      const want = Math.min(CHUNK, size + 1 - read)
      const buffer = new Uint8Array(want)
      const { bytesRead } = await handle.read(buffer, 0, want, null)
      if (bytesRead === 0) {
        controller.close()
        return
      }
      read += bytesRead
      if (read > size) {
        controller.error(
          new AttachmentRefused(
            "file_too_large",
            "it grew while the runner read it.",
          ),
        )
        return
      }
      controller.enqueue(buffer.subarray(0, bytesRead))
    },
  })
}

/**
 * Why a file of this size is not shown, or null. `shown` counts the files
 * that the thread showed and the shows that run now.
 */
function tooLarge(size: number, name: string, shown: number): string | null {
  if (size > attachmentLimits.fileBytes) {
    return `${name} was not shown: a file can be at most ${attachmentLimits.fileBytes / MIB} MiB.`
  }
  const limit = attachmentLimits.chatFileBytes
  if (shown + size > limit) {
    return `${name} was not shown: the files that a thread shows can be at most ${limit / MIB} MiB in all, and this thread showed or is showing ${(shown / MIB).toFixed(1)} MiB.`
  }
  return null
}

export const chatShow = defineTool({
  name: "show",
  description: `Show a file of the folder of this thread to the owner in the chat. An image (PNG, JPEG, GIF or WebP, from its bytes) shows inline with the caption, and any other file as a download: an .html file shows as a page. Only the owner sees it: you get one line back, not the file. An image can be at most ${attachmentLimits.imageBytes / MIB} MiB, another file at most ${attachmentLimits.fileBytes / MIB} MiB, and the files that a thread shows at most ${attachmentLimits.chatFileBytes / MIB} MiB in all.`,
  input,
  // The file goes to the owner: into the store of this Mac, and to the hub
  // with the copy of the thread (runner spec 5.9 and 5.10).
  changes: false,
  async handler({ path, caption }, { caller, runner, toolUseId }) {
    const folders = await runner.shows.folders(caller.thread)
    const roots = await realFolders(folders.roots, folders.data)
    if (typeof roots === "string") return fail(roots)
    const opened = await openInside(roots, folders.cwd, path)
    if (!opened.ok) return fail(opened.message)
    // The agent picks the name, so the owner sees each character of it
    // (`plainName`, runner spec 5.9).
    const name = plainName(basename(opened.real))
    const { size } = opened
    const thread = caller.thread
    const empty = `${name} is empty, so it has nothing to show.`
    let release: (() => void) | null = null
    try {
      let stored
      try {
        if (size === 0) return fail(empty)
        // No await between the check and the reserve.
        const busy =
          shownBytes(runner.log(thread)) + (reserved.get(thread) ?? 0)
        const over = tooLarge(size, name, busy)
        if (over !== null) return fail(over)
        release = reserve(thread, size)
        stored = await runner.shows.put(streamOf(opened.handle, size), name)
      } catch (error) {
        if (error instanceof AttachmentRefused) {
          return fail(`${name} was not shown: ${error.message}`)
        }
        throw error
      } finally {
        await opened.handle.close()
      }
      const event: ChatShowEvent = {
        type: "chat.show",
        // Claude Code always sends the id of the call. Another client may not:
        // the entry then has an id of its own, at no call.
        toolUseId: toolUseId ?? `show_${crypto.randomUUID()}`,
        file: {
          id: stored.id,
          name: stored.name,
          kind: stored.kind,
          bytes: stored.bytes,
        },
        caption: caption ?? null,
      }
      const recorded = await runner.shows.record(
        caller.thread,
        caller.turn,
        event,
      )
      if (!recorded) {
        await runner.shows.discard(stored)
        return fail("The calling turn ended.")
      }
      return ok(`Shown to the owner: ${name}`)
    } finally {
      release?.()
    }
  },
})

export const chatTools: readonly ThreadTool[] = [chatShow]
