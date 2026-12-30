// A copy into an open folder, by name (runner issue 20, item 2). Node and
// Bun take only a path, and a path can run through a link that the agent
// put there after the runner checked it. A call here takes the descriptor
// of the folder that the runner checked, so the copy lands in that folder,
// wherever the agent moves it, and never through a link.
//
// - macOS: `fclonefileat`, a clone on APFS, as `copyFile` with FICLONE
//   made. It never replaces an entry: a link at the name fails with EEXIST.
//   A volume with no clones (HFS+, exFAT, a share) gives ENOTSUP, and a
//   data folder on two volumes gives EXDEV. Then `mkstempsat_np` makes a
//   new file in the open folder, the runner writes the bytes, and
//   `renameatx_np` with RENAME_EXCL gives it its name. Neither replaces an
//   entry or follows a link. Apple arm64 passes the mode of a variadic call
//   on the stack, so macOS takes no `openat`. These two calls are not
//   variadic.
// - Linux: `openat` with `O_CREAT | O_EXCL | O_NOFOLLOW`, then a clone of
//   the file with FICLONE (btrfs, xfs), or a plain copy of the bytes. Linux
//   passes the third argument of a variadic call in a register on x86-64
//   and arm64, so `openat` takes the mode, and `ioctl` the source, as a
//   plain argument.
// - Each other platform, or a C library that does not load (musl): no copy.
//
// The errno of a call is read right after it, before any await, so no other
// call of the thread can change it.
import { dlopen, FFIType, read, type Pointer } from "bun:ffi"
import { closeSync, constants, writeSync } from "node:fs"
import { open, readlink } from "node:fs/promises"
import { constants as osConstants } from "node:os"

/**
 * What a copy did. "failed": an entry is at the name, or the folder is
 * gone, as a racing agent leaves it. `fault`: another error, by its errno
 * name, and no file at the name.
 */
export type CopyResult = "copied" | "failed" | { fault: string }

/**
 * Copies the file at `source` (a file of the runner) to `name` in the open
 * folder `folder`. It never replaces an entry and never follows a link.
 */
export type CopyAt = (
  source: string,
  folder: number,
  name: string,
) => Promise<CopyResult>

/** The calls on an open folder that the copies need. */
export type FolderCalls = {
  copy: CopyAt
  /** The real path of an open folder or file, or null when there is none. */
  pathOf(folder: number): Promise<string | null>
}

const errno = osConstants.errno

// The same values on Linux x86-64 and arm64. `fs.constants` has no
// O_CLOEXEC, and `os.constants` has no ioctl.
const LINUX_O_CLOEXEC = 0o2000000
const LINUX_FICLONE = 0x40049409

// From `<sys/stdio.h>` and `<sys/attr.h>` of the macOS SDK.
const RENAME_EXCL = 0x4
const ATTR_BIT_MAP_COUNT = 5
const ATTR_CMN_FULLPATH = 0x08000000
/** PATH_MAX of macOS. */
const MAC_PATH_BYTES = 1024

const errnoNames = new Map<number, string>()
for (const [name, value] of Object.entries(errno)) {
  if (!errnoNames.has(value)) errnoNames.set(value, name)
}

function errnoName(value: number): string {
  return errnoNames.get(value) ?? `errno ${value}`
}

/** The result of a call that failed with `value`. */
function failure(value: number): CopyResult {
  // A racing agent removed the folder, or put an entry at the name.
  if (value === errno.EEXIST || value === errno.ENOENT) return "failed"
  return { fault: errnoName(value) }
}

/** A C string: the bytes of the name and a NUL. */
function cString(text: string): Buffer {
  return Buffer.from(`${text}\0`, "utf8")
}

/**
 * The value of `errno`, from the pointer to it that the C library gives.
 * Bun gives a pointer as a number. Its type names a bigint too.
 */
function readErrno(at: Pointer | bigint | null): number {
  return typeof at === "number" ? read.i32(at) : 0
}

/**
 * Writes the bytes of `source` to the open file `to`. It gives null, or the
 * errno name of the fault.
 */
async function writeBytes(source: string, to: number): Promise<string | null> {
  try {
    for await (const chunk of Bun.file(source).stream()) {
      let done = 0
      while (done < chunk.byteLength) {
        done += writeSync(to, chunk, done, chunk.byteLength - done)
      }
    }
    return null
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? "EIO"
  }
}

function macCalls(): FolderCalls {
  const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
    __error: { args: [], returns: FFIType.ptr },
    fclonefileat: {
      args: [FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
    mkstempsat_np: {
      args: [FFIType.i32, FFIType.ptr, FFIType.i32],
      returns: FFIType.i32,
    },
    renameatx_np: {
      args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
    unlinkat: {
      args: [FFIType.i32, FFIType.ptr, FFIType.i32],
      returns: FFIType.i32,
    },
    fgetattrlist: {
      args: [FFIType.i32, FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.u32],
      returns: FFIType.i32,
    },
  })
  // oxlint-disable-next-line eslint/no-underscore-dangle -- the C library names it.
  const lastErrno = () => readErrno(symbols.__error())

  /** A copy of the bytes, for a volume that takes no clone. */
  async function writtenCopy(
    source: string,
    folder: number,
    name: string,
  ): Promise<CopyResult> {
    // The call puts the name that it made in place of the X's.
    const temp = cString(".copy-XXXXXX")
    const to = symbols.mkstempsat_np(folder, temp, 0)
    if (to < 0) return failure(lastErrno())
    let fault: string | null
    try {
      fault = await writeBytes(source, to)
    } finally {
      closeSync(to)
    }
    if (fault === null) {
      if (
        symbols.renameatx_np(
          folder,
          temp,
          folder,
          cString(name),
          RENAME_EXCL,
        ) === 0
      ) {
        return "copied"
      }
      const result = failure(lastErrno())
      symbols.unlinkat(folder, temp, 0)
      return result
    }
    // A copy cut short never stands as the agent's copy.
    symbols.unlinkat(folder, temp, 0)
    return { fault }
  }

  return {
    async copy(source, folder, name) {
      // A source that does not open is a fault, as on Linux.
      let from: Awaited<ReturnType<typeof open>>
      try {
        from = await open(source, constants.O_RDONLY)
      } catch (error) {
        return { fault: (error as NodeJS.ErrnoException).code ?? "EIO" }
      }
      let code: number
      try {
        if (symbols.fclonefileat(from.fd, folder, cString(name), 0) === 0) {
          return "copied"
        }
        code = lastErrno()
      } finally {
        await from.close()
      }
      if (code === errno.ENOTSUP || code === errno.EXDEV) {
        return writtenCopy(source, folder, name)
      }
      return failure(code)
    },
    // `fcntl(F_GETPATH)` is variadic, so the path comes from
    // `fgetattrlist`, which asks the kernel for the same path.
    async pathOf(folder) {
      const list = Buffer.alloc(24)
      list.writeUInt16LE(ATTR_BIT_MAP_COUNT, 0)
      list.writeUInt32LE(ATTR_CMN_FULLPATH, 4)
      // The length of the answer, an `attrreference_t`, then the path.
      const answer = Buffer.alloc(4 + 8 + MAC_PATH_BYTES)
      if (symbols.fgetattrlist(folder, list, answer, answer.length, 0) !== 0) {
        return null
      }
      // The offset counts from the `attrreference_t`, and the length holds
      // the NUL.
      const start = 4 + answer.readInt32LE(4)
      const length = answer.readUInt32LE(8)
      if (length < 1 || start + length > answer.length) return null
      return answer.subarray(start, start + length - 1).toString("utf8")
    },
  }
}

function linuxCalls(): FolderCalls {
  const { symbols } = dlopen("libc.so.6", {
    __errno_location: { args: [], returns: FFIType.ptr },
    openat: {
      args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.u32],
      returns: FFIType.i32,
    },
    unlinkat: {
      args: [FFIType.i32, FFIType.ptr, FFIType.i32],
      returns: FFIType.i32,
    },
    ioctl: {
      args: [FFIType.i32, FFIType.u64, FFIType.i32],
      returns: FFIType.i32,
    },
  })
  const flags =
    constants.O_WRONLY |
    constants.O_CREAT |
    constants.O_EXCL |
    constants.O_NOFOLLOW |
    LINUX_O_CLOEXEC

  /** A clone where the file system has one, else the bytes. */
  async function fill(source: string, to: number): Promise<string | null> {
    try {
      const from = await open(source, constants.O_RDONLY)
      try {
        // A clone that fails writes nothing, so the plain copy follows.
        if (symbols.ioctl(to, LINUX_FICLONE, from.fd) === 0) return null
      } finally {
        await from.close()
      }
    } catch (error) {
      return (error as NodeJS.ErrnoException).code ?? "EIO"
    }
    return writeBytes(source, to)
  }

  return {
    async copy(source, folder, name) {
      const to = symbols.openat(folder, cString(name), flags, 0o600)
      // oxlint-disable-next-line eslint/no-underscore-dangle -- the C library names it.
      if (to < 0) return failure(readErrno(symbols.__errno_location()))
      let fault: string | null
      try {
        fault = await fill(source, to)
      } finally {
        closeSync(to)
      }
      if (fault === null) return "copied"
      // A copy cut short would stand as the agent's copy at the next
      // message. The name is in the folder that the runner opened.
      symbols.unlinkat(folder, cString(name), 0)
      return { fault }
    },
    async pathOf(folder) {
      try {
        return await readlink(`/proc/self/fd/${folder}`)
      } catch {
        return null
      }
    },
  }
}

let made: FolderCalls | null | undefined

/** The calls of this platform, or null where no safe call exists. */
export function folderCalls(): FolderCalls | null {
  if (made !== undefined) return made
  made = null
  try {
    if (process.platform === "darwin") made = macCalls()
    else if (process.platform === "linux") made = linuxCalls()
    else console.warn(`Attachments get no copies on ${process.platform}.`)
  } catch (error) {
    // A C library that does not load: no copy, never a copy by path. The
    // line shows one time, as the result stays.
    const reason = error instanceof Error ? error.message : String(error)
    console.warn(
      `Attachments get no copies: the C library did not load. ${reason}`,
    )
  }
  return made
}
