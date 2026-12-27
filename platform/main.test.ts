// The stop for a deploy, on a real service process (spec 5.5). The service
// is platform/main.ts with a fake claude binary (tests/support/stop-service.ts),
// so no model runs. SIGTERM must stop the live run at once, exit with 0
// within the bound, and keep the run in `running`. The next start resumes it.
//
// The start of a fresh install: the project of an installer begins with an
// empty agents folder, and the host probe asks GET /api/agents.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { getRun, readEventsAfter } from "@/platform/db/runs"
import { serviceOf, startService, stopBoundMs } from "@/platform/main"
import { recoveryPrompt } from "@/platform/runs/recovery"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { realClock } from "@/platform/triggers/relay"
import { startFakeQueue } from "@/tests/support/fake-queue"
import {
  freePort,
  spawnService,
  until,
  type ServiceProcess,
} from "@/tests/support/service-process"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { Subprocess } from "bun"

import type { MachineResponse } from "@/platform/http/api-types"
import type { FakeStep } from "@/tests/support/fake-claude"

const root = realpathSync(mkdtempSync(join(tmpdir(), "main-test-")))
const support = join(import.meta.dir, "../tests/support")
const sdkFixtures = join(import.meta.dir, "../tests/fixtures/sdk")

let postgres: TestPostgres
let db: Db
let databaseUrl: string
const children: Subprocess[] = []

beforeAll(async () => {
  postgres = await startPostgres()
  databaseUrl = await postgres.createDatabase()
  await migrate(databaseUrl)
  db = createDb(databaseUrl)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL")
      await child.exited
    }
  }
  await db?.close()
  await postgres?.stop()
  rmSync(root, { recursive: true, force: true })
})

type LogEntry = { kind: string; [key: string]: unknown }

// A fake claude that plays the steps, as in the SDK runner tests.
function fakeClaude(name: string, steps: FakeStep[]) {
  const dir = join(root, name)
  mkdirSync(dir)
  const logPath = join(dir, "log.jsonl")
  const scriptPath = join(dir, "script.json")
  const executable = join(dir, "claude")
  writeFileSync(
    scriptPath,
    JSON.stringify({ steps, log: logPath, fixtureDir: sdkFixtures }),
  )
  writeFileSync(
    executable,
    `#!/bin/sh\nexec "${process.execPath}" "${join(support, "fake-claude.ts")}" "${scriptPath}" "$@"\n`,
  )
  chmodSync(executable, 0o755)
  return {
    executable,
    log(): LogEntry[] {
      if (!existsSync(logPath)) return []
      return readFileSync(logPath, "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as LogEntry)
    },
  }
}

async function start(
  port: number,
  executable: string,
): Promise<ServiceProcess> {
  const service = await spawnService(join(support, "stop-service.ts"), {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: process.env.TMPDIR,
    NODE_ENV: "test",
    DATABASE_URL: databaseUrl,
    DATA_DIR: join(root, "data"),
    PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
    LISTEN_HOST: "127.0.0.1",
    LISTEN_PORT: String(port),
    CLAUDE_CODE_OAUTH_TOKEN: "plan-token-for-tests",
    FAKE_CLAUDE: executable,
  })
  children.push(service.process)
  return service
}

test("SIGTERM stops a live run at once and exits, and the next start resumes the run", async () => {
  const port = await freePort()
  // The first stream starts and then hangs, as a run in the middle of a
  // model call.
  const first = fakeClaude("first", [
    { type: "wait_user" },
    { type: "fixture", file: "text.jsonl", to: 2 },
    { type: "hang" },
  ])
  const service = await start(port, first.executable)
  const api = fetchAs(await signIn(db))
  const response = await api(`${service.url}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: service.url },
    body: JSON.stringify({ agentId: "plain" }),
  })
  expect(response.status).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }
  await until("run.start", async () => {
    const events = await readEventsAfter(db, run.id, 0)
    return events.some((event) => event.type === "run.start") ? true : null
  })

  const signalled = Date.now()
  service.process.kill("SIGTERM")
  expect(await service.process.exited).toBe(0)
  const stopMs = Date.now() - signalled
  console.log(`the stop took ${stopMs} ms`)
  expect(stopMs).toBeLessThan(stopBoundMs)
  // The child got no interrupt request, and the run stays in `running`.
  expect(first.log().filter((entry) => entry.subtype === "interrupt")).toEqual(
    [],
  )
  expect((await getRun(db, run.id))?.state).toBe("running")

  // The second stream ends the turn.
  const second = fakeClaude("second", [
    { type: "wait_user" },
    { type: "fixture", file: "text.jsonl" },
  ])
  const restarted = await start(port, second.executable)
  expect(restarted.recovered).toEqual([run.id])
  const ended = await until("end of the run", async () => {
    const found = await getRun(db, run.id)
    return found?.state === "running" ? null : found
  })
  expect(ended?.state).toBe("succeeded")
  // The new stream resumed the session of the first, with no user action.
  const log = second.log()
  const argv = log.find((entry) => entry.kind === "argv")?.argv as string[]
  expect(argv).toContain(`--resume=${ended?.sessionId}`)
  const prompt = JSON.stringify(log.find((entry) => entry.kind === "user"))
  expect(prompt).toContain(recoveryPrompt)

  restarted.process.kill("SIGINT")
  expect(await restarted.process.exited).toBe(0)
}, 30_000)

test("a stop whose queue fails still stops the runs, the server and the pool", async () => {
  // A real pool on the test database. The other parts record their stop.
  const ownDb = createDb(databaseUrl)
  await ownDb.query("SELECT 1")
  let runsSuspended = false
  let serverStopped = false
  const service = serviceOf({
    db: ownDb,
    engine: {
      runs: async () => {
        runsSuspended = true
        return ["run-1"]
      },
      notifier: () => undefined,
      credentialHealth: () => undefined,
      ticketChanges: async () => undefined,
      sweeper: async () => undefined,
      attachmentSweeper: async () => undefined,
      titles: async () => undefined,
      modelProxy: async () => undefined,
    },
    triggers: {
      stop: async () => {
        throw new Error("The queue did not stop.")
      },
    } as unknown as Parameters<typeof serviceOf>[0]["triggers"],
    server: {
      url: "http://127.0.0.1:1",
      stop: async () => void (serverStopped = true),
    } as unknown as Parameters<typeof serviceOf>[0]["server"],
    recovered: [],
  })

  await expect(service.stop()).rejects.toThrow("The queue did not stop.")

  expect(runsSuspended).toBe(true)
  expect(serverStopped).toBe(true)
  // The pool is closed: a new query is refused.
  await expect(ownDb.query("SELECT 1")).rejects.toThrow()
})

async function machineOf(
  url: string,
  api: ReturnType<typeof fetchAs>,
): Promise<MachineResponse> {
  const response = await api(`${url}/api/machine`)
  expect(response.status).toBe(200)
  return (await response.json()) as MachineResponse
}

test("with the relay settings the service pulls the queue and starts the run of a message, and with none the puller is off", async () => {
  // Bug: the service never reads the queue of the relay, so no event from the
  // internet starts a run. Or a service with no relay settings calls the
  // queue API with no token.
  const ownUrl = await postgres.createDatabase()
  const ownDb = createDb(ownUrl)
  const queue = startFakeQueue({ clock: realClock })
  // The service migrates the database at its start, so the sign-in waits
  // for it.
  let api: ReturnType<typeof fetchAs> | undefined
  const signedIn = async () => (api ??= fetchAs(await signIn(ownDb)))
  const secret = "relay-wiring-secret"
  const body = JSON.stringify({ event: "pushed" })
  const deliveryId = "relay-wiring-delivery"
  queue.sendRelay({
    agentId: "webhook-agent",
    receivedAt: new Date().toISOString(),
    headers: {
      "content-type": "application/json",
      "x-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
      "x-delivery-id": deliveryId,
    },
    body: Buffer.from(body).toString("base64"),
  })
  const claude = fakeClaude("relay", [
    { type: "wait_user" },
    { type: "fixture", file: "text.jsonl" },
  ])
  const env = async (relay: boolean) => {
    const port = await freePort()
    return {
      DATABASE_URL: ownUrl,
      DATA_DIR: join(root, "relay-data"),
      PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
      LISTEN_HOST: "127.0.0.1",
      LISTEN_PORT: String(port),
      ANTHROPIC_API_KEY: "api-key-for-tests",
      WEBHOOK_SECRET_WEBHOOK_AGENT: secret,
      ...(relay
        ? {
            CLOUDFLARE_ACCOUNT_ID: queue.relay.accountId,
            CLOUDFLARE_RELAY_QUEUE_ID: queue.relay.queueId,
            CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN: queue.relay.queueToken,
          }
        : {}),
    }
  }
  const options = {
    agentsDir: join(import.meta.dir, "../tests/fixtures/agents"),
    staticDir: join(root, "no-static"),
    executable: claude.executable,
    relayApiBase: queue.apiBase,
    log: () => undefined,
  }
  try {
    const service = await startService({ ...options, env: await env(true) })
    try {
      await until("the acknowledge of the message", () =>
        queue.messages()[0]?.acked ? true : null,
      )
      const runs = await ownDb.query<{ agent_id: string }>(
        "SELECT agent_id FROM runs WHERE trigger_detail->>'deliveryId' = $1",
        [deliveryId],
      )
      expect(runs.map((run) => run.agent_id)).toEqual(["webhook-agent"])
      // The Relay card reads the state of the puller from the API.
      const { relay } = await machineOf(service.url, await signedIn())
      expect(relay.status === "on" && relay.lastHour.started).toBe(1)
    } finally {
      await service.stop()
    }

    const plain = await startService({ ...options, env: await env(false) })
    try {
      expect((await machineOf(plain.url, await signedIn())).relay).toEqual({
        status: "off",
      })
    } finally {
      await plain.stop()
    }
  } finally {
    await queue.stop()
    await ownDb.close()
  }
}, 30_000)

/** The env of a service of its own, on a database of its own. */
async function freshEnv(name: string) {
  const port = await freePort()
  return {
    DATABASE_URL: await postgres.createDatabase(),
    DATA_DIR: join(root, name, "data"),
    PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
    LISTEN_HOST: "127.0.0.1",
    LISTEN_PORT: String(port),
  }
}

// Bug: tiller does not start on a machine with no agents folder.
// Bug: with the relay keys set, that service takes each message from the
// queue and no part gets it, so the deliveries are lost.
test("a service with no agents starts, and leaves the messages of the relay in the queue", async () => {
  const queue = startFakeQueue({ clock: realClock })
  queue.sendRelay({
    agentId: "webhook-agent",
    receivedAt: new Date().toISOString(),
    headers: { "content-type": "application/json" },
    body: Buffer.from("{}").toString("base64"),
  })
  try {
    const service = await startService({
      env: {
        ...(await freshEnv("no-agents")),
        CLOUDFLARE_ACCOUNT_ID: queue.relay.accountId,
        CLOUDFLARE_RELAY_QUEUE_ID: queue.relay.queueId,
        CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN: queue.relay.queueToken,
      },
      relayApiBase: queue.apiBase,
      log: () => undefined,
    })
    try {
      const response = await fetch(`${service.url}/v1/info`)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ kind: "hub" })
      expect(service.relay()).toEqual({ status: "off" })
    } finally {
      await service.stop()
    }
    // No pull reached the queue: a pull counts an attempt.
    expect(queue.messages()).toMatchObject([{ attempts: 0, acked: false }])
  } finally {
    await queue.stop()
  }
}, 30_000)

// Bug: a stop of a service with no agents hangs, or leaves a connection to
// the database open.
test("a service with no agents stops and closes its connections", async () => {
  const env = await freshEnv("no-agents-stop")
  const service = await startService({ env, log: () => undefined })
  expect(await service.stop()).toEqual([])
  const name = new URL(env.DATABASE_URL).pathname.slice(1)
  // Postgres drops a closed connection from its list a moment later.
  await until("the end of the connections", async () => {
    const open = await db.query(
      "SELECT 1 FROM pg_stat_activity WHERE datname = $1",
      [name],
    )
    return open.length === 0 ? true : null
  })
}, 30_000)

// Bug: a fresh install with an empty agents folder does not start, so the
// host probe on GET /api/agents fails.
test("a service with an empty agents folder starts and lists no agent", async () => {
  const agentsDir = join(root, "fresh", "agents")
  mkdirSync(agentsDir, { recursive: true })
  const port = await freePort()
  const databaseUrl = await postgres.createDatabase()
  const service = await startService({
    env: {
      DATABASE_URL: databaseUrl,
      DATA_DIR: join(root, "fresh", "data"),
      PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
      LISTEN_HOST: "127.0.0.1",
      LISTEN_PORT: String(port),
    },
    agentsDir,
    log: () => undefined,
  })
  const ownDb = createDb(databaseUrl)
  try {
    const api = fetchAs(await signIn(ownDb))
    const response = await api(`${service.url}/api/agents`)
    expect(response.status).toBe(200)
    // The folder is outside the working folder of the test, so the response
    // holds no server path, and Home names the default agents/ folder.
    expect(await response.json()).toEqual({ agents: [], folder: null })
  } finally {
    await service.stop()
    await ownDb.close()
  }
}, 30_000)

// Bug: the owner lowers the limit of the runs a day, and a fire of the
// service still uses the old one.
test("a fire ignores the limit that the owner lowered", async () => {
  const port = await freePort()
  const databaseUrl = await postgres.createDatabase()
  const service = await startService({
    env: {
      DATABASE_URL: databaseUrl,
      DATA_DIR: join(root, "limits", "data"),
      PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
      LISTEN_HOST: "127.0.0.1",
      LISTEN_PORT: String(port),
    },
    log: () => undefined,
  })
  const ownDb = createDb(databaseUrl)
  try {
    const device = await signIn(ownDb)
    const send = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`${service.url}/v1/automations${path}`, {
        method,
        headers: {
          authorization: device.authorization,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      expect(response.ok).toBe(true)
      return response.json()
    }
    // A cap counts the runs of one local day, so it is midday in this zone.
    const ahead = 12 - new Date().getUTCHours()
    const timeZone = `Etc/GMT${ahead < 0 ? "+" : "-"}${Math.abs(ahead)}`
    const { id } = (await send("POST", "", {
      kind: "run",
      name: "Check the deploy",
      prompt: "Check the deploy.",
      trigger: {
        kind: "time",
        // It never comes during the test.
        rule: { type: "once", at: "2036-01-01T09:00", timeZone },
      },
      madeBy: { kind: "page" },
      runner: "mac-a",
      provider: "claude",
      model: "",
    })) as { id: string }
    await ownDb.query(
      `INSERT INTO automation_runs (automation_id, due_at, started_at, outcome, by, command)
       VALUES ($1, now(), now(), 'ran', 'owner', gen_random_uuid())`,
      [id],
    )
    await send("PATCH", "/settings", { limits: { runsPerDay: 1 } })
    await send("POST", `/${id}/run`)
    const history = async () =>
      ((await send("GET", `/${id}/runs`)) as { runs: unknown[] }).runs
    const newest = await until("fire", async () => {
      const runs = await history()
      return runs.length === 2 ? runs[0] : null
    })
    expect(newest).toMatchObject({
      outcome: "skipped",
      reason: "daily_cap",
    })
  } finally {
    await service.stop()
    await ownDb.close()
  }
}, 30_000)

// Bug: a typo in the path of the agents folder starts a service with no
// agents, and nothing says why.
test("a service with no agents folder does not start, and names the folder", async () => {
  const missing = join(root, "missing", "agents")
  await expect(
    startService({
      env: {
        DATABASE_URL: databaseUrl,
        PUBLIC_ORIGIN: "http://127.0.0.1:3000",
      },
      agentsDir: missing,
      log: () => undefined,
    }),
  ).rejects.toThrow(`Agent folder "${missing}" does not exist.`)
})
