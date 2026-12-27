// The files on the hub (hub copy spec 5.10, issue 10). Each file is
// `hub-files/<sha256>` of the data folder, named by the lowercase hex SHA-256
// of its bytes, with mode 0600. A runner puts the files that its entries
// name, and the device upload of issue 11 puts the files of a command. This
// module reads and writes only that folder. No path from a request names a
// file: the store takes only a checked id, and an upload goes to a temp file
// with a random name, then to its id once its hash and its size are checked.
//
// A put reads and hashes the whole body before it answers, a held file too,
// and both paths check the free disk first, so the answers do not say that
// the hub holds a file. The time of a put can still say it: only a new file
// writes and syncs a temp file. A runner can name any hash in its own
// entries, so the real limit is that a hub has one owner, and each of its
// runners belongs to that owner. The body streams with no lock. Then the
// put takes a lock of its id for the check, the rename and the row, so the
// sweep never deletes a file that a put just kept, and a put never says
// "held" for a file that the sweep deletes. The sweep skips an id that a put
// holds. The hub is one process, so the lock lives here.

import {
  fileBodyDeadlineMs,
  fileLimits,
  isFileId,
} from "@jrnxf/tiller/chat/protocol"
import { imageTypeOf, MAGIC_BYTES, sniff } from "@jrnxf/tiller/chat/server"
import { randomUUID } from "node:crypto"
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises"
import { join, resolve } from "node:path"

import {
  commandFiles,
  deleteUnnamedHubFile,
  getHubFile,
  type HubFileRow,
  putHubFileRow,
  touchHubFile,
  unnamedHubFiles,
} from "../db/hub-files"
import { readDisk } from "../disk"

import type { FileHandle } from "node:fs/promises"

import type { Db } from "../db/pool"

/** The folder of the bytes, in the data folder. */
export const HUB_FILES_FOLDER = "hub-files"

/** The folder of the temp files, in the folder of the bytes. */
const TEMP_FOLDER = "tmp"

/** A file that no entry and no command names goes this long after its last put. */
export const HUB_FILE_UNNAMED_MS = 24 * 60 * 60 * 1000

/** The time between two sweeps (spec 5.10: a daily sweep). */
export const HUB_FILE_SWEEP_MS = 24 * 60 * 60 * 1000

const GIB = 1024 ** 3
const MIB = 1024 * 1024

/**
 * The cap of the server on the body of a put: the largest file and room to
 * spare. The server takes the larger of this and the cap of the upload of a
 * host run.
 */
export const HUB_FILE_REQUEST_BYTES = fileLimits.fileBytes + MIB

/** Why the store refused bytes, with the HTTP status of the answer. */
export class HubFileRefused extends Error {
  constructor(
    readonly status: 400 | 408 | 413 | 503 | 507,
    readonly code:
      | "bad_request"
      | "hash_mismatch"
      | "payload_too_large"
      | "timeout"
      | "unavailable"
      | "insufficient_storage",
    message: string,
    /** The limit that a 413 names: of an image or of another file. */
    readonly limit?: "image" | "file",
  ) {
    super(message)
    this.name = "HubFileRefused"
  }
}

export type HubFilePut = {
  /** The id that the bytes must have: a checked 64-hex id. */
  sha256: string
  /** The `Content-Length` of the request. The body must have this length. */
  length: number
  body: ReadableStream<Uint8Array> | null
  name?: string | null
}

/** The bytes of a device (issue 11): the store finds their id. */
export type HubFileUpload = Omit<HubFilePut, "sha256">

export type HubFileStore = {
  /**
   * Stores the bytes of `sha256`. It hashes the whole body as it reads, and
   * refuses an empty file, bytes over a limit, a put that would leave less
   * than the free disk of the config, a body that does not fit its length
   * and bytes of another hash with `HubFileRefused`: no file and no
   * row of them stays. When the hub holds the file already, it writes no
   * file and moves the time of the last put: `written` false. Else it
   * streams the body to a temp file, then renames it, then writes the row.
   */
  put(input: HubFilePut): Promise<{ row: HubFileRow; written: boolean }>
  /**
   * Stores the bytes of a device, whose id the device does not send: the
   * SHA-256 of the bytes is the id. The same checks as `put`, but each
   * upload streams to a temp file, a repeat too, as the id is known only at
   * the end. The same bytes again write no file: `written` false.
   */
  upload(input: HubFileUpload): Promise<{ row: HubFileRow; written: boolean }>
  /**
   * The row and the file of an id, or null for an unknown id, a missing
   * file, and a file whose size is not the size of its row.
   */
  open(sha256: string): Promise<{ row: HubFileRow; file: Bun.BunFile } | null>
  /**
   * Deletes each file that no entry and no waiting or sent command names
   * and whose last put is older than 24h, then each file with no row and
   * each temp file of no put in flight. It skips an id that a put holds:
   * the next sweep takes it. Gives the counts.
   */
  sweep(now: Date): Promise<{ files: number; strays: number }>
}

export type HubFileStoreDeps = {
  db: Db
  /** The data folder of the service. The store uses `hub-files/` in it. */
  dataDir: string
  /** `config.minFreeDiskGb`: the free disk that a put keeps. */
  minFreeDiskGb: number
  /** For tests. The default reads the disk of the folder. */
  readDisk?: typeof readDisk
  /** For tests. The time of a whole body. The default is `fileBodyDeadlineMs`. */
  bodyDeadline?: (length: number) => number
}

/** Refuses a length before a byte of the body. */
function checkLength(length: number): void {
  if (length === 0) {
    throw new HubFileRefused(400, "bad_request", "The file is empty.")
  }
  if (length > fileLimits.fileBytes) {
    throw new HubFileRefused(
      413,
      "payload_too_large",
      `A file can be at most ${fileLimits.fileBytes / MIB} MiB.`,
      "file",
    )
  }
}

export function createHubFileStore(deps: HubFileStoreDeps): HubFileStore {
  const { db } = deps
  const dir = join(resolve(deps.dataDir), HUB_FILES_FOLDER)
  const tempDir = join(dir, TEMP_FOLDER)
  const diskOf = deps.readDisk ?? readDisk
  const minFreeBytes = deps.minFreeDiskGb * GIB
  const deadlineOf = deps.bodyDeadline ?? fileBodyDeadlineMs
  const locks = new Map<string, Promise<unknown>>()
  // The lengths of the puts in flight, which the disk does not show yet.
  let reserved = 0
  // The temp files of the puts in flight. The sweep leaves them alone.
  const inFlight = new Set<string>()
  let made: Promise<void> | null = null

  function folders(): Promise<void> {
    made ??= mkdir(tempDir, { recursive: true, mode: 0o700 }).then(
      () => undefined,
      (error: unknown) => {
        made = null
        throw error
      },
    )
    return made
  }

  /**
   * Runs `work` alone for `id`: one put step or one sweep step at a time. A
   * step holds the lock for a few reads and writes, never for a body.
   */
  function locked<T>(id: string, work: () => Promise<T>): Promise<T> {
    const before = locks.get(id) ?? Promise.resolve()
    const next = before.then(work, work)
    const tail = next.catch(() => undefined)
    locks.set(id, tail)
    void tail.then(() => {
      if (locks.get(id) === tail) locks.delete(id)
    })
    return next
  }

  /** Runs `work` for `id` when no step holds it, else gives null. */
  function tryLocked<T>(id: string, work: () => Promise<T>): Promise<T | null> {
    return locks.has(id) ? Promise.resolve(null) : locked(id, work)
  }

  function pathOf(id: string): string {
    // `id` is checked, so this is a name in the folder and nothing else.
    if (!isFileId(id)) throw new Error("The id of a hub file is not 64 hex.")
    return join(dir, id)
  }

  /** The row of an id whose file is in place with its size, or null. */
  async function held(id: string): Promise<HubFileRow | null> {
    const row = await getHubFile(db, id)
    if (row === null) return null
    const size = await sizeAt(pathOf(id))
    return size === row.bytes ? row : null
  }

  /**
   * Runs `work` with the length of the put counted against the free disk,
   * on each path, with the puts in flight counted. The length counts until
   * the put ends, however it ends.
   */
  async function reserving<T>(length: number, work: () => Promise<T>) {
    reserved += length
    try {
      await folders()
      const disk = await diskOf(dir)
      if (disk !== null && disk.freeBytes - reserved < minFreeBytes) {
        throw new HubFileRefused(
          507,
          "insufficient_storage",
          `The disk of the hub would fall under ${deps.minFreeDiskGb} GB free (SANDBOX_MIN_FREE_DISK_GB).`,
        )
      }
      return await work()
    } finally {
      reserved -= length
    }
  }

  async function put(input: HubFilePut) {
    const { sha256, length } = input
    if (!isFileId(sha256)) {
      throw new HubFileRefused(400, "bad_request", "The id is not 64 hex.")
    }
    checkLength(length)
    return reserving(length, async () => {
      // A hint with no lock: a held file needs no temp file. The lock below
      // checks again.
      if ((await held(sha256)) !== null) return putHeld(input)
      return putNew(input, sha256)
    })
  }

  async function upload(input: HubFileUpload) {
    checkLength(input.length)
    return reserving(input.length, () => putNew(input, null))
  }

  /** Checks the bytes of a file that the hub holds, and writes nothing. */
  async function putHeld(input: HubFilePut) {
    const { sha256, length } = input
    checkHash(
      await writeBody(input.body, null, length, deadlineOf(length)),
      sha256,
    )
    return locked(sha256, async () => {
      const known = await held(sha256)
      if (known !== null && (await touchHubFile(db, sha256))) {
        return { row: known, written: false }
      }
      // The sweep took the file between the hint and the lock. The bytes
      // are gone, so a new put sends them again.
      throw new HubFileRefused(
        503,
        "unavailable",
        "The hub let go of this file meanwhile. Put it again.",
      )
    })
  }

  /**
   * Streams the body to a temp file, then gives it its id: `expect`, which
   * the bytes must have, or with null the hash of the bytes.
   */
  async function putNew(input: HubFileUpload, expect: string | null) {
    const { length } = input
    const temp = randomUUID()
    const tempPath = join(tempDir, temp)
    inFlight.add(temp)
    try {
      const written = await writeBody(
        input.body,
        tempPath,
        length,
        deadlineOf(length),
      )
      if (expect !== null) checkHash(written, expect)
      const sha256 = written.sha256
      // The rule of the runner: the first bytes of an image decide the limit,
      // and the whole image decides the kind, so a file is an image on both
      // or on neither. The write kept such bytes under the limit of an image.
      // A JPEG can hold its size after large segments, so the sniff reads the
      // whole file.
      const sniffed = written.image
        ? sniff(await Bun.file(tempPath).bytes())
        : ({ kind: "file" } as const)
      const mediaType =
        sniffed.kind === "image"
          ? sniffed.mediaType
          : "application/octet-stream"
      return await locked(sha256, async () => {
        // Another put of the same bytes came first.
        const known = await held(sha256)
        if (known !== null && (await touchHubFile(db, sha256))) {
          return { row: known, written: false }
        }
        await rename(tempPath, pathOf(sha256))
        await syncFolder(dir)
        const row = await putHubFileRow(db, {
          sha256,
          bytes: length,
          mediaType,
          name: input.name ?? null,
        })
        return { row, written: true }
      })
    } finally {
      inFlight.delete(temp)
      await rm(tempPath, { force: true })
    }
  }

  async function sweep(now: Date) {
    const before = new Date(now.getTime() - HUB_FILE_UNNAMED_MS)
    // The commands first, then the rows. A command that comes after this
    // read names a file that its device put just before it, so the put
    // moved `last_put_at` and the read of the rows below skips the file.
    const commanded = await commandFiles(db, null)
    let files = 0
    for (const id of await unnamedHubFiles(db, before)) {
      if (commanded.has(id)) continue
      const deleted = await tryLocked(id, async () => {
        if (!(await deleteUnnamedHubFile(db, id, before))) return false
        await rm(pathOf(id), { force: true })
        return true
      })
      if (deleted === true) files += 1
    }
    // A file with no row: a crash between the rename and the row. Each check
    // takes the lock of its id, so it never runs between the rename and the
    // row of a put.
    let strays = 0
    for (const name of await namesIn(dir)) {
      if (!isFileId(name)) continue
      const removed = await tryLocked(name, async () => {
        if ((await getHubFile(db, name)) !== null) return false
        await rm(pathOf(name), { force: true })
        return true
      })
      if (removed === true) strays += 1
    }
    for (const name of await namesIn(tempDir)) {
      if (inFlight.has(name)) continue
      await rm(join(tempDir, name), { force: true })
      strays += 1
    }
    return { files, strays }
  }

  return {
    put,
    upload,
    async open(sha256) {
      if (!isFileId(sha256)) return null
      const row = await held(sha256)
      return row === null ? null : { row, file: Bun.file(pathOf(sha256)) }
    },
    sweep,
  }
}

/** Refuses bytes whose hash is not the id of the path. */
function checkHash(written: { sha256: string }, sha256: string): void {
  if (written.sha256 !== sha256) {
    throw new HubFileRefused(
      400,
      "hash_mismatch",
      "The bytes do not have the SHA-256 of the path.",
    )
  }
}

/**
 * Writes the body to `temp` with mode 0600, or to no file with null, and
 * hashes it as it reads. It stops at the length, and at the limit of an image
 * once the first bytes show one, before it writes the chunk that passes the
 * limit. `image` says that the first bytes are those of an image.
 */
async function writeBody(
  body: ReadableStream<Uint8Array> | null,
  temp: string | null,
  length: number,
  deadlineMs: number,
): Promise<{ sha256: string; image: boolean }> {
  const hasher = new Bun.CryptoHasher("sha256")
  // It opens in the try below, so a throw cannot keep the descriptor.
  let handle: FileHandle | null = null
  let count = 0
  let head: Uint8Array = new Uint8Array(0)
  let image: string | null | undefined
  const checkImage = () => {
    image = imageTypeOf(head)
    if (image !== null && length > fileLimits.imageBytes) {
      throw new HubFileRefused(
        413,
        "payload_too_large",
        `An image can be at most ${fileLimits.imageBytes / MIB} MiB.`,
        "image",
      )
    }
  }
  // The body must end in time: a cancel ends the read that waits.
  const reader = body?.getReader() ?? null
  let late = false
  const timer = setTimeout(() => {
    late = true
    void reader?.cancel().catch(() => undefined)
  }, deadlineMs)
  try {
    if (temp !== null) handle = await open(temp, "wx", 0o600)
    const timedOut = () =>
      new HubFileRefused(
        408,
        "timeout",
        `The body did not come in ${Math.round(deadlineMs / 1000)}s.`,
      )
    // The next chunk, or null at the end of the body.
    const readChunk = async (): Promise<Uint8Array | null> => {
      if (reader === null) return null
      const next = await reader.read()
      return next.done ? null : next.value
    }
    for (;;) {
      let chunk: Uint8Array | null
      try {
        chunk = await readChunk()
      } catch (error) {
        // A cancelled body can end its read with an error, not with done.
        if (late) throw timedOut()
        throw error
      }
      if (late) throw timedOut()
      if (chunk === null) break
      count += chunk.byteLength
      if (count > length) {
        throw new HubFileRefused(
          400,
          "bad_request",
          "The body is longer than its Content-Length.",
        )
      }
      if (image === undefined) {
        head = concat(head, chunk.subarray(0, MAGIC_BYTES - head.byteLength))
        if (head.byteLength >= MAGIC_BYTES || count === length) checkImage()
      }
      hasher.update(chunk)
      if (handle !== null) await writeAll(handle, chunk)
    }
    // The bytes reach the disk before the rename gives them their id, so a
    // crash never leaves a short file under an id.
    await handle?.datasync()
  } finally {
    clearTimeout(timer)
    // A refusal stops the read: the rest of the body is not wanted. A cancel
    // of a body that ended does nothing.
    await reader?.cancel().catch(() => undefined)
    await handle?.close()
  }
  if (count < length) {
    throw new HubFileRefused(
      400,
      "bad_request",
      "The body is shorter than its Content-Length.",
    )
  }
  if (image === undefined) checkImage()
  return {
    sha256: hasher.digest("hex"),
    image: image != null,
  }
}

/** Writes each byte of `chunk`: one write can take fewer than it gets. */
async function writeAll(
  handle: Awaited<ReturnType<typeof open>>,
  chunk: Uint8Array,
): Promise<void> {
  let offset = 0
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(
      chunk,
      offset,
      chunk.byteLength - offset,
    )
    offset += bytesWritten
  }
}

/** Makes the names in `dir` durable: a rename is a change of the folder. */
async function syncFolder(dir: string): Promise<void> {
  const handle = await open(dir, "r")
  try {
    await handle.datasync()
  } finally {
    await handle.close()
  }
}

async function sizeAt(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

async function namesIn(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength)
  out.set(a)
  out.set(b, a.byteLength)
  return out
}

export type HubFileSweeper = { stop(): Promise<void> }

/** Sweeps at once, then each day after the end of the last sweep. */
export function startHubFileSweeper(deps: {
  store: HubFileStore
  log: (line: string) => void
  now?: () => Date
  intervalMs?: number
}): HubFileSweeper {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: Promise<void> = Promise.resolve()
  const sweepOnce = () => {
    inFlight = deps.store
      .sweep(deps.now?.() ?? new Date())
      .then(
        (counts) => {
          if (counts.files + counts.strays > 0) {
            deps.log(
              `The hub file sweep removed ${counts.files} file(s) and ${counts.strays} stray file(s).`,
            )
          }
        },
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error)
          deps.log(`The hub file sweep failed: ${message}`)
        },
      )
      .then(() => {
        if (stopped) return
        timer = setTimeout(sweepOnce, deps.intervalMs ?? HUB_FILE_SWEEP_MS)
        timer.unref?.()
      })
  }
  sweepOnce()
  return {
    async stop() {
      stopped = true
      clearTimeout(timer)
      await inFlight
    },
  }
}
