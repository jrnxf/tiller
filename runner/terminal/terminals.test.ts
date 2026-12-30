// The tests of the terminals of a thread (runner spec 5.17). Each test runs
// a real `/bin/sh` in a real PTY, with a temp HOME, so no rc file of the
// owner runs. The shell prints what a test reads, such as its own pid, so
// no test reaches inside the set.
import { TERMINAL_KEEP_UNITS } from "@jrnxf/tiller/chat/protocol"
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { openTerminals, type TerminalCore, type Terminals } from "./terminals"

type Row = ReturnType<TerminalCore["threads"]>[number]
type Frame = TerminalCore["followThreads"] extends (cursor: null) => {
  frames: AsyncIterable<infer F>
}
  ? F
  : never

/** A core with a list that a test changes. */
function fakeCore(rows: Row[]) {
  const readers = new Set<(frame: Frame) => void>()
  const core: TerminalCore = {
    threads: () => rows,
    followThreads() {
      const queue: Frame[] = [{ type: "live" }]
      let wake: (() => void) | null = null
      let done = false
      const reader = (frame: Frame) => {
        queue.push(frame)
        wake?.()
      }
      readers.add(reader)
      async function* frames() {
        for (;;) {
          const frame = queue.shift()
          if (frame !== undefined) {
            yield frame
            continue
          }
          if (done) return
          await new Promise<void>((resolve) => {
            wake = resolve
          })
          wake = null
        }
      }
      return {
        frames: frames(),
        close() {
          done = true
          readers.delete(reader)
          wake?.()
        },
      }
    },
  }
  return {
    core,
    emit(frame: Frame) {
      for (const reader of readers) reader(frame)
    },
  }
}

const folders: string[] = []
const sets: Terminals[] = []

function tempFolder(): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "terminal-")))
  folders.push(folder)
  return folder
}

afterEach(async () => {
  await Promise.all(sets.splice(0).map((set) => set.stopAll()))
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function open(
  rows: Row[],
  env: Record<string, string | undefined> = {},
): ReturnType<typeof fakeCore> & { terminals: Terminals } {
  const fake = fakeCore(rows)
  const home = tempFolder()
  const terminals = openTerminals({
    core: fake.core,
    shell: "/bin/sh",
    env: { PATH: process.env.PATH, HOME: home, ...env },
    endWaitMs: 500,
  })
  sets.push(terminals)
  return { ...fake, terminals }
}

/** Reads the output of a terminal until it holds the text. */
async function readUntil(
  terminals: Terminals,
  thread: string,
  id: string,
  text: string | RegExp,
): Promise<string> {
  const reader = terminals.attach(thread, id)
  if (reader === null) throw new Error("No such terminal.")
  let seen = ""
  try {
    for await (const frame of reader.frames) {
      if (frame.type === "output") seen += frame.data
      const found =
        typeof text === "string" ? seen.includes(text) : text.test(seen)
      if (found) return seen
      if (frame.type === "exit") break
    }
  } finally {
    reader.close()
  }
  throw new Error(`The output ended before ${String(text)}:\n${seen}`)
}

/** The pid of the shell, as the shell prints it. */
async function pidOf(terminals: Terminals, thread: string, id: string) {
  terminals.write(thread, id, "echo pid=$$\n")
  const seen = await readUntil(terminals, thread, id, /pid=(\d+)\r?\n/)
  return Number(/pid=(\d+)\r?\n/.exec(seen)?.[1])
}

/** Waits until no process has the pid. */
async function gone(pid: number) {
  for (;;) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      expect((error as NodeJS.ErrnoException).code).toBe("ESRCH")
      return
    }
    await Bun.sleep(20)
  }
}

const SIZE = { cols: 80, rows: 24 }

/**
 * Starts a shell and waits for its prompt. A shell with a line editor
 * drops input that comes before it sets up the PTY, and a person types
 * after the prompt shows.
 */
async function start(terminals: Terminals, thread: string) {
  const id = terminals.create(thread, SIZE)
  await readUntil(terminals, thread, id, /[$#] $/)
  return id
}

describe("the terminals of a thread", () => {
  test("a shell starts in the folder of the place, else in home", async () => {
    // Risk: a command runs in the wrong repository.
    const folder = tempFolder()
    const { terminals } = open([
      { id: "a", archived: false, place: { folder } },
      { id: "b", archived: false, place: {} },
    ])
    const a = await start(terminals, "a")
    terminals.write("a", a, `printf 'cwd=%s\\n' "$(pwd)"\n`)
    await readUntil(terminals, "a", a, `cwd=${folder}\r\n`)
    const b = await start(terminals, "b")
    terminals.write("b", b, `printf 'cwd=%s\\n' "$(pwd)"\n`)
    await readUntil(terminals, "b", b, `cwd=${realpathSync(homedir())}\r\n`)
  }, 20_000)

  test("a key of the runner does not reach the shell, the SSH agent does", async () => {
    // Risk: a key of the runner leaks into a shell that an agent's folder
    // can steer. The runner reads its data folder from TILLER_RUNNER_DATA
    // (runner/main.ts). And with no SSH agent, a git push over SSH in the
    // shell asks for a passphrase or fails.
    const data = tempFolder()
    const { terminals } = open([{ id: "a", archived: false, place: {} }], {
      ...process.env,
      TILLER_RUNNER_DATA: data,
      SSH_AUTH_SOCK: "/home/user/.ssh/agent.sock",
      ANTHROPIC_API_KEY: "sk-ant-fake",
      CLAUDE_CODE_OAUTH_TOKEN: "fake-oauth-token",
      TILLER_MCP_TOKEN: "fake-mcp-token",
    })
    const id = await start(terminals, "a")
    terminals.write("a", id, `env; echo "end-$((2+3))"\n`)
    const seen = await readUntil(terminals, "a", id, "end-5")
    expect(seen).toContain("TERM=xterm-256color")
    expect(seen).toContain("SSH_AUTH_SOCK=/home/user/.ssh/agent.sock")
    for (const key of [
      "TILLER_RUNNER_DATA",
      "ANTHROPIC_API_KEY",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "TILLER_MCP_TOKEN",
    ]) {
      expect(seen).not.toContain(key)
    }
  }, 20_000)

  test("archive, delete and the stop of the runner end the shell", async () => {
    // Risk: a hidden shell outlives its thread or the runner.
    const { terminals, emit } = open([
      { id: "a", archived: false, place: {} },
      { id: "b", archived: false, place: {} },
      { id: "c", archived: false, place: {} },
    ])
    const a = await start(terminals, "a")
    const b = await start(terminals, "b")
    const c = await start(terminals, "c")
    const pids = await Promise.all([
      pidOf(terminals, "a", a),
      pidOf(terminals, "b", b),
      pidOf(terminals, "c", c),
    ])

    emit({ type: "thread", summary: { id: "a", archived: true } })
    await gone(pids[0] ?? 0)
    expect(terminals.list("a")).toEqual([])

    emit({ type: "gone", thread: "b" })
    await gone(pids[1] ?? 0)

    await terminals.stopAll()
    await gone(pids[2] ?? 0)
  }, 20_000)

  test("a second reader gets the last kept output", async () => {
    // Risk: the screen is lost on reopen, or the kept output grows without
    // end.
    const { terminals } = open([{ id: "a", archived: false, place: {} }])
    const id = await start(terminals, "a")
    terminals.write(
      "a",
      id,
      `head -c 1200000 /dev/zero | tr '\\0' a; echo "end-$((2+3))"\n`,
    )
    // Each reader reads the kept output first, so a reader that starts
    // after the end sees all of it in its first frame.
    for (;;) {
      const reader = terminals.attach("a", id)
      if (reader === null) throw new Error("No such terminal.")
      const iterator = reader.frames[Symbol.asyncIterator]()
      const first = await iterator.next()
      reader.close()
      const data =
        first.done !== true && first.value.type === "output"
          ? first.value.data
          : ""
      if (data.includes("end-5\r\n")) {
        expect(data.length).toBe(TERMINAL_KEEP_UNITS)
        // The front went: the prompt and the typed line are not there.
        expect(data.slice(0, 1000)).toBe("a".repeat(1000))
        return
      }
      await Bun.sleep(50)
    }
  }, 20_000)

  test("a resize reaches the PTY", async () => {
    // Risk: a full-screen tool draws at the wrong size.
    const { terminals } = open([{ id: "a", archived: false, place: {} }])
    const id = await start(terminals, "a")
    terminals.resize("a", id, { cols: 120, rows: 40 })
    terminals.write("a", id, "stty size\n")
    await readUntil(terminals, "a", id, "40 120\r\n")
  }, 20_000)
})
