// `start --json` and `stop --json` (runner spec 5.19). The risks: a runner
// that ends with the SSH session that started it, a second runner on one
// store, a stop that ends a runner of a service, and a stop that signals a
// process that a stale or planted run file names.
import { afterEach, expect, mock, test } from "bun:test"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { stoppedResult } from "../drivers/fake"
import { SOCKET_FILE } from "../launchd/paths"
import * as tools from "../system/tools"
import {
  processStart,
  readRunFile,
  readServed,
  RUN_FILE,
  startRunner,
  stopRunner,
  writeRunFile,
  writeServed,
} from "./start"

const MAIN = join(import.meta.dir, "..", "main.ts")

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
})

function kill(pid: number) {
  try {
    process.kill(pid, "SIGKILL")
  } catch {
    // Gone already.
  }
}

/** Whether pid 1 runs as the user of the test, as in some containers. */
/**
 * Whether pid 1 is ours, as in some containers: the tests of another user
 * skip. A ps that shows no pid 1 (`hidepid`) leaves it another user's, as
 * signal 0 still gives EPERM. A ps that does not run skips them.
 */
function pidOneIsOurs(): boolean {
  try {
    const ps = Bun.spawnSync([tools.systemTool("ps"), "-o", "uid=", "-p", "1"])
    return ps.stdout.toString().trim() === String(process.geteuid?.())
  } catch {
    return true
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** A data folder short enough for the socket path, and the env of a runner. */
function runnerEnv() {
  const folder = mkdtempSync(join(tmpdir(), "rs-"))
  const script = join(folder, "script.json")
  const result = { ...stoppedResult, status: "success", subtype: "success" }
  writeFileSync(
    script,
    JSON.stringify({
      start: { steps: [], result },
      resume: { steps: [], result },
    }),
  )
  const data = join(folder, "data")
  cleanups.push(() => {
    const run = readRunFile(data)
    if (run !== null) kill(run.pid)
    rmSync(folder, { recursive: true, force: true })
  })
  const env = {
    ...process.env,
    SHELL: "",
    TILLER_RUNNER_DATA: data,
    TILLER_RUNNER_LOGS: join(folder, "logs"),
    TILLER_RUNNER_FAKE_SCRIPT: script,
  }
  return { data, env }
}

async function cli(
  action: "start" | "stop",
  env: Record<string, string | undefined>,
  binary = "bun",
) {
  const child = Bun.spawn([binary, MAIN, action, "--json"], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const out = await new Response(child.stdout).text()
  return { status: await child.exited, line: JSON.parse(out) }
}

async function answers(socket: string): Promise<string | null> {
  try {
    const response = await fetch("http://runner/v1/info", {
      unix: socket,
      keepalive: false,
    })
    return ((await response.json()) as { id: string }).id
  } catch {
    return null
  }
}

test("a started runner outlives the hangup of its session, a second start reuses it, and stop ends it", async () => {
  const { data, env } = runnerEnv()
  // The SSH session: a process group that `start` runs in, and that stays
  // until the hangup, as the shell of a session does.
  const session = Bun.spawn(
    ["sh", "-c", `"$0" "$1" start --json; exec sleep 60`, "bun", MAIN],
    { env, stdout: "pipe", stderr: "ignore", detached: true },
  )
  cleanups.push(() => kill(session.pid))
  const reader = session.stdout.pipeThrough(new TextDecoderStream()).getReader()
  let out = ""
  while (!out.includes("\n")) {
    const chunk = await reader.read()
    if (chunk.done) break
    out += chunk.value
  }
  const first = JSON.parse(out)
  expect(first).toMatchObject({
    ok: true,
    status: "up",
    managed: "plain",
    started: true,
    build: "source",
  })
  const run = readRunFile(data)
  expect(run?.socket).toBe(first.socket)

  // The end of the session: SIGHUP to its whole group.
  process.kill(-session.pid, "SIGHUP")
  await session.exited
  expect(await answers(first.socket)).toBe(first.id)

  const second = await cli("start", env)
  expect(second.status).toBe(0)
  expect(second.line).toMatchObject({
    status: "up",
    managed: "plain",
    started: false,
    id: first.id,
  })

  const stop = await cli("stop", env)
  expect(stop).toEqual({
    status: 0,
    line: { ok: true, action: "stop", status: "down", stopped: true },
  })
  expect(existsSync(join(data, RUN_FILE))).toBe(false)
  expect(await answers(first.socket)).toBeNull()
  expect(run === null ? false : alive(run.pid)).toBe(false)
}, 60_000)

// Bug: the app and a terminal start the runner at the same moment. One runner
// serves, and the app says that the runner exited.
test("starts at the same moment each report the one runner that serves", async () => {
  const { env } = runnerEnv()
  const all = await Promise.all([1, 2, 3, 4].map(() => cli("start", env)))
  expect(all.map(({ line }) => line.status)).toEqual(["up", "up", "up", "up"])
  expect(new Set(all.map(({ line }) => line.id)).size).toBe(1)
}, 60_000)

test("stop refuses a runner that start did not start, and start reports it", async () => {
  const { data, env } = runnerEnv()
  // A runner that runs by hand, as a service or a terminal runs it.
  const runner = Bun.spawn(["bun", MAIN], {
    env,
    stdout: "pipe",
    stderr: "ignore",
  })
  cleanups.push(() => kill(runner.pid))
  const reader = runner.stdout.pipeThrough(new TextDecoderStream()).getReader()
  let out = ""
  while (!out.includes("The runner serves")) {
    const chunk = await reader.read()
    if (chunk.done) throw new Error("The runner exited.")
    out += chunk.value
  }
  // The reader goes on: a runner whose stdout closes ends at its next log
  // line (EPIPE), such as the gh sign-in line on a machine with no sign-in.
  const drain = async () => {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return
    }
  }
  void drain()
  expect(readRunFile(data)).toBeNull()

  const start = await cli("start", env)
  expect(start.line).toMatchObject({
    ok: true,
    status: "up",
    managed: "other",
    started: false,
  })
  const stop = await cli("stop", env)
  expect(stop.status).toBe(1)
  expect(stop.line).toMatchObject({ ok: false, managed: "other" })
  expect(await answers(join(data, SOCKET_FILE))).toBe(start.line.id)
}, 60_000)

/** The pids of the processes whose command holds `text`. */
async function processesWith(text: string): Promise<number[]> {
  const ps = Bun.spawn(["ps", "-A", "-o", "pid=", "-o", "command="], {
    stdout: "pipe",
  })
  const out = await new Response(ps.stdout).text()
  await ps.exited
  return out
    .split("\n")
    .filter((line) => line.includes(text))
    .map((line) => Number.parseInt(line.trim(), 10))
}

test("start with B gives plain plus stale, and only the stop of A ends the runner of A", async () => {
  const { data, env } = runnerEnv()
  // Binary B: another version of the runner, as a new app installs it.
  const other = mkdtempSync(join(tmpdir(), "rb-"))
  cleanups.push(() => rmSync(other, { recursive: true, force: true }))
  const binaryB = join(other, "bun")
  copyFileSync(process.execPath, binaryB)
  chmodSync(binaryB, 0o755)

  const startA = await cli("start", env)
  expect(startA.line).toMatchObject({ ok: true, status: "up", started: true })
  const run = readRunFile(data)
  if (run === null) throw new Error("No run file.")

  const startB = await cli("start", env, binaryB)
  expect(startB.line).toMatchObject({
    ok: true,
    status: "up",
    managed: "plain",
    started: false,
    stale: true,
    binary: run.binary,
    id: startA.line.id,
  })
  expect(readRunFile(data)?.pid).toBe(run.pid)
  expect(await processesWith(binaryB)).toEqual([])

  // A runner of A that does not answer: B waits, then gives up, and starts
  // no runner of its own.
  process.kill(run.pid, "SIGSTOP")
  try {
    const waited = await startRunner({
      folder: data,
      command: [binaryB, MAIN],
      execPath: binaryB,
      startWaitMs: 500,
    })
    expect(waited).toMatchObject({
      ok: true,
      status: "down",
      reason: "timeout",
    })
    expect(readRunFile(data)?.pid).toBe(run.pid)
    expect(await processesWith(binaryB)).toEqual([])
  } finally {
    process.kill(run.pid, "SIGCONT")
  }

  const stopB = await cli("stop", env, binaryB)
  expect(stopB.status).toBe(1)
  expect(stopB.line).toMatchObject({ ok: false, reason: "other-binary" })
  expect(readRunFile(data)?.pid).toBe(run.pid)
  expect(await answers(run.socket)).toBe(startA.line.id)

  const stopA = await cli("stop", env)
  expect(stopA.line).toMatchObject({ ok: true, stopped: true })
  expect(alive(run.pid)).toBe(false)
  expect(readRunFile(data)).toBeNull()
}, 60_000)

test("start does not start a second runner while a process holds the socket", async () => {
  const folder = mkdtempSync(join(tmpdir(), "rs-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const data = join(folder, "data")
  mkdirSync(data)
  // A runner that starts or is busy: it takes each connection and answers
  // none. No run file names it.
  const holder = Bun.listen({
    unix: join(data, SOCKET_FILE),
    socket: {
      open: (socket) => {
        socket.end()
      },
      data: () => {},
    },
  })
  cleanups.push(() => holder.stop(true))
  const spawned = join(folder, "spawned")
  const line = await startRunner({
    folder: data,
    command: ["sh", "-c", `touch '${spawned}'`],
    execPath: process.execPath,
    startWaitMs: 500,
  })
  expect(line).toMatchObject({ ok: true, status: "down", reason: "timeout" })
  expect(existsSync(spawned)).toBe(false)
  expect(readRunFile(data)).toBeNull()
})

// Each read of the runner had its own 5s limit, so a read that began near
// the end of the start wait ended up to 5s after it (runner issue 40).
test("a read of a runner that does not answer runs 5s past the start wait", async () => {
  const folder = mkdtempSync(join(tmpdir(), "rs-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const data = join(folder, "data")
  mkdirSync(data)
  // A process that takes each connection and never answers or closes it.
  const holder = Bun.listen({
    unix: join(data, SOCKET_FILE),
    socket: { data: () => {} },
  })
  cleanups.push(() => holder.stop(true))
  const began = performance.now()
  const line = await startRunner({
    folder: data,
    command: ["true"],
    execPath: process.execPath,
    startWaitMs: 500,
  })
  expect(line).toMatchObject({ ok: true, status: "down", reason: "timeout" })
  // The wait plus the last read of 1s, with room for a loaded machine, and
  // well under the 5s of a read with its own limit.
  expect(performance.now() - began).toBeLessThan(3500)
}, 20_000)

test("start with the service of the runner on the host starts that service, and a plain runner only when systemd does not", async () => {
  // Bug: after a reboot, the app connects while systemd starts the runner. A
  // second plain runner fails on the store of the first, or takes its place,
  // and the next reboot starts none of them.
  const { data } = runnerEnv()
  mkdirSync(data, { recursive: true })
  const plain = join(data, "plain-ran")
  const socket = join(data, SOCKET_FILE)
  const startedAt = await processStart(process.pid)
  if (startedAt === null) throw new Error("ps gave no start time.")
  const options = {
    folder: data,
    command: ["sh", "-c", `: > "${plain}"; exit 1`],
    execPath: process.execPath,
  }
  const service = {
    settle: async () => true,
    state: async () => "runs" as const,
    start: async () => {
      const server = Bun.serve({
        unix: socket,
        fetch: () => Response.json({ id: "of-the-service" }),
      })
      cleanups.push(() => void server.stop(true))
      writeRunFile(data, {
        // This process has the pid, so the cleanup must not find the file.
        pid: process.pid,
        startedAt,
        build: "test",
        binary: process.execPath,
        socket,
        atReboot: "starts",
      })
      return true
    },
  }
  try {
    expect(await startRunner({ ...options, service })).toMatchObject({
      status: "up",
      id: "of-the-service",
      managed: "plain",
      started: true,
      atReboot: "starts",
    })
    expect(existsSync(plain)).toBe(false)
  } finally {
    rmSync(join(data, RUN_FILE), { force: true })
    for (const cleanup of cleanups.splice(1)) cleanup()
  }

  await startRunner({
    ...options,
    service: { ...service, start: async () => false },
  })
  expect(existsSync(plain)).toBe(true)
})

// A newer runner may have migrated the store. An older runner on it fails at
// each start, uses up the start limit, and the host is down for every Mac.
test("start of a runner older than the served version refuses, and starts nothing", async () => {
  const folder = mkdtempSync(join(tmpdir(), "rs-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  writeServed(folder, "0.1.0-pre.10")
  const spawned = join(folder, "spawned")
  const options = {
    folder,
    command: ["sh", "-c", `touch '${spawned}'`],
    execPath: process.execPath,
    startWaitMs: 2000,
  }
  // pre.9 is below pre.10, which a compare of the text gets wrong.
  expect(await startRunner({ ...options, version: "0.1.0-pre.9" })).toEqual({
    ok: true,
    action: "start",
    status: "down",
    reason: "newer",
    version: "0.1.0-pre.10",
    error: expect.stringContaining("0.1.0-pre.10"),
  })
  expect(existsSync(spawned)).toBe(false)
  // The runner of the served version starts.
  await startRunner({ ...options, version: "0.1.0-pre.10" })
  expect(existsSync(spawned)).toBe(true)
})

// The app decides from `order` whether to update the runner on the host or
// to say that it is older itself. A compare of the text gets pre.9 and
// pre.10 wrong, and a run file of an older runner has no version.
test("start beside a live runner of another binary gives the version of its run file and the order", async () => {
  const folder = mkdtempSync(join(tmpdir(), "rs-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const socket = join(folder, SOCKET_FILE)
  const server = Bun.serve({
    unix: socket,
    fetch: () => Response.json({ id: "r1" }),
  })
  cleanups.push(() => void server.stop(true))
  // The live runner of the run file: a process of another binary.
  const other = Bun.spawn(["sleep", "60"], {
    stdout: "ignore",
    stderr: "ignore",
  })
  cleanups.push(() => kill(other.pid))
  const startedAt = await processStart(other.pid)
  if (startedAt === null) throw new Error("No start time.")
  const run = {
    pid: other.pid,
    startedAt,
    build: "b",
    binary: "/bin/sleep",
    socket,
  }
  const options = {
    folder,
    command: [],
    execPath: process.execPath,
    version: "0.1.0-pre.10",
  }
  const lines = []
  for (const version of ["0.1.0-pre.9", "0.1.0-pre.11", undefined]) {
    writeRunFile(folder, { ...run, version })
    lines.push(await startRunner(options))
  }
  expect(lines).toMatchObject([
    { status: "up", stale: true, id: "r1", version: "0.1.0-pre.9", order: -1 },
    { status: "up", stale: true, version: "0.1.0-pre.11", order: 1 },
    { status: "up", stale: true, version: null, order: null },
  ])
}, 20_000)

test("the served-version file only goes up", () => {
  const folder = mkdtempSync(join(tmpdir(), "rs-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  writeServed(folder, "0.1.0-pre.10")
  // An older runner that starts by hand or as a service does not lower it.
  writeServed(folder, "0.1.0-pre.9")
  expect(readServed(folder)).toBe("0.1.0-pre.10")
  writeServed(folder, "0.1.0-pre.11")
  expect(readServed(folder)).toBe("0.1.0-pre.11")
})

test("a stale or planted run file gets no signal", async () => {
  const folder = mkdtempSync(join(tmpdir(), "rs-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  // A process of the owner, which a run file names.
  const other = Bun.spawn(["sleep", "60"], {
    stdout: "ignore",
    stderr: "ignore",
  })
  cleanups.push(() => kill(other.pid))
  const startedAt = await processStart(other.pid)
  if (startedAt === null) throw new Error("No start time.")
  const options = { folder, command: [], execPath: process.execPath }
  const planted = {
    pid: other.pid,
    build: "source",
    binary: process.execPath,
    socket: join(folder, SOCKET_FILE),
  }

  // The pid and its start time match, but it runs another binary. The run
  // file stays: the stop of the binary that runs needs it.
  writeRunFile(folder, { ...planted, startedAt })
  expect(await stopRunner(options)).toMatchObject({
    ok: false,
    reason: "other-binary",
  })
  expect(existsSync(join(folder, RUN_FILE))).toBe(true)
  // The system gave the pid of a runner that ended to another process.
  writeRunFile(folder, { ...planted, startedAt: startedAt - 60_000 })
  expect(await stopRunner(options)).toMatchObject({ ok: true, stopped: false })

  expect(alive(other.pid)).toBe(true)
  expect(existsSync(join(folder, RUN_FILE))).toBe(false)
}, 20_000)

// `ps -o lstart=` reads the wall clock, so an NTP step moves the start time
// of a live runner. A stop that removed its run file then would turn it into
// a runner that `start` did not start, and a remove would go on past it.
test("a live runner binary whose start time moved keeps its run file and gets no signal", async () => {
  const folder = mkdtempSync(join(tmpdir(), "rs-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  // A process of the runner binary, as the runner of the run file is.
  const runner = Bun.spawn(
    [process.execPath, "-e", "setTimeout(() => {}, 60_000)"],
    { stdout: "ignore", stderr: "ignore" },
  )
  cleanups.push(() => kill(runner.pid))
  const startedAt = await processStart(runner.pid)
  if (startedAt === null) throw new Error("No start time.")
  writeRunFile(folder, {
    pid: runner.pid,
    startedAt: startedAt - 60_000,
    build: "source",
    binary: process.execPath,
    socket: join(folder, SOCKET_FILE),
  })
  expect(
    await stopRunner({ folder, command: [], execPath: process.execPath }),
  ).toMatchObject({ ok: false, reason: "start-changed" })
  expect(existsSync(join(folder, RUN_FILE))).toBe(true)
  expect(alive(runner.pid)).toBe(true)
}, 20_000)

// On macOS the binary check reads `lsof`. When it cannot (no `lsof`, a
// failed one, or one that prints no file), stop cannot tell the runner from
// another process, so the run file must stay. Linux reads /proc instead.
test.skipIf(process.platform !== "darwin")(
  "a moved start time keeps the run file when lsof is missing, fails or prints nothing",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "rs-"))
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
    const failed = join(folder, "lsof-fails")
    writeFileSync(failed, "#!/bin/sh\nexit 1\n")
    const empty = join(folder, "lsof-empty")
    writeFileSync(empty, "#!/bin/sh\nexit 0\n")
    chmodSync(failed, 0o755)
    chmodSync(empty, 0o755)
    const other = Bun.spawn(["sleep", "60"], {
      stdout: "ignore",
      stderr: "ignore",
    })
    cleanups.push(() => kill(other.pid))
    const startedAt = await processStart(other.pid)
    if (startedAt === null) throw new Error("No start time.")
    const real = { ...tools }
    const path = join(import.meta.dir, "..", "system", "tools.ts")
    try {
      for (const lsof of [join(folder, "no-lsof"), failed, empty]) {
        void mock.module(path, () => ({
          ...real,
          systemTool: (name: string) =>
            name === "lsof" ? lsof : real.systemTool(name),
        }))
        writeRunFile(folder, {
          pid: other.pid,
          startedAt: startedAt - 60_000,
          build: "source",
          binary: process.execPath,
          socket: join(folder, SOCKET_FILE),
        })
        expect(
          await stopRunner({ folder, command: [], execPath: process.execPath }),
        ).toMatchObject({ ok: false, reason: "start-changed" })
        expect(existsSync(join(folder, RUN_FILE))).toBe(true)
      }
    } finally {
      void mock.module(path, () => real)
    }
    expect(alive(other.pid)).toBe(true)
  },
  20_000,
)

// A binary check that fails after the signal must not count as a stop. Else
// the run file goes and a remove deletes the binary of a runner that runs.
test.skipIf(process.platform !== "darwin")(
  "a runner that ignores the signal keeps its run file when lsof fails after the signal",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "rs-"))
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
    const mark = join(folder, "lsof-ran")
    const lsof = join(folder, "lsof-once")
    writeFileSync(
      lsof,
      `#!/bin/sh\nif [ -e '${mark}' ]; then exit 1; fi\n: > '${mark}'\nprintf 'n%s\\n' '${process.execPath}'\n`,
    )
    chmodSync(lsof, 0o755)
    const runner = Bun.spawn(
      ["/bin/sh", "-c", "trap '' TERM; while :; do sleep 1; done"],
      { stdout: "ignore", stderr: "ignore" },
    )
    cleanups.push(() => kill(runner.pid))
    const startedAt = await processStart(runner.pid)
    if (startedAt === null) throw new Error("No start time.")
    writeRunFile(folder, {
      pid: runner.pid,
      startedAt,
      build: "source",
      binary: process.execPath,
      socket: join(folder, SOCKET_FILE),
    })
    const real = { ...tools }
    const path = join(import.meta.dir, "..", "system", "tools.ts")
    void mock.module(path, () => ({
      ...real,
      systemTool: (name: string) =>
        name === "lsof" ? lsof : real.systemTool(name),
    }))
    try {
      const line = await stopRunner({
        folder,
        command: [],
        execPath: process.execPath,
        stopWaitMs: 500,
      })
      expect(existsSync(mark)).toBe(true)
      expect(line).toMatchObject({ ok: false, action: "stop" })
      expect(existsSync(join(folder, RUN_FILE))).toBe(true)
    } finally {
      void mock.module(path, () => real)
    }
    expect(alive(runner.pid)).toBe(true)
  },
  20_000,
)

// A ps that fails after the signal must not count as a stop while the pid
// still lives. Else the run file goes and a remove deletes the binary of a
// runner that runs.
test("a runner that ignores the signal keeps its run file when ps fails after the signal", async () => {
  const folder = mkdtempSync(join(tmpdir(), "rs-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const mark = join(folder, "ps-ran")
  const ps = join(folder, "ps-once")
  writeFileSync(
    ps,
    `#!/bin/sh\nif [ -e '${mark}' ]; then exit 1; fi\n: > '${mark}'\nexec '${tools.systemTool("ps")}' "$@"\n`,
  )
  chmodSync(ps, 0o755)
  const runner = Bun.spawn(
    [
      process.execPath,
      "-e",
      "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)",
    ],
    { stdout: "pipe", stderr: "ignore" },
  )
  cleanups.push(() => kill(runner.pid))
  // The handler is on before the signal: the runner says so first.
  const reader = runner.stdout.getReader()
  await reader.read()
  reader.releaseLock()
  const startedAt = await processStart(runner.pid)
  if (startedAt === null) throw new Error("No start time.")
  writeRunFile(folder, {
    pid: runner.pid,
    startedAt,
    build: "source",
    binary: process.execPath,
    socket: join(folder, SOCKET_FILE),
  })
  const real = { ...tools }
  const path = join(import.meta.dir, "..", "system", "tools.ts")
  void mock.module(path, () => ({
    ...real,
    systemTool: (name: string) => (name === "ps" ? ps : real.systemTool(name)),
  }))
  try {
    const line = await stopRunner({
      folder,
      command: [],
      execPath: process.execPath,
      stopWaitMs: 500,
    })
    expect(existsSync(mark)).toBe(true)
    expect(line).toMatchObject({ ok: false, action: "stop" })
    expect(existsSync(join(folder, RUN_FILE))).toBe(true)
  } finally {
    void mock.module(path, () => real)
  }
  expect(alive(runner.pid)).toBe(true)
}, 20_000)

// Runner issue 38: the binary of a process of another user is hidden, and a
// hidden binary counted as "may be the runner", so a stale run file whose
// pid the system gave to such a process got start-changed on every stop,
// and the remove refused too. Pid 1 belongs to root, except as root or in a
// container whose pid 1 is the test user.
test.skipIf(process.geteuid?.() === 0 || pidOneIsOurs())(
  "a stale run file whose pid belongs to another user is removed by a stop",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "rs-"))
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
    writeRunFile(folder, {
      pid: 1,
      startedAt: Date.now(),
      build: "source",
      binary: process.execPath,
      socket: join(folder, SOCKET_FILE),
    })
    expect(
      await stopRunner({ folder, command: [], execPath: process.execPath }),
    ).toMatchObject({ ok: true, action: "stop", stopped: false })
    expect(existsSync(join(folder, RUN_FILE))).toBe(false)
  },
  20_000,
)

// Signal 0 to a live pid of another user gives EPERM. That pid lives, but
// it is not the runner, which runs as the user of the command, so the run
// file is stale even when ps cannot see the pid (as under `hidepid`, runner
// issue 38). Root gets no EPERM, so it skips, as does a container whose
// pid 1 is ours (runner issue 40).
test.skipIf(process.geteuid?.() === 0 || pidOneIsOurs())(
  "a live pid of another user is not the runner when ps fails",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "rs-"))
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
    const ps = join(folder, "ps-fails")
    writeFileSync(ps, "#!/bin/sh\nexit 1\n")
    chmodSync(ps, 0o755)
    writeRunFile(folder, {
      pid: 1,
      startedAt: Date.now(),
      build: "source",
      binary: process.execPath,
      socket: join(folder, SOCKET_FILE),
    })
    const real = { ...tools }
    const path = join(import.meta.dir, "..", "system", "tools.ts")
    void mock.module(path, () => ({
      ...real,
      systemTool: (name: string) =>
        name === "ps" ? ps : real.systemTool(name),
    }))
    try {
      expect(
        await stopRunner({ folder, command: [], execPath: process.execPath }),
      ).toMatchObject({ ok: true, stopped: false })
      expect(existsSync(join(folder, RUN_FILE))).toBe(false)
    } finally {
      void mock.module(path, () => real)
    }
  },
  20_000,
)
