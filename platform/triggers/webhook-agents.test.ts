import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test"
import { createHmac } from "node:crypto"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  createRun,
  getRun,
  moveRun,
  setRunSession,
  type RunRecord,
} from "../db/runs"
import { insertTicketList } from "../db/tickets"
import { claimDelivery } from "../db/triggers"
import { insertWorkspace } from "../db/workspaces"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { dryRunPrefix } from "./ci-red"
import { deliver, receiveForAgents } from "./webhook-agents"
import { loadConfig } from "@/platform/config"
import {
  defineAgent,
  definePlaceholder,
  issueLabel,
  manual,
  webhook,
  withGroupKey,
} from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import selectAgent from "@/tests/fixtures/agents/select-agent/agent"
import webhookAgent from "@/tests/fixtures/agents/webhook-agent/agent"
import { hookedDb } from "@/tests/support/faulty-db"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { ApiError, RunResponse } from "../http/api-types"
import type { Registry } from "../registry"
import type { RunHandle, RunOutcome } from "../runtime/runner"
import type { Agent } from "@/platform/define"

const origin = "https://tiller.example.com"
const secret = "test-secret-value"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: origin,
  WEBHOOK_SECRET_WEBHOOK_AGENT: secret,
  // "free-hook" has a webhook trigger and no secret.
})

const freeHook = defineAgent({
  id: "free-hook",
  description: "A webhook agent that has no secret.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [webhook()],
  tools: [],
  limits: { maxTurns: 3 },
  title: () => "Free",
  prompt: () => "Free.",
})
const manualOnly = defineAgent({
  id: "manual-only",
  description: "An agent with a secret and no webhook trigger.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [manual()],
  tools: [],
  limits: { maxTurns: 3 },
  title: () => "Manual",
  prompt: () => "Manual.",
})
const anyBody = defineAgent({
  id: "any-body",
  description: "A webhook agent with no input schema.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [webhook()],
  tools: [],
  limits: { maxTurns: 3 },
  title: () => "Any",
  prompt: () => "Any.",
})
// A filter with no event header, which fails on a body that asks for it. Its
// error quotes the body.
const noEventHeader = defineAgent({
  id: "no-event-header",
  description: "A webhook agent with a filter and no event header.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [
    webhook({
      select: ({ event, body }) => {
        if ((body as { fail?: boolean }).fail) {
          throw new TypeError(`The filter broke on ${JSON.stringify(body)}`)
        }
        return { event }
      },
    }),
  ],
  tools: [],
  limits: { maxTurns: 3 },
  title: () => "Filtered",
  prompt: () => "Filtered.",
})
const grouped = defineAgent({
  id: "grouped",
  description: "A webhook agent that gives each repository a group key.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [
    webhook({
      select: ({ body }) => {
        const { repository } = body as { repository?: string }
        return repository === undefined
          ? {}
          : withGroupKey({ repository }, `${repository}:main`)
      },
    }),
  ],
  tools: [],
  limits: { maxTurns: 3 },
  title: () => "Grouped",
  prompt: () => "Grouped.",
})
// Two agents of one shared webhook, as the CI triage and the Dependabot
// triage read the one webhook of a GitHub App. Each keeps its own kind.
function sharedAgent(id: string, kind: string): Agent {
  return defineAgent({
    id,
    description: "An agent of the shared webhook.",
    model: "claude-haiku-5-5",
    pool: "api",
    budget: { usdPerMonth: 5, atBudget: "queue" },
    triggers: [
      webhook({
        source: "shared",
        select: ({ body }) => {
          const seen = (body as { kind?: string }).kind
          return seen === kind || seen === "both" ? { kind } : null
        },
      }),
    ],
    tools: [],
    limits: { maxTurns: 3 },
    title: () => "Shared",
    prompt: () => "Shared.",
  })
}
// An agent with an issue label trigger, on the shared webhook of the App.
const labelAgent = defineAgent({
  id: "label-agent",
  description: "An agent that a label on an issue starts.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [
    issueLabel({ label: "ready-for-builder", repository: "acme/shop" }),
  ],
  workspace: { repository: "acme/shop" },
  tools: [],
  limits: { maxTurns: 3 },
  title: () => "Label",
  prompt: () => "Label.",
})
const sharedA = sharedAgent("shared-a", "a")
const sharedB = sharedAgent("shared-b", "b")
const placeholder = definePlaceholder({
  id: "later",
  description: "A placeholder.",
  order: 1,
})

const agents: Agent[] = [
  webhookAgent,
  selectAgent,
  freeHook,
  manualOnly,
  anyBody,
  noEventHeader,
  grouped,
  sharedA,
  sharedB,
  labelAgent,
]
const registry: Registry = {
  list: () => [...agents, placeholder],
  agents: () => agents,
  get: (id) => [...agents, placeholder].find((entry) => entry.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}
const secrets = {
  ...config.webhookSecrets,
  "manual-only": "other-secret",
  "any-body": "any-secret",
  "select-agent": "select-secret",
  "no-event-header": "filter-secret",
  grouped: "grouped-secret",
  shared: "shared-secret",
  github: "github-secret",
}

let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>
let executor: Executor
let server: HttpServer
let base: string
let counter = 0

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
  })
  const withSecrets = { ...config, webhookSecrets: secrets }
  server = startServer({
    config: withSecrets,
    deps: {
      db,
      engine: engineRoutes({
        config: withSecrets,
        registry,
        db,
        executor,
        log: () => undefined,
      }),
    },
    staticDir: "/nonexistent",
    port: 0,
  })
  base = `http://127.0.0.1:${server.port}`
  api = fetchAs(await signIn(db))
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

function sign(body: string, key = secret): string {
  return `sha256=${createHmac("sha256", key).update(body).digest("hex")}`
}

type Options = {
  agent?: string
  key?: string
  signature?: string | null
  delivery?: string | null
  headers?: Record<string, string>
}

// A webhook comes from another origin: it carries no Origin header and a
// Host of the public origin.
function hook(body: string, options: Options = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    host: new URL(origin).host,
    ...options.headers,
  }
  if (options.signature !== null) {
    headers["x-signature-256"] = options.signature ?? sign(body, options.key)
  }
  if (options.delivery !== null) {
    headers["x-delivery-id"] = options.delivery ?? `delivery-${++counter}`
  }
  return api(`${base}/hooks/${options.agent ?? "webhook-agent"}`, {
    method: "POST",
    headers,
    body,
  })
}

async function errorOf(response: Response): Promise<ApiError["error"]> {
  return ((await response.json()) as ApiError).error
}

async function runCount(agentId: string): Promise<number> {
  const rows = await db.query<{ n: string }>(
    "SELECT count(*) AS n FROM runs WHERE agent_id = $1",
    [agentId],
  )
  return Number(rows[0]?.n)
}

async function deliveryRows(agentId: string): Promise<number> {
  const rows = await db.query<{ n: string }>(
    "SELECT count(*) AS n FROM webhook_deliveries WHERE agent_id = $1",
    [agentId],
  )
  return Number(rows[0]?.n)
}

// A signed delivery as the puller gives it to the receive steps: no request.
function receive(
  agentId: string,
  body: string,
  headers: Record<string, string>,
  over: {
    db?: Db
    executor?: Executor
    receivedAt?: Date
    log?: (message: string) => void
    ownerLogin?: string
  } = {},
) {
  const raw = new TextEncoder().encode(body)
  return receiveForAgents(
    {
      registry,
      db: over.db ?? db,
      executor: over.executor ?? executor,
      webhookSecrets: secrets,
      ownerLogin: over.ownerLogin,
      log: over.log ?? (() => undefined),
    },
    {
      agentId,
      headers: new Headers({
        "x-signature-256": sign(
          body,
          (secrets as Record<string, string>)[agentId],
        ),
        "x-hub-signature-256": sign(
          body,
          (secrets as Record<string, string>)[agentId],
        ),
        ...headers,
      }),
      body: raw,
      receivedAt: over.receivedAt ?? new Date(),
    },
  )
}

const good = JSON.stringify({ event: "pushed", count: 2 })

const failedCheck = JSON.stringify({
  action: "completed",
  repository: "example/widgets",
  conclusion: "failure",
  sender: "a field that the filter drops",
})

describe("deliver", () => {
  const input = { event: "pushed", count: 2 }

  test("a failed write of the run id keeps the claim, and a repeat finds the run", async () => {
    const before = await runCount("any-body")
    const failing = hookedDb(db, (text) => {
      if (/^update "webhook_deliveries"/i.test(text)) {
        throw new Error("The database dropped the write.")
      }
    })
    const logged: string[] = []
    const first = await deliver({
      db: failing,
      executor,
      agentId: "any-body",
      deliveryId: "id-write-fails",
      input,
      log: (message) => logged.push(message),
    })
    expect(first.kind).toBe("started")
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain("delivery id was not stored")
    expect(await runCount("any-body")).toBe(1 + before)

    // The claim is old and has no run id, so the stale rule would take it.
    await db.query(
      "UPDATE webhook_deliveries SET claimed_at = now() - interval '1 hour' WHERE delivery_id = 'id-write-fails'",
    )
    const second = await deliver({
      db,
      executor,
      agentId: "any-body",
      deliveryId: "id-write-fails",
      input,
    })
    expect(second.kind).toBe("repeat")
    if (first.kind === "started" && second.kind === "repeat") {
      expect(second.run.id).toBe(first.run.id)
    }
    expect(await runCount("any-body")).toBe(1 + before)
  })
})

describe("receiveForAgents", () => {
  // Bug: the run gets the whole body of the sender as its input, cannot tell
  // which event started it, or gets the time of the pull as the receive time.
  test("the run takes what select returned, and keeps the delivery id and event name", async () => {
    const outcome = await receive(
      "select-agent",
      failedCheck,
      { "x-delivery-id": "d-selected", "x-github-event": "check_suite" },
      { receivedAt: new Date("2026-01-02T03:04:05Z") },
    )
    if (outcome.kind !== "started") throw new Error(outcome.kind)
    expect(outcome.run.input).toEqual({
      repository: "example/widgets",
      receivedAt: "2026-01-02T03:04:05.000Z",
    })
    expect(outcome.run.trigger).toEqual({
      kind: "webhook",
      detail: { deliveryId: "d-selected", event: "check_suite" },
    })
  })

  // Bug: an agent that names no event header gets a name from a header that it
  // never asked for.
  test("without eventHeader, the event is null", async () => {
    const outcome = await receive("no-event-header", "{}", {
      "x-delivery-id": "d-no-header",
      "x-github-event": "check_suite",
    })
    if (outcome.kind !== "started") throw new Error(outcome.kind)
    expect(outcome.run.input).toEqual({ event: null })
    expect(outcome.run.trigger.detail).toEqual({
      deliveryId: "d-no-header",
      event: null,
    })
  })

  // Bug: a fault in the filter of an agent starts a run, claims the delivery
  // id so a redelivery starts nothing, or fails as an error that the puller
  // takes again for ever.
  // Bug: the error of a filter quotes the body, and the body goes into the
  // service log.
  test("a select that throws rejects the delivery, logs the error name with no body content and writes no row", async () => {
    const runs = await runCount("no-event-header")
    const rows = await deliveryRows("no-event-header")
    const logged: string[] = []
    const outcome = await receive(
      "no-event-header",
      JSON.stringify({ fail: true, note: "private-note-value" }),
      { "x-delivery-id": "d-throws" },
      { log: (message) => logged.push(message) },
    )
    expect(outcome.kind).toBe("rejected")
    // The line of the failed filter, then the line of the outcome.
    expect(logged).toHaveLength(2)
    expect(logged[0]).toContain("TypeError")
    expect(logged[1]).toContain("rejected")
    for (const line of logged) {
      expect(line).toContain("no-event-header")
      expect(line).toContain("d-throws")
      expect(line).not.toContain("private-note-value")
    }
    expect(await runCount("no-event-header")).toBe(runs)
    expect(await deliveryRows("no-event-header")).toBe(rows)
  })

  // Bug: a database outage looks like a bad delivery, so the puller
  // acknowledges the message and the event is lost.
  test("a database that is down is an error, not an outcome", async () => {
    const down = hookedDb(db, () => {
      throw new Error("The database is down.")
    })
    const logged: string[] = []
    await expect(
      receive(
        "select-agent",
        failedCheck,
        { "x-delivery-id": "d-down", "x-github-event": "check_suite" },
        { db: down, log: (message) => logged.push(message) },
      ),
    ).rejects.toThrow("The database is down.")
    // The line says that it failed. It leaves out the text of the error.
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain("select-agent")
    expect(logged[0]).toContain("d-down")
    expect(logged[0]).toContain("error")
    expect(logged[0]).not.toContain("The database is down.")
  })

  // Bug: a sender with no secret writes a delivery id that reads in the
  // journal as the line of a run that started.
  test("the log leaves out a delivery id that could pass as more of the line", async () => {
    const logged: string[] = []
    const forged = "d-1, outcome started"
    await receive(
      "webhook-agent",
      "{}",
      { "x-delivery-id": forged, "x-signature-256": "sha256=00" },
      { log: (message) => logged.push(message) },
    )
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain("rejected")
    expect(logged[0]).not.toContain(forged)
    expect(logged[0]).not.toContain("started")
  })
})

// The bug: two runs about the same failure run at one time, both read an empty
// store key, and both send a push.
describe("a group key from select", () => {
  // The streams that are open, by run id. Each ends when the test calls it.
  const open = new Map<string, () => void>()
  let gated: Executor

  function heldStream(runId: string): RunHandle {
    const { promise, resolve } = Promise.withResolvers<RunOutcome>()
    open.set(runId, () => {
      open.delete(runId)
      resolve({
        status: "interrupted",
        result: null,
        sessionId: null,
        mapperState: {
          nextSeq: 1,
          nextStep: 1,
          costBaselineUsd: 0,
          waitingTools: [],
        },
        undeliveredSteers: [],
      })
    })
    return {
      events: (async function* () {})(),
      outcome: promise,
      steer: () => ({ id: "s" }),
      removeSteer: async () => "not_found",
      interrupt: async () => undefined,
    }
  }

  beforeAll(() => {
    gated = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      runner: {
        start: ({ run }) => heldStream(run.id),
        resume: ({ run }) => heldStream(run.id),
      },
    })
  })

  afterAll(async () => {
    await gated?.close()
  })

  async function send(repository?: string): Promise<string> {
    const outcome = await receive(
      "grouped",
      JSON.stringify({ repository }),
      { "x-delivery-id": `grouped-${++counter}` },
      { executor: gated },
    )
    if (outcome.kind !== "started") throw new Error(outcome.kind)
    return outcome.run.id
  }

  async function opened(runId: string): Promise<void> {
    while (!open.has(runId)) await Bun.sleep(5)
  }

  async function stateOf(runId: string) {
    return (await getRun(db, runId))?.state
  }

  // Ends each stream, also the one of a run that starts when another ends, so a
  // failed test leaves no live run for the next one.
  afterEach(async () => {
    let idle = false
    void gated.idle().then(() => (idle = true))
    while (!idle) {
      // oxlint-disable-next-line unicorn/no-useless-spread -- a snapshot, as the loop changes the map
      for (const end of [...open.values()]) end()
      await Bun.sleep(5)
    }
  })

  test("a run waits while a run with its key is live, and starts when that one ends", async () => {
    const first = await send("example/widgets")
    const second = await send("example/widgets")
    // The runs are claimed in order, so the start of a run behind the second
    // one shows that the second one was checked and held. It has no key.
    const behind = await send()
    await opened(first)
    await opened(behind)
    expect(await stateOf(second)).toBe("queued")
    // Two workers can both pass the check. The database refuses the second.
    await expect(moveRun(db, second, "running")).rejects.toThrow(
      "runs_group_key_idx",
    )

    open.get(first)?.()
    await opened(second)
    expect(await stateOf(second)).toBe("running")
  })

  test("runs with different keys run at one time", async () => {
    const widgets = await send("example/widgets")
    const gears = await send("example/gears")
    await opened(widgets)
    await opened(gears)
    expect(await stateOf(widgets)).toBe("running")
    expect(await stateOf(gears)).toBe("running")
  })
})

describe("a shared webhook source", () => {
  const send = (
    body: object,
    delivery: string,
    over?: { executor?: Executor },
  ) =>
    receive("shared", JSON.stringify(body), { "x-delivery-id": delivery }, over)

  // Bug: a check suite on the one App webhook starts the CI triage but
  // never the Dependabot triage, or starts an agent whose select dropped it.
  test("one delivery starts a run for each agent whose select keeps it, and none for the others", async () => {
    const [a, b] = [await runCount("shared-a"), await runCount("shared-b")]
    expect((await send({ kind: "both" }, "s-both")).kind).toBe("started")
    expect(await runCount("shared-a")).toBe(a + 1)
    expect(await runCount("shared-b")).toBe(b + 1)

    const rows = await deliveryRows("shared-b")
    expect((await send({ kind: "a" }, "s-a")).kind).toBe("started")
    expect(await runCount("shared-a")).toBe(a + 2)
    expect(await runCount("shared-b")).toBe(b + 1)
    expect(await deliveryRows("shared-b")).toBe(rows)
  })

  // Bug: one agent of the source that cannot start (a missing env key, say)
  // drops the delivery for the other agent, or its retry runs the other twice.
  test("an agent that cannot start does not keep the delivery from the other, and the retry starts only the one that failed", async () => {
    const [a, b] = [await runCount("shared-a"), await runCount("shared-b")]
    let refuse = true
    const flaky: Executor = {
      ...executor,
      submit: async (request) => {
        if (refuse && request.agentId === "shared-a") {
          refuse = false
          throw new Error("shared-a cannot start")
        }
        return executor.submit(request)
      },
    }
    await expect(
      send({ kind: "both" }, "s-retry", { executor: flaky }),
    ).rejects.toThrow("shared-a cannot start")
    expect(await runCount("shared-a")).toBe(a)
    expect(await runCount("shared-b")).toBe(b + 1)

    // The sender tries again with the same delivery id.
    expect(
      (await send({ kind: "both" }, "s-retry", { executor: flaky })).kind,
    ).toBe("started")
    expect(await runCount("shared-a")).toBe(a + 1)
    expect(await runCount("shared-b")).toBe(b + 1)
  })
})

describe("an issue label", () => {
  // Bug: the owner's label starts a run, but the issue number is lost on the
  // way to the run, so its pull request does not close the issue. Or two
  // labels of one issue run at one time.
  test("the owner's label starts a run with the issue text, the issue number and the group key of the issue", async () => {
    const body = JSON.stringify({
      action: "labeled",
      label: { name: "ready-for-builder" },
      issue: { number: 7, title: "Fix the total", body: "Tax.", state: "open" },
      repository: { full_name: "acme/shop" },
      sender: { login: "owner" },
    })
    const headers = {
      "x-github-delivery": "label-1",
      "x-github-event": "issues",
    }
    const outcome = await receive("github", body, headers, {
      ownerLogin: "owner",
    })
    if (outcome.kind !== "started") throw new Error(outcome.kind)
    const run = await getRun(db, outcome.run.id)
    expect(run).toMatchObject({
      agentId: "label-agent",
      input: "Fix the total\n\nTax.",
      issue: 7,
      groupKey: "issue:acme/shop#7",
    })
  })

  // Bug: a ticket of an approved list has no parent issue, so its shape says
  // "lone issue". The owner's label starts a run here, and the dispatcher
  // claims the ticket too: two runs and two pull requests (spec 5.2.1).
  test("the label on a ticket of an open list starts no run and says why", async () => {
    const list = await insertTicketList(db, {
      repository: "acme/shop",
      specIssue: 1,
      items: [
        {
          issueNumber: 8,
          nodeId: "I_8",
          title: "Ticket 8",
          body: "Do it.",
          blockedBy: [],
        },
      ],
    })
    const body = JSON.stringify({
      action: "labeled",
      label: { name: "ready-for-builder" },
      issue: { number: 8, title: "Ticket 8", body: "Do it.", state: "open" },
      repository: { full_name: "Acme/Shop" },
      sender: { login: "owner" },
    })
    const lines: string[] = []
    const send = (delivery: string) =>
      receive(
        "github",
        body,
        { "x-github-delivery": delivery, "x-github-event": "issues" },
        { ownerLogin: "owner", log: (line) => lines.push(line) },
      )
    const before = await runCount("label-agent")
    expect((await send("label-ticket-1")).kind).toBe("ignored")
    expect(await runCount("label-agent")).toBe(before)
    expect(lines.join("\n")).toContain("ticket of an open ticket list")

    // Left out of the list, the issue is the owner's to run by label again.
    await db.query(
      "UPDATE ticket_list_items SET cancelled_at = now() WHERE list_id = $1",
      [list.id],
    )
    expect((await send("label-ticket-2")).kind).toBe("started")
  })
})

describe("POST /hooks/:agent with select", () => {
  const send = (body: string, event: string, delivery: string) =>
    hook(body, {
      agent: "select-agent",
      key: "select-secret",
      delivery,
      headers: { "x-github-event": event },
    })

  // Bug: a passed check, or a ping, costs a model call.
  test("an event that select drops starts no run, writes no row and answers 200", async () => {
    const runs = await runCount("select-agent")
    const rows = await deliveryRows("select-agent")
    const passed = JSON.stringify({
      action: "completed",
      conclusion: "success",
    })
    const answers = [
      await send(passed, "check_suite", "d-passed"),
      // A repeat of an ignored event is ignored again.
      await send(passed, "check_suite", "d-passed"),
      await send("{}", "ping", "d-ping"),
    ]
    for (const response of answers) {
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ ignored: true })
    }
    expect(await runCount("select-agent")).toBe(runs)
    expect(await deliveryRows("select-agent")).toBe(rows)
  })

  // Bug: a body that does not fit the schema reaches select and is answered as
  // ignored, so the sender never learns that it is wrong.
  test("a body that fails the schema gets 400 before select sees it", async () => {
    const response = await send(
      JSON.stringify({ action: 5 }),
      "check_suite",
      "d-shape",
    )
    expect(response.status).toBe(400)
    expect((await errorOf(response)).message).toContain("action")
  })
})

describe("POST /hooks/:agent", () => {
  test("a signed request starts one run with the body as input", async () => {
    const response = await hook(good, { delivery: "d-first" })
    expect(response.status).toBe(202)
    const { run } = (await response.json()) as RunResponse
    expect(run).toMatchObject({
      agentId: "webhook-agent",
      trigger: { kind: "webhook", detail: { deliveryId: "d-first" } },
      input: { event: "pushed", count: 2 },
      title: "Hook pushed",
    })
    await executor.idle()
    expect(await runCount("webhook-agent")).toBe(1)
  })

  test("a repeat of the delivery id starts none and answers 200 with the run", async () => {
    const first = (await (
      await hook(good, { delivery: "d-repeat" })
    ).json()) as RunResponse
    const before = await runCount("webhook-agent")
    const again = await hook(good, { delivery: "d-repeat" })
    expect(again.status).toBe(200)
    const body = (await again.json()) as RunResponse
    expect(body.run.id).toBe(first.run.id)
    expect(await runCount("webhook-agent")).toBe(before)
  })

  test("two requests at once with one id start one run", async () => {
    const before = await runCount("webhook-agent")
    const responses = await Promise.all([
      hook(good, { delivery: "d-race" }),
      hook(good, { delivery: "d-race" }),
      hook(good, { delivery: "d-race" }),
    ])
    const statuses = responses.map((r) => r.status).toSorted()
    // The loser sees the winner's run (200), or its claim before the run is
    // set (409, retry later). Never a second run.
    expect(statuses.filter((s) => s === 202)).toHaveLength(1)
    expect(statuses.every((s) => [200, 202, 409].includes(s))).toBe(true)
    expect(await runCount("webhook-agent")).toBe(before + 1)
  })

  test("the same delivery id on another agent is a new delivery", async () => {
    const a = await hook("{}", {
      agent: "any-body",
      key: "any-secret",
      delivery: "shared",
    })
    const b = await hook(good, { delivery: "shared" })
    expect(a.status).toBe(202)
    expect(b.status).toBe(202)
  })

  test("a bad or missing signature gets 401 and starts nothing", async () => {
    const before = await runCount("webhook-agent")
    const wrongKey = await hook(good, { key: "wrong" })
    const missing = await hook(good, { signature: null })
    const noPrefix = await hook(good, {
      signature: sign(good).replace("sha256=", ""),
    })
    const garbage = await hook(good, { signature: "sha256=zz" })
    const shortHex = await hook(good, { signature: "sha256=abcd" })
    const other = await hook(good + " ", { signature: sign(good) })
    // The signature is checked before the body is parsed, so a stranger
    // learns nothing about the parser or the schema.
    const notJson = await hook("{not json", { key: "wrong" })
    for (const response of [
      wrongKey,
      missing,
      noPrefix,
      garbage,
      shortHex,
      other,
      notJson,
    ]) {
      expect(response.status).toBe(401)
      expect((await errorOf(response)).code).toBe("unauthorized")
    }
    expect(await runCount("webhook-agent")).toBe(before)
  })

  test("a signed body that fails the schema or is not JSON gets 400 and starts nothing", async () => {
    const before = await runCount("webhook-agent")
    const bad = JSON.stringify({ count: 3 })
    const response = await hook(bad, { delivery: "d-bad" })
    expect(response.status).toBe(400)
    const error = await errorOf(response)
    expect(error.code).toBe("bad_request")
    expect(error.message).toContain("event")
    expect(await runCount("webhook-agent")).toBe(before)
    // A signed body that is not JSON gets the same 400.
    const notJson = await hook("{not json", { delivery: "d-json" })
    expect(notJson.status).toBe(400)
    expect(await runCount("webhook-agent")).toBe(before)
    // The failed delivery id is free: a fixed body with it starts a run.
    const fixed = await hook(good, { delivery: "d-bad" })
    expect(fixed.status).toBe(202)
  })

  test("an agent without an input schema takes any JSON body", async () => {
    const body = JSON.stringify([1, "two", { three: 3 }])
    const response = await hook(body, { agent: "any-body", key: "any-secret" })
    expect(response.status).toBe(202)
    const { run } = (await response.json()) as RunResponse
    expect(run.input).toEqual([1, "two", { three: 3 }])
  })

  // Bug: a sender whose first request still starts its run gets an answer
  // that tells it not to send again, and a start that fails loses the event.
  test("a delivery that another request still handles gets 409 and a retry time", async () => {
    await claimDelivery(db, "webhook-agent", "d-busy")
    const before = await runCount("webhook-agent")
    const response = await hook(good, { delivery: "d-busy" })
    expect(response.status).toBe(409)
    expect(response.headers.get("retry-after")).toBe("1")
    expect((await errorOf(response)).code).toBe("conflict")
    expect(await runCount("webhook-agent")).toBe(before)
  })

  // Bug: a delivery that arrives during a deploy gets a 500, or leaves a claim
  // that makes its redelivery wait or start nothing.
  test("a service that is stopping answers 503, and the same delivery starts a run later", async () => {
    const closed = createExecutor({
      db,
      registry,
      liveRunLimit: 1,
      log: () => undefined,
      runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
    })
    await closed.close()
    const withSecrets = { ...config, webhookSecrets: secrets }
    const stopping = startServer({
      config: withSecrets,
      deps: {
        db,
        engine: engineRoutes({
          config: withSecrets,
          registry,
          db,
          executor: closed,
          log: () => undefined,
        }),
      },
      staticDir: "/nonexistent",
      port: 0,
    })
    try {
      const response = await api(
        `http://127.0.0.1:${stopping.port}/hooks/webhook-agent`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            host: new URL(origin).host,
            "x-signature-256": sign(good),
            "x-delivery-id": "d-stopping",
          },
          body: good,
        },
      )
      expect(response.status).toBe(503)
      expect((await errorOf(response)).code).toBe("unavailable")
    } finally {
      await stopping.stop()
    }
    expect((await hook(good, { delivery: "d-stopping" })).status).toBe(202)
  })

  test("a missing delivery id gets 400", async () => {
    const response = await hook(good, { delivery: null })
    expect(response.status).toBe(400)
    expect((await errorOf(response)).message).toContain("x-delivery-id")
  })

  test("an unknown agent, a placeholder, a missing secret and a missing trigger all answer the same 401 without a valid signature", async () => {
    const answers = []
    for (const agent of [
      "webhook-agent",
      "nope",
      "later",
      "free-hook",
      "manual-only",
    ]) {
      // No signature, a wrong one and one made with a guessed secret.
      const tries: Options[] = [
        { agent, signature: null },
        { agent, key: "wrong" },
        { agent, key: secret },
        // The secret of manual-only is its own, and it has no webhook trigger.
        { agent, key: "other-secret" },
      ]
      for (const options of tries) {
        const response = await hook(good, options)
        // The real agent takes its own secret, so this one is the exception.
        if (agent === "webhook-agent" && options.key === secret) continue
        expect(response.status).toBe(401)
        answers.push(await response.text())
      }
    }
    // The text names no agent, so it does not tell which ids exist.
    expect(new Set(answers).size).toBe(1)
    expect(answers[0]).not.toContain("free-hook")
  })

  test("a body over the limit gets 413", async () => {
    const big = JSON.stringify({ event: "x".repeat(70 * 1024) })
    const response = await hook(big)
    expect(response.status).toBe(413)
  })

  test("the Host header is still checked", async () => {
    const response = await hook(good, { headers: { host: "evil.example.net" } })
    expect(response.status).toBe(403)
  })

  test("an Origin header is not needed, and a foreign one does no harm", async () => {
    const response = await hook(good, {
      delivery: "d-origin",
      headers: { origin: "https://sender.example.org" },
    })
    expect(response.status).toBe(202)
  })
})

describe("the CI fix dry run", () => {
  /** An ended run of a chat whose pull request has `head` as its head. */
  async function endedChatRun(
    head: string,
    pullRequest: number,
    continues?: RunRecord,
  ): Promise<RunRecord> {
    const created = await createRun(db, {
      agentId: "label-agent",
      trigger: { kind: continues === undefined ? "manual" : "followup" },
      title: "Coder",
      pool: "api",
      repository: "acme/shop",
      ...(continues === undefined
        ? {}
        : { continues: continues.id, chain: continues.chain }),
    })
    await moveRun(db, created.id, "running")
    await setRunSession(db, created.id, {
      sessionId: `session-${created.id}`,
      mapperState: {},
    })
    await insertWorkspace(db, {
      runId: created.id,
      volume: `volume-${created.id}`,
      branch: `agent/run-${created.number}`,
      repository: "acme/shop",
      github: { pullRequest, branchHead: head, pushedCommit: head },
    })
    return moveRun(db, created.id, "succeeded")
  }

  let deliveries = 0
  async function dryRunLines(
    head: string,
    conclusion: string,
    action = "completed",
  ): Promise<string[]> {
    const lines: string[] = []
    const body = JSON.stringify({
      action,
      check_suite: { conclusion, head_sha: head },
      repository: { full_name: "Acme/Shop" },
    })
    await receive(
      "github",
      body,
      {
        "x-github-delivery": `suite-${++deliveries}`,
        "x-github-event": "check_suite",
      },
      { log: (line) => lines.push(line) },
    )
    return lines.filter((line) => line.startsWith(dryRunPrefix))
  }

  // Bug: the dry run counts no red pull request of a chat, so the owner sizes
  // the CI fix run on no data, or counts a green suite or a stranger's commit.
  test("a red suite on the head of a chat pull request writes one line, and a green suite or an unknown head writes none", async () => {
    const head = "a".repeat(40)
    const source = await endedChatRun(head, 74)

    const red = await dryRunLines(head, "failure")
    expect(red).toHaveLength(1)
    for (const part of [
      `run ${source.id}`,
      `chat ${source.chain}`,
      "Acme/Shop#74",
      `head ${head}`,
      "conclusion failure",
      "follow-up allowed yes",
    ]) {
      expect(red[0]).toContain(part)
    }

    expect(await dryRunLines(head, "success")).toEqual([])
    expect(await dryRunLines(head, "cancelled")).toEqual([])
    expect(await dryRunLines(head, "failure", "requested")).toEqual([])
    expect(await dryRunLines("b".repeat(40), "timed_out")).toEqual([])
  })

  // Bug: a follow-up copies the GitHub record of its source, so one red suite
  // counts as two, or names a run that the follow-up route refuses.
  test("a chat whose runs share the head writes one line, for the tip of the chat", async () => {
    const head = "c".repeat(40)
    const first = await endedChatRun(head, 75)
    // A follow-up that ended with no step of its own is not the tip.
    await endedChatRun(head, 75, first)

    const lines = await dryRunLines(head, "timed_out")
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(`run ${first.id}`)
    expect(lines[0]).toContain("follow-up allowed yes")
  })
})
