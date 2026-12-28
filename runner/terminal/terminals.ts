// The terminals of the threads (runner spec 5.17). A terminal is a login
// shell of the owner in a PTY of the runner (`Bun.spawn` with `terminal`),
// in the folder of the thread's place. It runs as the owner, outside the
// sandbox of a thread, with an env from an allow-list, so no other key of
// the runner reaches it (decision 0018). Only the socket serves it.
//
// A shell keeps running while no reader is there. The runner keeps the last
// output of each terminal, so a reader that comes back sees the screen
// again. A `DELETE`, the archive or the delete of the thread, and the stop
// of the runner end the shell: SIGHUP to its group, then SIGKILL.
import {
  TERMINAL_KEEP_UNITS,
  TERMINALS_PER_THREAD,
  type TerminalFrame,
  type TerminalRow,
  type TerminalSize,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { randomUUID } from "node:crypto"
import { statSync } from "node:fs"
import { constants, homedir, userInfo } from "node:os"

/** A frame of the list of threads, as the terminals read it. */
type ListFrame =
  | { type: "thread"; summary: Pick<ThreadSummary, "id" | "archived"> }
  | { type: "gone"; thread: string }
  | { type: "reset" | "live" | "info" | "automations" }

/** The runner core as the terminals read it. */
export type TerminalCore = {
  /** Each thread, archived ones too. */
  threads(): readonly Pick<ThreadSummary, "id" | "archived" | "place">[]
  /** The summaries, then each change. */
  followThreads(cursor: null): {
    frames: AsyncIterable<ListFrame>
    close(): void
  }
}

export type TerminalsOptions = {
  core: TerminalCore
  /** The shell. By default the login shell of the user record. */
  shell?: string
  /** The env that the allow-list reads. By default the env of the runner. */
  env?: Record<string, string | undefined>
  /** How long a shell has after SIGHUP before SIGKILL, in ms. */
  endWaitMs?: number
}

export type TerminalRefusedCode =
  | "thread_unknown"
  | "thread_archived"
  | "folder_missing"
  | "terminal_limit"
  | "terminal_unknown"
  | "terminal_ended"

/** A request that the terminals refuse. The code names why. */
export class TerminalRefused extends Error {
  constructor(
    readonly code: TerminalRefusedCode,
    message: string,
  ) {
    super(message)
    this.name = "TerminalRefused"
  }
}

/** The frames of one reader, and the end of that reader. */
export type TerminalReader = {
  frames: AsyncIterable<TerminalFrame>
  close(): void
}

export type Terminals = {
  /** The terminals of a thread, the oldest first, or null for no thread. */
  list(thread: string): TerminalRow[] | null
  /** Starts a shell for a thread, and gives its id. */
  create(thread: string, size: TerminalSize): string
  /** A reader: the kept output, the live output, then the exit. */
  attach(thread: string, id: string): TerminalReader | null
  /** Sends text to the shell. */
  write(thread: string, id: string, data: string): void
  /** Sets the size of the PTY. */
  resize(thread: string, id: string, size: TerminalSize): void
  /** Ends the shell and drops the terminal. False when there is none. */
  end(thread: string, id: string): Promise<boolean>
  /** Ends each shell. No create works after it. */
  stopAll(): Promise<void>
}

/** The keys of the env of the runner that a shell gets (decision 0018). */
const PASSED_KEYS = [
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "TMPDIR",
  "PATH",
  // The socket of the owner's SSH agent, so git over SSH works in the shell,
  // as VS Code passes it. A path only: no key or token of the runner.
  "SSH_AUTH_SOCK",
] as const

/** The wait for the end of the PTY output after the shell exits, in ms. */
const DRAIN_MS = 200

type Reader = {
  push(frame: TerminalFrame): void
  finish(): void
}

type Terminal = {
  id: string
  thread: string
  proc: Bun.Subprocess
  pty: Bun.Terminal
  /** The kept output, in chunks, and its length in code units. */
  kept: string[]
  units: number
  exit: number | null
  readers: Set<Reader>
  /** Resolves when the shell exited and its last frames went out. */
  done: Promise<void>
}

/** The login shell of the user record, else `/bin/sh`. */
function loginShell(): string {
  try {
    const shell = userInfo().shell
    if (shell !== null && shell !== "") return shell
  } catch {
    // No user record: a container with an unknown uid.
  }
  return "/bin/sh"
}

/** The env of a shell: the allow-list, and the terminal type. */
export function shellEnv(
  source: Record<string, string | undefined>,
  shell: string,
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of PASSED_KEYS) {
    const value = source[key]
    if (value !== undefined && value !== "") env[key] = value
  }
  env.HOME ??= homedir()
  env.LANG ??= "en_US.UTF-8"
  env.SHELL = shell
  env.TERM = "xterm-256color"
  env.COLORTERM = "truecolor"
  return env
}

/** The exit code of a shell, with 128 plus the number of a signal. */
function exitCodeOf(proc: Bun.Subprocess): number {
  if (proc.exitCode !== null) return proc.exitCode
  const signal = proc.signalCode
  const number =
    signal === null
      ? undefined
      : (constants.signals as Record<string, number | undefined>)[signal]
  return 128 + (number ?? 0)
}

/** Sends a signal to the group of a shell, else to the shell alone. */
function signalGroup(proc: Bun.Subprocess, signal: NodeJS.Signals) {
  try {
    process.kill(-proc.pid, signal)
  } catch {
    try {
      proc.kill(signal)
    } catch {
      // It ended already.
    }
  }
}

/**
 * A reader with a queue. A reader that falls more than the kept output
 * behind closes, so a stuck reader cannot grow the memory of the runner.
 * It reads again and gets the kept output.
 */
function makeReader(onClose: (reader: Reader) => void): {
  reader: Reader
  frames: AsyncIterable<TerminalFrame>
  close(): void
} {
  const queue: TerminalFrame[] = []
  let queued = 0
  let finished = false
  let wake: (() => void) | null = null
  const ring = () => {
    const next = wake
    wake = null
    next?.()
  }
  const close = () => {
    if (finished) return
    finished = true
    onClose(reader)
    ring()
  }
  const reader: Reader = {
    push(frame) {
      if (finished) return
      queue.push(frame)
      if (frame.type === "output") queued += frame.data.length
      if (queued > TERMINAL_KEEP_UNITS) {
        queue.length = 0
        close()
        return
      }
      ring()
    },
    finish() {
      if (finished) return
      finished = true
      onClose(reader)
      ring()
    },
  }
  async function* frames(): AsyncGenerator<TerminalFrame> {
    for (;;) {
      const frame = queue.shift()
      if (frame !== undefined) {
        if (frame.type === "output") queued -= frame.data.length
        yield frame
        continue
      }
      if (finished) return
      await new Promise<void>((resolve) => {
        wake = resolve
      })
    }
  }
  return { reader, frames: frames(), close }
}

export function openTerminals(options: TerminalsOptions): Terminals {
  const { core } = options
  const shell = options.shell ?? loginShell()
  const source = options.env ?? process.env
  const endWaitMs = options.endWaitMs ?? 2_000
  /** The terminals of each thread, in the order of their start. */
  const byThread = new Map<string, Map<string, Terminal>>()
  let follow: ReturnType<TerminalCore["followThreads"]> | null = null
  let stopped = false

  function find(thread: string, id: string): Terminal | undefined {
    return byThread.get(thread)?.get(id)
  }

  function keep(terminal: Terminal, text: string) {
    terminal.kept.push(text)
    terminal.units += text.length
    while (terminal.units > TERMINAL_KEEP_UNITS) {
      const first = terminal.kept[0] ?? ""
      const over = terminal.units - TERMINAL_KEEP_UNITS
      if (first.length <= over) {
        terminal.kept.shift()
        terminal.units -= first.length
      } else {
        terminal.kept[0] = first.slice(over)
        terminal.units -= over
      }
    }
  }

  async function endTerminal(terminal: Terminal): Promise<void> {
    const threadTerminals = byThread.get(terminal.thread)
    threadTerminals?.delete(terminal.id)
    if (threadTerminals?.size === 0) byThread.delete(terminal.thread)
    if (terminal.exit === null) {
      signalGroup(terminal.proc, "SIGHUP")
      const ended = await Promise.race([
        terminal.proc.exited.then(() => true),
        Bun.sleep(endWaitMs).then(() => false),
      ])
      if (!ended) {
        signalGroup(terminal.proc, "SIGKILL")
        await terminal.proc.exited
      }
    }
    await terminal.done
    for (const reader of terminal.readers) reader.finish()
  }

  async function endThread(thread: string): Promise<void> {
    const terminals = [...(byThread.get(thread)?.values() ?? [])]
    await Promise.all(terminals.map(endTerminal))
  }

  /** Ends the shells of a thread that is archived or deleted. */
  function watchThreads() {
    if (follow !== null) return
    const current = core.followThreads(null)
    follow = current
    void (async () => {
      try {
        for await (const frame of current.frames) {
          if (frame.type === "thread" && frame.summary.archived) {
            await endThread(frame.summary.id)
          } else if (frame.type === "gone") {
            await endThread(frame.thread)
          }
        }
      } catch {
        // The list ends when the runner stops.
      }
    })()
  }

  function start(thread: string, folder: string, size: TerminalSize) {
    const id = randomUUID()
    const decoder = new TextDecoder()
    // The PTY gives its end of output after the shell exits.
    const eof = Promise.withResolvers<void>()
    const readers = new Set<Reader>()
    const proc = Bun.spawn([shell, "-l"], {
      cwd: folder,
      env: shellEnv(source, shell),
      terminal: {
        cols: size.cols,
        rows: size.rows,
        name: "xterm-256color",
        data(_pty, bytes) {
          const text = decoder.decode(bytes, { stream: true })
          if (text === "") return
          keep(terminal, text)
          for (const reader of terminal.readers) {
            reader.push({ type: "output", data: text })
          }
        },
        exit() {
          eof.resolve()
        },
      },
    })
    const pty = proc.terminal
    if (pty === undefined) {
      proc.kill("SIGKILL")
      throw new Error("Bun gave the shell no terminal.")
    }
    const terminal: Terminal = {
      id,
      thread,
      proc,
      pty,
      kept: [],
      units: 0,
      exit: null,
      readers,
      done: Promise.resolve(),
    }
    terminal.done = (async () => {
      await proc.exited
      // The last output can come after the exit. A child that keeps the PTY
      // open would hold it for ever, so the wait has a limit.
      await Promise.race([eof.promise, Bun.sleep(DRAIN_MS)])
      const tail = decoder.decode()
      if (tail !== "") {
        keep(terminal, tail)
        for (const reader of readers) {
          reader.push({ type: "output", data: tail })
        }
      }
      terminal.exit = exitCodeOf(proc)
      pty.close()
      for (const reader of readers) {
        reader.push({ type: "exit", code: terminal.exit })
        reader.finish()
      }
    })()
    return terminal
  }

  return {
    list(thread) {
      if (!core.threads().some((row) => row.id === thread)) return null
      return [...(byThread.get(thread)?.values() ?? [])].map((terminal) => ({
        id: terminal.id,
        exit: terminal.exit,
      }))
    },

    create(thread, size) {
      if (stopped) {
        throw new TerminalRefused("thread_unknown", "The runner stops.")
      }
      const row = core.threads().find((one) => one.id === thread)
      if (row === undefined) {
        throw new TerminalRefused(
          "thread_unknown",
          "This runner holds no such thread.",
        )
      }
      if (row.archived) {
        throw new TerminalRefused(
          "thread_archived",
          "An archived thread gets no terminal.",
        )
      }
      const terminals = byThread.get(thread) ?? new Map<string, Terminal>()
      if (terminals.size >= TERMINALS_PER_THREAD) {
        throw new TerminalRefused(
          "terminal_limit",
          `A thread has at most ${TERMINALS_PER_THREAD} terminals. End one first.`,
        )
      }
      const placed = row.place.folder
      const folder = placed === undefined || placed === "" ? homedir() : placed
      let isFolder = false
      try {
        isFolder = statSync(folder).isDirectory()
      } catch {
        isFolder = false
      }
      if (!isFolder) {
        throw new TerminalRefused(
          "folder_missing",
          `The folder of this thread, ${folder}, is gone.`,
        )
      }
      watchThreads()
      const terminal = start(thread, folder, size)
      terminals.set(terminal.id, terminal)
      byThread.set(thread, terminals)
      return terminal.id
    },

    attach(thread, id) {
      const terminal = find(thread, id)
      if (terminal === undefined) return null
      const made = makeReader((reader) => terminal.readers.delete(reader))
      const kept = terminal.kept.join("")
      if (kept !== "") made.reader.push({ type: "output", data: kept })
      if (terminal.exit === null) {
        terminal.readers.add(made.reader)
      } else {
        made.reader.push({ type: "exit", code: terminal.exit })
        made.reader.finish()
      }
      return { frames: made.frames, close: made.close }
    },

    write(thread, id, data) {
      const terminal = find(thread, id)
      if (terminal === undefined) {
        throw new TerminalRefused("terminal_unknown", "No such terminal.")
      }
      if (terminal.exit !== null || terminal.pty.closed) {
        throw new TerminalRefused("terminal_ended", "The shell ended.")
      }
      terminal.pty.write(data)
    },

    resize(thread, id, size) {
      const terminal = find(thread, id)
      if (terminal === undefined) {
        throw new TerminalRefused("terminal_unknown", "No such terminal.")
      }
      if (terminal.exit !== null || terminal.pty.closed) {
        throw new TerminalRefused("terminal_ended", "The shell ended.")
      }
      terminal.pty.resize(size.cols, size.rows)
    },

    async end(thread, id) {
      const terminal = find(thread, id)
      if (terminal === undefined) return false
      await endTerminal(terminal)
      return true
    },

    async stopAll() {
      stopped = true
      follow?.close()
      const all = [...byThread.values()].flatMap((one) => [...one.values()])
      await Promise.all(all.map(endTerminal))
    },
  }
}
