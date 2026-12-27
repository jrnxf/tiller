// The bug: "a ticket runs on a model the owner did not approve" (model pick
// spec 6, 13). A list proposes with the router's picks, the owner changes
// one, and the dispatcher starts each ticket on its pinned pick. A pick that
// the agent does not allow refuses the answer. Postgres, the routes, the real
// router with a fake model call, and GitHub as GraphQL fixtures.

import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { tickets } from "../define/triggers"
import { createModelPicker } from "../model-pick/router"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { dispatchTickets, type DispatchDeps } from "../tickets/dispatch"
import { fakeGraphQL } from "../tickets/fake-github"
import { createGitHubTicketReader } from "../tickets/github"
import { engineRoutes } from "./engine-routes"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type {
  AnswerTicketListResponse,
  ApiTicketList,
  ProposeTicketListResponse,
} from "./api-types"
import type { Agent } from "@/platform/define"
import type { Registry } from "@/platform/registry"

const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: "https://tiller.example.com",
})

const agent = {
  id: "builder",
  description: "Builds a ticket.",
  model: "claude-haiku-5-5",
  pool: "plan",
  workspace: { models: ["claude-sonnet-5-5"] },
  modelPick: { router: "haiku" },
  triggers: [
    tickets({ label: "ready-for-builder", repositories: ["acme/shop"] }),
  ],
} as unknown as Agent

const registry: Registry = {
  list: () => [],
  agents: () => [agent],
  get: () => undefined,
  getAgent: () => undefined,
  source: () => undefined,
}

// Every issue is open, free and ready. The spec issue is #1.
const reader = createGitHubTicketReader(fakeGraphQL({ 1: {}, 2: {}, 3: {} }))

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
    liveRunLimit: 1,
    log: () => undefined,
    runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
  })
  server = startServer({
    config,
    deps: {
      db,
      engine: engineRoutes({
        config,
        registry,
        db,
        executor,
        ticketReader: reader,
        // The router picks Sonnet for ticket 3 and Haiku for the others.
        pickModel: createModelPicker({
          db,
          call: async ({ prompt }) => ({
            output: prompt.includes("Ticket 3")
              ? {
                  model: "claude-sonnet-5-5",
                  effort: "medium",
                  reason: "Hard.",
                }
              : { model: "claude-haiku-5-5", effort: "low", reason: "Small." },
            usd: 0.001,
            inputTokens: 900,
            outputTokens: 40,
          }),
        }),
      }),
    },
    staticDir: "/nonexistent",
    port: 0,
    hostname: "127.0.0.1",
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

function call(path: string, body: unknown) {
  return api(`http://127.0.0.1:${server.port}${path}`, {
    method: "POST",
    headers: {
      origin: `http://127.0.0.1:${server.port}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  })
}

// Each submit of the dispatcher, with the model and the effort it passed.
const started: { issue: number; model?: string; effort?: string }[] = []
const dispatchExecutor: DispatchDeps["executor"] = {
  submitWith: (input, create) => {
    const { issue } = input.input as { issue: { number: number } }
    started.push({
      issue: issue.number,
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
    })
    return create({
      agentId: input.agentId,
      input: input.input,
      title: "Ticket run",
      pool: "plan",
    })
  },
}

function tick() {
  return dispatchTickets({
    db,
    registry,
    reader,
    executor: dispatchExecutor,
    ownerLogin: "owner",
    log: () => {},
  })
}

const pickOf = (list: ApiTicketList, issue: number) =>
  list.tickets.find((ticket) => ticket.number === issue)?.pick

test("each ticket starts on its pinned pick, with the owner's change, and a pick the agent does not allow gets 400", async () => {
  const proposed = await call("/api/ticket-lists", {
    repository: "acme/shop",
    specIssue: 1,
    issues: [2, 3],
  })
  expect(proposed.status).toBe(201)
  const { list } = (await proposed.json()) as ProposeTicketListResponse
  expect(pickOf(list, 2)).toEqual({
    model: "claude-haiku-5-5",
    effort: "low",
    reason: "Small.",
    fallback: false,
  })
  expect(pickOf(list, 3)?.model).toBe("claude-sonnet-5-5")

  const refused = await call(`/api/ticket-lists/${list.id}/answer`, {
    answer: "approve",
    version: list.version,
    picks: { 2: { model: "claude-fable-5-2", effort: "high" } },
  })
  expect(refused.status).toBe(400)

  const approved = await call(`/api/ticket-lists/${list.id}/answer`, {
    answer: "approve",
    version: list.version,
    picks: { 2: { model: "sonnet", effort: "high" } },
  })
  expect(approved.status).toBe(200)
  const answered = ((await approved.json()) as AnswerTicketListResponse).list
  expect(pickOf(answered, 2)).toMatchObject({
    model: "claude-sonnet-5-5",
    effort: "high",
  })

  // The loop runs one ticket at a time: ticket 2 ends before ticket 3 runs.
  const first = await tick()
  await db.query(
    "UPDATE ticket_claims SET state = 'done', pr_url = 'https://github.com/acme/shop/pull/9' WHERE run_id = $1",
    [first.claimed?.runId],
  )
  await tick()
  expect(started).toEqual([
    { issue: 2, model: "claude-sonnet-5-5", effort: "high" },
    { issue: 3, model: "claude-sonnet-5-5", effort: "medium" },
  ])
  const overridden = await db.query<{ overridden: boolean }>(
    "SELECT overridden FROM model_picks ORDER BY overridden",
  )
  expect(overridden).toEqual([{ overridden: false }, { overridden: true }])
})
