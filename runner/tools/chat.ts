// chat.show on the runner (runner spec 5.10, spec of the images in replies
// 4.2): the agent shows an image of a folder of its thread, or of a temp
// folder, to the owner. The runner stores a copy with the limits of an
// upload, and writes a `chat.show` entry with its reference at the tool
// call. The model gets one line back, never the bytes. This call is the one
// way that a file of this machine gets into a reply: no text of a reply
// becomes a file read.
//
// The model picks the path, so the tool reads only a plain file whose real
// path is inside a folder of the thread (the folder of its place, and its
// `threads/<thread>/files` when that is a real folder at its own path) or
// inside a temp folder, where agents save their screenshots:
// 1. The folders and the path go through `realpath`, so `../`, an absolute
//    path, a link and a link to a folder all end at the real file. A real
//    path outside each folder is refused. A folder that holds the home
//    folder, the temp folder or the data folder of the runner (`/`,
//    `/Users`, `/private` too) is no folder of a thread. On macOS neither
//    is `/System/Volumes/Data`, or any folder in `/var/folders` (the temp
//    folders and caches of each user), but a folder in the temp folder of
//    this user is. In a temp folder, the file must belong to this user, and
//    a data folder of the runner in it stays closed.
// 2. The open of that real path follows no link in any part of it: on macOS
//    with `O_NOFOLLOW_ANY`. So a folder of the path swapped for a link after
//    the check fails the open. Then the kernel path of the open file must be
//    inside the folder too: Linux has no such flag, so there it is the guard.
//    The open takes `O_NONBLOCK` too, so a FIFO does not hang it.
// 3. The open file must be a plain file with one link: a hard link can name
//    a file of another folder, and a FIFO or a device is not a file.
// 4. The first bytes must be those of an image, before the runner reads the
//    rest or writes a byte. So a secret file that the agent names by mistake
//    is not read and not stored. Then the whole file must be one image
//    (`wholeImage`).
// The bytes come from the open file only, never from the path again.

import { imageTypeOf, MAGIC_BYTES, plainName } from "@jrnxf/tiller/chat/server"
import { execFile } from "node:child_process"
import { constants } from "node:fs"
import { open, readlink, realpath, type FileHandle } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, isAbsolute, resolve, sep } from "node:path"
import { promisify } from "node:util"
import { z } from "zod"

import { folderCalls } from "../attachments/copy-at"
import { attachmentLimits, MIB } from "../attachments/limits"
import { AttachmentRefused } from "../attachments/store"
import {
  IMAGE_FRAMES,
  IMAGE_PIXELS,
  wholeImage,
} from "../attachments/whole-image"
import { defineTool, fail, ok, type ThreadTool } from "./tool"

import type {
  ChatShowEvent,
  Entry,
  ShownImageRef,
} from "@jrnxf/tiller/chat/protocol"

/** The longest caption, in characters, as on the host. */
export const CAPTION_LENGTH = 200

/**
 * The macOS open flag that refuses a link in any part of the path. Bun's
 * `constants` lack it. It and `O_NOFOLLOW` together give EINVAL.
 */
const O_NOFOLLOW_ANY = 0x20000000

export const OUTSIDE =
  "The file is outside the folder of this thread and outside the temp folder. Save the image in one of them, then show it."
export const NOT_A_FILE =
  "The path names no file: it is a folder or a special file."
const HARD_LINK =
  "The file has more than one hard link, so it may be a file of another folder. Copy it into the folder of this thread, then show the copy."
const NOT_YOURS =
  "The file in the temp folder belongs to another user of this machine, so it was not shown."
const NO_SUCH = "No file is at this path."
const LOOP = "The path has a loop of links, so it names no file."
export const NO_TEMP =
  "The runner could not read its temp folder (getconf DARWIN_USER_TEMP_DIR), so it shows no file."
export const NO_GUARD =
  "The runner could not find its home, temp or data folder, so it shows no file."
const NO_PLACE =
  "The runner could not check where the open file is, so it shows no file."

const input = z.object({
  path: z
    .string()
    .min(1)
    .max(4096)
    .refine((path) => !path.includes("\0"), "A path has no NUL character.")
    .describe(
      "The image file: a path inside the folder of this thread or the temp folder, relative to the folder where you work or absolute.",
    ),
  caption: z
    .string()
    .trim()
    .min(1)
    .max(CAPTION_LENGTH)
    .optional()
    .describe(
      "One line that the owner reads under the image. It also describes the image to a screen reader.",
    ),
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

/** The real folders of the thread that exist and are not guarded. */
async function realFolders(
  folders: readonly string[],
  guards: Guards,
): Promise<string[]> {
  const real: string[] = []
  for (const folder of folders) {
    if (!isAbsolute(folder)) continue
    const path = await realOrNull(folder)
    if (path === null || isGuarded(path, guards)) continue
    real.push(path)
  }
  return real
}

/**
 * The real temp folders, where agents save a screenshot: `tmpdir()`, `/tmp`,
 * and on macOS the temp folder of this user.
 */
async function tempFolders(guards: Guards): Promise<string[]> {
  const temps = [
    await realOrNull(tmpdir()),
    await realOrNull("/tmp"),
    guards.userTemp,
  ]
  return [...new Set(temps.filter((path) => path !== null))]
}

/** The real folders that a file may be in. */
type Roots = {
  /** The folders of the thread. */
  own: readonly string[]
  /** The temp folders, which other users and apps write to too. */
  temp: readonly string[]
  /** The data folder of the runner, which no temp folder opens. */
  data: string | null
}

/** The root that lets the file at the real path `real` show, or null. */
function rootOf(
  { own, temp, data }: Roots,
  real: string,
): { shared: boolean } | null {
  if (own.some((one) => inside(one, real))) return { shared: false }
  if (data !== null && inside(data, real)) return null
  return temp.some((one) => inside(one, real)) ? { shared: true } : null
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
 * The path of an open file from the kernel, or null when it gives none. On
 * macOS it is the call that the copies of attachments use (`pathOf`), and
 * `realpath` of Bun asks the kernel for the same path.
 */
async function pathOfOpen(fd: number): Promise<string | null> {
  if (process.platform === "darwin") {
    return (await folderCalls()?.pathOf(fd)) ?? null
  }
  return readlink(`/proc/self/fd/${fd}`).catch(() => null)
}

/**
 * Opens the file at `path` (relative to `cwd`) when its real path is inside
 * one of the `roots`, with the checks of the head of this file. The caller
 * closes the handle.
 */
async function openInside(
  roots: Roots,
  cwd: string,
  path: string,
): Promise<Opened> {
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
  if ([...roots.own, ...roots.temp].includes(real)) {
    return { ok: false, message: NOT_A_FILE }
  }
  if (rootOf(roots, real) === null) return { ok: false, message: OUTSIDE }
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
    // The kernel names the file that is open. Linux has no O_NOFOLLOW_ANY,
    // so there it is the check of the folders. On macOS it is a second one.
    const named = await pathOfOpen(handle.fd)
    if (named === null) return await closed(handle, NO_PLACE)
    const place = rootOf(roots, named)
    if (place === null) return await closed(handle, OUTSIDE)
    if (place.shared && opened.uid !== process.getuid?.()) {
      return await closed(handle, NOT_YOURS)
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

/** What the thread showed: the bytes of its files, and the shows of `turn`. */
function shownOf(log: readonly Entry[] | null, turn: string): Shown {
  const files = new Map<string, number>()
  let count = 0
  for (const entry of log ?? []) {
    const event = entry.event as Partial<ChatShowEvent> & { type: string }
    if (event.type === "chat.show" && event.file !== undefined) {
      files.set(event.file.id, event.file.bytes)
      if (entry.turn === turn) count += 1
    }
  }
  let bytes = 0
  for (const one of files.values()) bytes += one
  return { bytes, count }
}

type Shown = { bytes: number; count: number }

/**
 * The shows that run now, per thread: two calls at once must not both pass
 * a limit. A thread has one turn at a time, so its count is of that turn.
 */
const reserved = new Map<string, Shown>()

/** Keeps one show of `bytes` of the limits of `thread` until the release. */
function reserve(thread: string, bytes: number): () => void {
  const add = (sign: 1 | -1) => {
    const now = reserved.get(thread) ?? { bytes: 0, count: 0 }
    const count = now.count + sign
    if (count === 0) reserved.delete(thread)
    else reserved.set(thread, { bytes: now.bytes + sign * bytes, count })
  }
  add(1)
  let released = false
  return () => {
    if (released) return
    released = true
    add(-1)
  }
}

/**
 * Reads up to `length` bytes of the open file from its start. Fewer come
 * back when the file ends first.
 */
async function readStart(
  handle: FileHandle,
  length: number,
): Promise<Uint8Array> {
  const bytes = new Uint8Array(length)
  let at = 0
  while (at < length) {
    const { bytesRead } = await handle.read(bytes, at, length - at, at)
    if (bytesRead === 0) break
    at += bytesRead
  }
  return bytes.subarray(0, at)
}

const mib = (bytes: number) => `${bytes / MIB} MiB`

/** Why one more image of `size` bytes is not shown, or null. */
function overLimit(size: number, name: string, shown: Shown): string | null {
  const { imageBytes, chatFileBytes, turnShows } = attachmentLimits
  if (size > imageBytes) {
    return `${name} was not shown: an image can be at most ${mib(imageBytes)}, and this one is ${(size / MIB).toFixed(1)} MiB. Make it smaller, then show it.`
  }
  if (shown.count >= turnShows) {
    return `${name} was not shown: one turn shows at most ${turnShows} images. Put more images into one, or go on in the next turn.`
  }
  if (shown.bytes + size > chatFileBytes) {
    return `${name} was not shown: the files that a thread shows can be at most ${mib(chatFileBytes)} in all, and this thread showed or is showing ${(shown.bytes / MIB).toFixed(1)} MiB.`
  }
  return null
}

type Image = { bytes: Uint8Array; width: number; height: number }

/** The image in the open file, or why the owner does not see it. */
async function readImage(
  handle: FileHandle,
  size: number,
  name: string,
): Promise<Image | string> {
  // One byte past the size, so a file that grew shows it.
  const bytes = await readStart(handle, size + 1)
  if (bytes.byteLength > size) {
    return `${name} was not shown: it grew while the runner read it.`
  }
  const image = wholeImage(bytes)
  if (image.ok) return image
  if (image.problem === "pixels") {
    return `${name} was not shown: it is ${image.width} by ${image.height} pixels, and an image can have at most ${IMAGE_PIXELS / 1e6} million. Make it smaller, then show it.`
  }
  if (image.problem === "frames") {
    return `${name} was not shown: it has more than ${IMAGE_FRAMES} frames, the most of an animation. Make it shorter or use fewer frames a second, then show it.`
  }
  return `${name} was not shown: it starts as an image, but it is not a whole one. Save it again, then show it.`
}

export const chatShow = defineTool({
  name: "show",
  description: `Show an image to the owner in the chat, at this place of your reply. Use it when the owner asks to see something, or when a picture is the answer: a screenshot, a chart, a design. It is the only way: an image that your text names does not show. It takes a PNG, JPEG, GIF or WebP file of the folder of this thread or the temp folder. It refuses every other file, SVG and HTML too: make a PNG of it first. An image can be at most ${mib(attachmentLimits.imageBytes)}, and a turn shows at most ${attachmentLimits.turnShows}. You get one line back, not the image.`,
  input,
  // The file goes to the owner: into the store of this runner (runner spec
  // 5.9 and 5.10).
  changes: false,
  async handler({ path, caption }, { caller, runner, toolUseId }) {
    const folders = await runner.shows.folders(caller.thread)
    const guards = await guardsOf(folders.data)
    if (typeof guards === "string") return fail(guards)
    const roots = {
      own: await realFolders(folders.roots, guards),
      temp: await tempFolders(guards),
      data: await realOrNull(folders.data),
    }
    const opened = await openInside(roots, folders.cwd, path)
    if (!opened.ok) return fail(opened.message)
    // The agent picks the name, so the owner sees each character of it
    // (`plainName`, runner spec 5.9).
    const name = plainName(basename(opened.real))
    const { handle, size } = opened
    const { thread, turn } = caller
    let release: (() => void) | null = null
    try {
      let stored
      let image
      try {
        if (size === 0) {
          return fail(`${name} is empty, so it has nothing to show.`)
        }
        if (imageTypeOf(await readStart(handle, MAGIC_BYTES)) === null) {
          return fail(
            `${name} was not shown: its content is not a PNG, JPEG, GIF or WebP image. To show another file, such as an SVG or a page, save a PNG of it and show that.`,
          )
        }
        // No await between the check and the reserve.
        const shown = shownOf(runner.log(thread), turn)
        const running = reserved.get(thread)
        const over = overLimit(size, name, {
          bytes: shown.bytes + (running?.bytes ?? 0),
          count: shown.count + (running?.count ?? 0),
        })
        if (over !== null) return fail(over)
        release = reserve(thread, size)
        image = await readImage(handle, size, name)
        if (typeof image === "string") return fail(image)
        stored = await runner.shows.put(image.bytes, name)
      } catch (error) {
        if (error instanceof AttachmentRefused) {
          return fail(`${name} was not shown: ${error.message}`)
        }
        const code = codeOf(error)
        if (code === undefined) throw error
        return fail(
          `${name} was not shown: the runner could not copy it (${code}).`,
        )
      } finally {
        await handle.close()
      }
      const file: ShownImageRef = {
        id: stored.id,
        name: stored.name,
        kind: stored.kind,
        bytes: stored.bytes,
        width: image.width,
        height: image.height,
      }
      const event: ChatShowEvent = {
        type: "chat.show",
        // Claude Code always sends the id of the call. Another client may not:
        // the entry then has an id of its own, at no call.
        toolUseId: toolUseId ?? `show_${crypto.randomUUID()}`,
        file,
        caption: caption ?? null,
      }
      if (!(await runner.shows.record(thread, turn, event))) {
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
