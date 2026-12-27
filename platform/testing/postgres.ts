import { spawn, spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import {
  appendFileSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "pg"

/**
 * The longest time of each step. A step that takes longer is stuck. Measured on
 * 12 cores, idle and then at a load of 55 (the slowest run of about 180):
 *
 *   initdb            0.3s    12s
 *   pg_ctl start -w   0.1s    1.6s
 *   first connection  3ms     0.7s
 *   CREATE DATABASE   17ms    1.2s
 *   DROP DATABASE     0.2s    0.2s
 *   pg_ctl stop       0.1s    0.9s
 *
 * The DROP row is the slowest of 40 drops, one at a time, with no load and then
 * with 14 busy loops. Drops sent all at once took 1.3s to 1.7s (p90) at the
 * same load, because each one forces a checkpoint. The limit of 10s is far
 * above the one-at-a-time time on purpose: a stuck server fails with a message.
 */
const TIMEOUT_MS = {
  initdb: 30_000,
  start: 15_000,
  ready: 10_000,
  // The connection and the query of a CREATE DATABASE each have this limit.
  create: 10_000,
  // The connection and the query of a DROP DATABASE each have this limit.
  // `stop` does not wait for its drops, so this is not bound by the 5s
  // default timeout of an `afterAll` hook.
  drop: 10_000,
  // A CREATE DATABASE waits this long behind the tasks in the queue, the drops
  // of earlier files first. Then it fails and names the wait.
  queue: 30_000,
  stop: 4_000,
}

/**
 * The timeout for a `beforeAll` hook that calls `startPostgres`. It is longer
 * than all the steps of a cluster start together, so a stuck step fails with
 * its own message before the hook times out.
 */
export const POSTGRES_START_TIMEOUT_MS =
  // The check of a cluster that runs already.
  TIMEOUT_MS.ready +
  TIMEOUT_MS.initdb +
  TIMEOUT_MS.start +
  TIMEOUT_MS.ready +
  TIMEOUT_MS.queue +
  2 * TIMEOUT_MS.create +
  // The stop after a failed start.
  TIMEOUT_MS.stop +
  5_000

export type TestPostgres = {
  /** URL of a fresh, empty database made for this test file. */
  url: string
  /** Makes one more empty database and returns its URL. */
  createDatabase: () => Promise<string>
  /**
   * Drops a database that createDatabase made, with the connections that are
   * still open to it. Safe to call twice.
   */
  dropDatabase: (url: string) => Promise<void>
  /**
   * Drops `url` and each database from `createDatabase` that is not dropped
   * yet. The cluster stays up for the next test file. Safe to call twice: the
   * second call finds nothing to drop.
   * It returns at once and does not wait for the drops. It writes their names
   * to a file in the cluster folder and starts them one at a time in the
   * background. The next `createDatabase` of any module instance of this
   * process (a file of `bun test --isolate` has its own) first runs the drops
   * that are left, and then makes its database. A drop that never runs, for
   * example after the last file, ends with the cluster at the end of the run.
   * Never throws: it warns about a database it cannot drop, which stays until
   * the cluster stops at the end of the run.
   */
  stop: () => Promise<void>
}

// PG_BIN lets a machine point at a Postgres 17 install that is not on PATH.
function binary(name: string): string {
  const dir = process.env.PG_BIN
  return dir ? join(dir, name) : name
}

/**
 * Whether this machine has the Postgres programs that `startPostgres` runs.
 * A host that uses a Postgres on another machine has none of them.
 */
export function hasPostgresPrograms(): boolean {
  return Bun.which(binary("initdb")) !== null
}

// Homebrew builds stop at start-up on macOS unless the locale is valid.
const env = { ...process.env, LC_ALL: "C.UTF-8" }

class StepError extends Error {
  constructor(
    message: string,
    readonly timedOut: boolean,
  ) {
    super(message)
  }
}

/** Runs one Postgres program, and kills it when it takes too long. */
function run(
  step: string,
  program: string,
  args: string[],
  timeoutMs: number,
): void {
  const result = spawnSync(binary(program), args, {
    encoding: "utf8",
    env,
    timeout: timeoutMs,
    // initdb catches SIGTERM and exits only when its current step ends. `bun
    // test` also sends this signal when a hook times out during the call.
    killSignal: "SIGKILL",
  })
  if (result.status === 0) return
  const error = result.error as NodeJS.ErrnoException | undefined
  const timedOut = error?.code === "ETIMEDOUT"
  const end = result.signal
    ? `signal ${result.signal}`
    : `exit status ${result.status ?? "none"}`
  const reason = timedOut ? "timed out" : error?.message
  // initdb names the step that it is in on stdout.
  const stdout = result.stdout?.trim().split("\n").slice(-5).join("\n")
  throw new StepError(
    [
      `${step} failed${reason ? `: ${reason}` : ""} (timeout ${timeoutMs}ms, ${end})`,
      `stderr: ${result.stderr?.trim() || "(empty)"}`,
      `last stdout: ${stdout || "(empty)"}`,
    ].join("\n"),
    timedOut,
  )
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

// The settings trade durability for speed: the cluster lives for one test run.
//
// `jit=off` is not for speed on the usual test. A test that forbids a plan node
// (for example `SET enable_sort = off` on a query that ends in an ORDER BY)
// gets a plan that costs more than 1e10, because Postgres adds that cost to a
// disabled node. A plan that must use the disabled node, such as the Sort of an
// ORDER BY, is then far above `jit_above_cost`. An EXPLAIN of it starts LLVM in
// the backend, which loads libLLVM from disk and compiles the plan. Forbidding
// a seq scan alone does not do this when an index serves the plan: that plan
// costs a few thousand. A normal test query also costs far less than
// `jit_above_cost`, so a test with a disabled node is where the JIT starts, on
// a backend that has never used it. The setting is a guard for such tests.
// Measured on the CI image (Postgres 17.12, 4 cores, cold page cache) for the
// old version of the test "reads the samples through the window index", which
// disabled the sort, 20 runs each. A busy loop is one process that spins on a
// core, so 48 and 96 loops on 4 cores are 12 and 24 times oversubscribed, far
// above the load of a CI job:
//
//   load                  JIT on                       JIT off
//   none                  0.4s to 0.6s (one 3.9s)      3ms to 7ms
//   48 busy loops         0.4s to 1.7s                 15ms to 100ms
//   96 busy loops         1.7s to 5.1s (one failed)    0.2s to 0.7s
//
// Between the runs the backend showed state `active`, no wait event and no
// ungranted lock, so the time was work and not a wait. The JIT never helps on
// the small tables of a test.
const serverOptions = [
  "fsync=off",
  "synchronous_commit=off",
  "full_page_writes=off",
  "listen_addresses=127.0.0.1",
  "unix_socket_directories=",
  "max_connections=100",
  "jit=off",
  "wal_level=minimal",
  "max_wal_senders=0",
  "min_wal_size=32MB",
  "max_wal_size=64MB",
]

async function waitUntilReady(url: string): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS.ready
  for (;;) {
    const client = new Client({
      connectionString: url,
      // A server that accepts and never answers would block with no limit.
      // The value 0 means no limit, so the least value is 1.
      connectionTimeoutMillis: Math.max(1, deadline - Date.now()),
    })
    try {
      await client.connect()
      await client.end()
      return
    } catch (error) {
      await client.end().catch(() => undefined)
      if (Date.now() >= deadline) {
        throw new Error(
          `PostgreSQL ready check failed (timeout ${TIMEOUT_MS.ready}ms): ${(error as Error).message}`,
          { cause: error },
        )
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
}

function logTail(file: string): string {
  try {
    return readFileSync(file, "utf8").trim().split("\n").slice(-10).join("\n")
  } catch {
    return "(none)"
  }
}

type Cluster = {
  createDatabase: () => Promise<string>
  dropDatabase: (url: string) => Promise<void>
  /** Writes the names to the file of pending drops and drops them in the background. */
  dropLater: (urls: string[]) => void
}

type Shared = {
  cluster: Cluster
  port: number
  folder: string
}

// The folder of the cluster of this process. The pid in the name lets a test
// file that `bun test --isolate` loads with fresh modules find the cluster.
// Each worker of `bun test --parallel` is a process, so each has its own.
const FOLDER_PREFIX = `tiller-pg-${process.pid}-`
// Holds the port, once the server runs.
const PORT_FILE = "port"

// Waits until the process with the pid `$1` is gone, then stops the server and
// removes the folder. The other arguments are pg_ctl, the data folder and the
// cluster folder. The subshell runs in the background, so the reaper outlives
// the `sh` that starts it: `bun test --isolate` kills the children of a test
// file and closes its pipes when the file ends.
const REAPER_SCRIPT = `(
  while kill -0 "$1" 2>/dev/null; do sleep 1; done
  "$2" stop -D "$3" -m immediate -t 10
  rm -rf "$4"
) </dev/null >/dev/null 2>&1 &`

/**
 * Starts the process that stops the cluster when this process ends. `bun test`
 * fires no `exit` event, and a signal or a hard kill (SIGKILL) skips any
 * handler, so the reaper watches the pid. It runs in a session of its own, so
 * the Ctrl-C that ends the test run does not reach it.
 */
async function startReaper(data: string, folder: string): Promise<void> {
  const args = [String(process.pid), binary("pg_ctl"), data, folder]
  const starter = spawn("sh", ["-c", REAPER_SCRIPT, "reaper", ...args], {
    detached: true,
    env,
    stdio: "ignore",
  })
  let code: number | null
  try {
    ;[code] = (await once(starter, "exit")) as [number | null]
  } catch (error) {
    code = null
    console.warn(error)
  }
  if (code !== 0) {
    throw new Error(
      `The start of the reaper of the test cluster failed (exit ${code ?? "none"}).`,
    )
  }
}

/**
 * Stops the server, if one runs, and removes the folder. It never throws: an
 * error here would hide the error that came first.
 */
function cleanUpSync(folder: string): void {
  const data = join(folder, "data")
  try {
    if (existsSync(join(data, "postmaster.pid"))) {
      run(
        "pg_ctl stop",
        "pg_ctl",
        ["stop", "-D", data, "-m", "immediate"],
        TIMEOUT_MS.stop,
      )
    }
  } catch (error) {
    // A server that crashed leaves its pid file, and the stop then fails.
    if ((error as StepError).timedOut) console.warn(error)
  }
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
  } catch (error) {
    console.warn(error)
  }
}

/**
 * Runs one task after the earlier ones end. A test file that makes many
 * databases (the recovery tests make one per test) would else send all its
 * DROP DATABASE statements at once. Each one forces a checkpoint, so the server works
 * through them in line, and the client gives up while the work is still in
 * the line. The next file then waits for its CREATE DATABASE behind the rest
 * of the line and times out.
 */
function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve()
  let length = 0
  return {
    run: <T>(task: () => Promise<T>): Promise<T> => {
      length++
      const result = tail.then(task).finally(() => {
        length--
      })
      tail = result.catch(() => undefined)
      return result
    },
    /** The tasks that wait or run now. */
    length: () => length,
  }
}

// The names of the drops that wait. A file of the cluster folder holds them,
// so each module instance of the process sees them: `bun test --isolate` loads
// each test file with fresh modules, and a queue in memory is lost with them.
// The reads and writes are synchronous, so no two of them mix in one process.
const PENDING_FILE = "drops"
const DATABASE_NAME = /^test_[0-9a-f]{16}$/

function pendingDrops(folder: string): string[] {
  try {
    return readFileSync(join(folder, PENDING_FILE), "utf8")
      .split("\n")
      .filter((name) => DATABASE_NAME.test(name))
  } catch {
    return []
  }
}

function addPendingDrops(folder: string, names: string[]): void {
  if (names.length === 0) return
  appendFileSync(join(folder, PENDING_FILE), `${names.join("\n")}\n`)
}

function removePendingDrop(folder: string, name: string): void {
  const left = pendingDrops(folder).filter((n) => n !== name)
  writeFileSync(join(folder, PENDING_FILE), left.map((n) => `${n}\n`).join(""))
}

/** The databases of the server at `port`, whose files are in `folder`. */
function clusterAt(port: number, folder: string): Cluster {
  const adminUrl = `postgres://postgres@127.0.0.1:${port}/postgres`
  const queue = serialQueue()
  const nameOf = (url: string): string => {
    const parsed = new URL(url)
    const name = parsed.pathname.slice(1)
    if (parsed.port !== String(port) || !DATABASE_NAME.test(name)) {
      throw new Error(`${url} is not a test database of this cluster.`)
    }
    return name
  }
  const adminNow = async (step: string, query: string, timeoutMs: number) => {
    const client = new Client({
      connectionString: adminUrl,
      connectionTimeoutMillis: timeoutMs,
      query_timeout: timeoutMs,
    })
    try {
      await client.connect()
      await client.query(query)
    } catch (error) {
      throw new Error(
        `${step} failed (timeout ${timeoutMs}ms): ${(error as Error).message}`,
        { cause: error },
      )
    } finally {
      await client.end().catch(() => undefined)
    }
  }

  // A closed pool can still hold a connection for a moment, so FORCE.
  const dropNow = (name: string) =>
    adminNow(
      "DROP DATABASE",
      `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`,
      TIMEOUT_MS.drop,
    )

  // Runs the drops in the file one at a time. A drop that fails is warned
  // about and leaves the file, so it does not hold up each later CREATE.
  const runPendingDrops = async (cancelled: () => boolean) => {
    for (const name of pendingDrops(folder)) {
      if (cancelled()) return
      try {
        await dropNow(name)
      } catch (error) {
        console.warn(`Could not drop the test database ${name}:`, error)
      }
      removePendingDrop(folder, name)
    }
  }

  return {
    createDatabase: async () => {
      const name = `test_${randomBytes(8).toString("hex")}`
      const enqueuedAt = Date.now()
      const tasksAhead = queue.length()
      const dropsAhead = pendingDrops(folder).length
      let state: "waiting" | "running" | "gave-up" = "waiting"
      let timer: ReturnType<typeof setTimeout> | undefined
      const gaveUp = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          state = "gave-up"
          reject(
            new Error(
              `CREATE DATABASE waited ${Date.now() - enqueuedAt}ms in the queue (limit ${TIMEOUT_MS.queue}ms). The queue had ${tasksAhead} tasks and ${dropsAhead} drops of earlier test files when it started. Those drops are slow.`,
            ),
          )
        }, TIMEOUT_MS.queue)
      })
      const created = queue.run(async () => {
        // The drops of earlier files come first, also those of a file that
        // another module instance of this process ran.
        await runPendingDrops(() => state === "gave-up")
        // The caller has failed already, so make no database that nobody drops.
        if (state === "gave-up") return
        state = "running"
        clearTimeout(timer)
        await adminNow(
          "CREATE DATABASE",
          `CREATE DATABASE ${name}`,
          TIMEOUT_MS.create,
        )
      })
      try {
        await Promise.race([created, gaveUp])
      } finally {
        clearTimeout(timer)
      }
      return `postgres://postgres@127.0.0.1:${port}/${name}`
    },
    dropDatabase: async (url) => {
      const name = nameOf(url)
      await queue.run(() => dropNow(name))
    },
    dropLater: (urls) => {
      addPendingDrops(folder, urls.map(nameOf))
      queue
        .run(() => runPendingDrops(() => false))
        .catch((error: unknown) => {
          console.warn("Could not run the pending test database drops:", error)
        })
    },
  }
}

/**
 * Finds a running cluster of this process that a module instance of an
 * earlier test file started.
 */
async function findCluster(): Promise<Shared | undefined> {
  const root = tmpdir()
  const names = await readdir(root).catch(() => [] as string[])
  for (const name of names.filter((n) => n.startsWith(FOLDER_PREFIX))) {
    const raw = await readFile(join(root, name, PORT_FILE), "utf8").catch(
      () => "",
    )
    const port = Number.parseInt(raw, 10)
    if (Number.isInteger(port) && (await answers(port))) {
      return {
        cluster: clusterAt(port, join(root, name)),
        port,
        folder: join(root, name),
      }
    }
  }
  return undefined
}

/** Whether a server answers at `port`. A server that is gone refuses at once. */
async function answers(port: number): Promise<boolean> {
  const client = new Client({
    connectionString: `postgres://postgres@127.0.0.1:${port}/postgres`,
    connectionTimeoutMillis: TIMEOUT_MS.ready,
  })
  try {
    await client.connect()
    return true
  } catch {
    return false
  } finally {
    await client.end().catch(() => undefined)
  }
}

/**
 * Starts a throwaway PostgreSQL cluster in a temp folder. It runs until this
 * process ends, and then its reaper stops the server and removes the folder.
 */
async function startCluster(): Promise<Shared> {
  const folder = await mkdtemp(join(tmpdir(), FOLDER_PREFIX))
  const data = join(folder, "data")
  try {
    await startReaper(data, folder)
    run(
      "initdb",
      "initdb",
      [
        "-D",
        data,
        "-U",
        "postgres",
        "--auth=trust",
        "--no-sync",
        "--encoding=UTF8",
        "--locale=C",
      ],
      TIMEOUT_MS.initdb,
    )

    // A port can be taken between the check and the start, so retry.
    let port = 0
    for (let attempt = 0; ; attempt++) {
      port = await freePort()
      try {
        run(
          "pg_ctl start",
          "pg_ctl",
          [
            "start",
            "-w",
            "-D",
            data,
            "-l",
            join(folder, "server.log"),
            "-o",
            [...serverOptions, `port=${port}`]
              .map((o) => `-c "${o}"`)
              .join(" "),
          ],
          TIMEOUT_MS.start,
        )
        break
      } catch (error) {
        const failure = error as StepError
        // A stuck start is not a taken port, so it gets no second try.
        if (!failure.timedOut && attempt < 4) continue
        failure.message += `\nserver log: ${logTail(join(folder, "server.log"))}`
        throw failure
      }
    }

    await waitUntilReady(`postgres://postgres@127.0.0.1:${port}/postgres`)
    await writeFile(join(folder, PORT_FILE), String(port))
    return { cluster: clusterAt(port, folder), port, folder }
  } catch (error) {
    cleanUpSync(folder)
    throw error
  }
}

// The cluster of this process. A failed start stays failed, so the next test
// file fails at once and does not wait for the same stuck step again.
let shared: Promise<Shared> | undefined

/**
 * Gives a test file its own empty database. The first call of a process
 * starts a throwaway PostgreSQL cluster, and each later call reuses it, so a
 * whole `bun test` run holds one cluster and not one for each file. The
 * cluster stops and its folder goes when the process ends, also on Ctrl-C or a
 * kill. Call `stop` in `afterAll`: it queues the drops of the databases of this
 * file and returns at once.
 */
export async function startPostgres(): Promise<TestPostgres> {
  shared ??= findCluster().then((found) => found ?? startCluster())
  let current = await shared
  // A server that died (a crash, the OOM killer) would fail every later file.
  if (!(await answers(current.port))) {
    cleanUpSync(current.folder)
    shared = startCluster()
    current = await shared
  }
  const { cluster } = current
  const made = new Set<string>()

  const createDatabase = async () => {
    const url = await cluster.createDatabase()
    made.add(url)
    return url
  }
  const dropDatabase = async (url: string) => {
    await cluster.dropDatabase(url)
    made.delete(url)
  }

  return {
    url: await createDatabase(),
    createDatabase,
    dropDatabase,
    stop: async () => {
      // Take the names first, so a second call finds nothing to queue.
      const urls = [...made]
      made.clear()
      try {
        cluster.dropLater(urls)
      } catch (error) {
        console.warn("Could not queue the test database drops:", error)
      }
    },
  }
}
