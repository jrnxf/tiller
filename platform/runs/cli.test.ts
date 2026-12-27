import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import { createFakeRunner } from "../runtime/fake-runner"
import { runRunsCommand } from "./cli"
import { createExecutor, type Executor } from "./executor"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import askAgent from "@/tests/fixtures/agents/ask-agent/agent"
import echo from "@/tests/fixtures/agents/echo/agent"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { RunResponse } from "../http/api-types"
import type { Registry } from "../registry"

const agents = [echo, askAgent]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

// A made-up token, in the shape that the config takes.
const runsToken = "0123456789abcdef".repeat(4)
let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>
let executor: Executor
let server: HttpServer

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  api = fetchAs(await signIn(db))
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    // The recording of ask-agent ends at a call that waits for an approval.
    runner: createFakeRunner({
      recordings: (agent) => ({
        start: agent.id === "ask-agent" ? "defer-allow.start" : "echo-read",
      }),
    }),
  })
  const config = loadConfig({
    DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
    PUBLIC_ORIGIN: "https://tiller.example.com",
    RUNS_API_TOKEN: runsToken,
  })
  server = startServer({
    config,
    deps: { db },
    routes: engineRoutes({ config, registry, db, executor }),
    staticDir: "/nonexistent",
    port: 0,
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

async function run(...args: string[]) {
  const out: string[] = []
  const err: string[] = []
  const code = await runRunsCommand(args, {
    url: `http://127.0.0.1:${server.port}`,
    // Each call carries the token, so a call to a route that does not take
    // it fails here (sign-in spec 5.13).
    token: runsToken,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    retryMs: 10,
  })
  return { code, out: out.join("\n"), err: err.join("\n") }
}

describe("the runs command", () => {
  // The bug: a session hands work to an agent, and the command is refused by
  // the Origin check of the service, or never returns, or returns before the
  // answer of the agent.
  test("start --wait passes the guards, follows the run to its end and prints its transcript", async () => {
    const started = await run("start", "echo", "groceries", "--wait")

    expect(started.err).toBe("")
    expect(started.code).toBe(0)
    expect(started.out).toContain('> demo.read_note {"name":"groceries"}')
    expect(started.out).toContain("Run succeeded.")

    // A later session reads the same run: show ends by itself, with the
    // answer of the agent.
    const listed = await run("list", "--agent", "echo", "--json")
    const [first] = (JSON.parse(listed.out) as { runs: RunResponse["run"][] })
      .runs
    expect(first?.state).toBe("succeeded")
    const shown = await run("show", first?.id ?? "")
    expect(shown.code).toBe(0)
    expect(shown.out).toContain("echo #1  succeeded")
    expect(shown.out).toContain(first?.resultSentence ?? "no result")
  })

  // The bug: a control that the service refuses looks like it worked.
  test("a refused control exits with 1 and gives the reason of the service", async () => {
    const started = await run("start", "echo", "milk", "--wait", "--json")
    const { run: created } = JSON.parse(
      started.out.split("\n")[0] ?? "",
    ) as RunResponse

    const cancelled = await run("cancel", created.id)
    expect(cancelled).toEqual({
      code: 1,
      out: "",
      err: "The run already ended as succeeded.",
    })
    expect((await run("watch", "no-such-run")).code).toBe(1)
  })

  // The bug: a session starts a run with --wait, the run asks the owner for
  // an approval, and the command never returns.
  test("--wait returns with 2 when the run waits for an approval", async () => {
    const started = await run("start", "ask-agent", "--wait", "--json")

    expect(started.code).toBe(2)
    const lines = started.out.split("\n")
    expect(JSON.parse(lines.at(-1) ?? "")).toEqual({ type: "waiting" })
    const { run: created } = JSON.parse(lines[0] ?? "") as RunResponse
    // The run is not ended: the owner can still answer it.
    expect((await run("cancel", created.id)).code).toBe(0)
  })

  // The bug: the owner approves, a session follows the run again at once,
  // and watch says that the run still waits, as the run resumes a moment
  // after the answer.
  test("watch right after an approval follows the run on", async () => {
    const started = await run("start", "ask-agent", "--wait", "--json")
    const lines = started.out.split("\n").map((line) => JSON.parse(line))
    const { run: created } = lines[0] as RunResponse
    const approval = lines.find(
      (line: { type?: string }) => line.type === "approval",
    ) as { id: string }
    const origin = `http://127.0.0.1:${server.port}`
    const answered = await api(`${origin}/api/approvals/${approval.id}`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve" }),
    })
    expect(answered.status).toBe(200)

    const watched = await run("watch", created.id, "--json")

    expect(JSON.parse(watched.out.split("\n").at(-1) ?? "")).toMatchObject({
      type: "end",
    })
  })

  // The bug: a command with a bad flag fails, but its run started.
  test("a bad --timeout starts no run", async () => {
    const count = async () =>
      (JSON.parse((await run("list", "--json")).out) as { runs: unknown[] })
        .runs.length
    const before = await count()

    expect((await run("start", "echo", "x", "--timeout", "5")).code).toBe(1)
    expect(
      (await run("start", "echo", "x", "--wait", "--timeout", "soon")).code,
    ).toBe(1)
    expect(await count()).toBe(before)
  })
})
