// A pidfd for the stop on Linux (runner issue 37). A pidfd holds one
// process: a signal through it reaches that process or fails with ESRCH,
// and never a new process that took its pid. Bun has no pidfd call, so this
// module calls libc through `bun:ffi`: the glibc 2.36 functions, or else
// `syscall(2)` with the numbers of the x86_64 and the generic table (434
// and 424). Measured on 2026-12-26 with Bun 1.4.5, in the compiled binaries
// of linux-x64 and linux-arm64, on glibc 2.41 (the functions) and glibc
// 2.31 (`syscall`): each open, signal and ESRCH as expected.
import { dlopen, FFIType, read } from "bun:ffi"
import { constants } from "node:os"

/** A held process: `send` throws an error with the errno name as `code`. */
export type Pidfd = { send(signal: number): void; close(): void }

type Calls = {
  open(pid: number): number
  send(fd: number, signal: number): number
  errno(): number
  close(fd: number): void
}

let calls: Calls | null | undefined

/** The libc calls, opened once. Null off Linux or when libc cannot open. */
function libc(): Calls | null {
  if (calls !== undefined) return calls
  calls = null
  if (process.platform !== "linux") return calls
  try {
    const base = dlopen("libc.so.6", {
      __errno_location: { args: [], returns: FFIType.ptr },
      close: { args: [FFIType.i32], returns: FFIType.i32 },
    }).symbols
    const errno = () => {
      // oxlint-disable-next-line eslint/no-underscore-dangle -- the libc name
      const at = base.__errno_location()
      if (at === null) throw new Error("libc gave no errno.")
      return read.i32(at)
    }
    const close = (fd: number) => void base.close(fd)
    calls = { ...pidfdCalls(), errno, close }
  } catch {
    calls = null
  }
  return calls
}

/**
 * The open and the send: the glibc 2.36 functions, or else the raw
 * syscalls for an older glibc. It throws when libc has neither.
 */
function pidfdCalls(): Pick<Calls, "open" | "send"> {
  try {
    const { symbols } = dlopen("libc.so.6", {
      pidfd_open: { args: [FFIType.i32, FFIType.u32], returns: FFIType.i32 },
      pidfd_send_signal: {
        args: [FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.u32],
        returns: FFIType.i32,
      },
    })
    return {
      open: (pid) => symbols.pidfd_open(pid, 0),
      send: (fd, signal) => symbols.pidfd_send_signal(fd, signal, null, 0),
    }
  } catch {
    // The variadic `syscall` takes its integer arguments in the registers
    // of a fixed call only on the measured targets.
    if (process.arch !== "x64" && process.arch !== "arm64") {
      throw new Error(`no pidfd call on ${process.arch}`)
    }
    const { symbols } = dlopen("libc.so.6", {
      // `syscall` takes a variable count. The probe passed five, so the
      // count stays as measured.
      syscall: {
        args: [FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64],
        returns: FFIType.i64,
      },
    })
    return {
      open: (pid) => Number(symbols.syscall(434, pid, 0, 0, 0)),
      send: (fd, signal) => Number(symbols.syscall(424, fd, signal, 0, 0)),
    }
  }
}

/** The name of an errno, such as `ESRCH`, as `process.kill` gives it. */
function errnoName(errno: number): string {
  const found = Object.entries(constants.errno).find(([, n]) => n === errno)
  return found?.[0] ?? `errno ${errno}`
}

/**
 * The pidfd of `pid`: `gone` when no process has the pid, and null when
 * the host has no pidfd (not Linux, no libc, a kernel older than 5.3) or
 * the open fails for another reason. The caller then signals the pid.
 */
export function openPidfd(pid: number): Pidfd | "gone" | null {
  const c = libc()
  if (c === null) return null
  const fd = c.open(pid)
  if (fd < 0) return c.errno() === constants.errno.ESRCH ? "gone" : null
  return {
    send(signal) {
      if (c.send(fd, signal) === 0) return
      const code = errnoName(c.errno())
      throw Object.assign(new Error(`kill ${code}`), { code })
    },
    close() {
      c.close(fd)
    },
  }
}
