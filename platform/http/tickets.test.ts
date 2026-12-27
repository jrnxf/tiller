// The ticket list routes with Postgres and a fake GitHub (ticket loop spec
// 5.1, 8). The bugs: a list goes from propose to approved with no answer of
// the owner, or with a version the owner did not see (criteria 69, 72), and a
// repository ends up with two open lists, so the tickets of a replaced list
// still run. With the ticket API token (spec 8, criterion 85), the bugs: the
// external status app cannot answer a list, or its token reaches another route.

import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { listTicketCards, syncBlockerCards } from "../db/tickets"
import { tickets } from "../define/triggers"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { engineRoutes } from "./engine-routes"
import { defaultRoutes, startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { Notification } from "../notify/channel"
import type { IssueRead, TicketReader } from "../tickets/github"
import type {
  ApiError,
  AnswerTicketCardResponse,
  ApiTicketList,
  ProposeTicketListResponse,
  TicketListsResponse,
} from "./api-types"
import type { Agent } from "@/platform/define"
import type { Registry } from "@/platform/registry"

const token = "0123456789abcdef".repeat(4)

const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: "https://tiller.example.com",
  TICKETS_API_TOKEN: token,
})

const agent = {
  id: "coder",
  triggers: [
    tickets({
      label: "ready-for-builder",
      repositories: ["acme/shop", "acme/clear"],
      openPullRequestsWithoutCard: ["acme/clear"],
    }),
  ],
} as unknown as Agent

const registry: Registry = {
  list: () => [],
  agents: () => [agent],
  get: () => undefined,
  getAgent: () => undefined,
  source: () => undefined,
}

// Every issue is open and free. The spec issue is #1. These routes read no
// pull request.
const reader: TicketReader = {
  async readTick(repository, numbers) {
    return {
      issues: await reader.readIssues(repository, numbers),
      pullRequests: new Map(),
    }
  },
  async openPullRequests() {
    return []
  },
  async readShapes() {
    return { labeled: [], issues: new Map() }
  },
  async readIssues(_repository, numbers) {
    return new Map(
      numbers.map((number): [number, IssueRead] => [
        number,
        {
          number,
          nodeId: `I_${number}`,
          state: "OPEN",
          stateReason: null,
          title: `Ticket ${number}`,
          body: "Do the thing.",
          blockedBy: [],
          hiddenBlockers: 0,
          subIssues: 0,
        },
      ]),
    )
  },
}

const pushes: Notification[] = []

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
        channel: {
          name: "fake",
          send: async (notification) => {
            pushes.push(notification)
          },
        },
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

function call(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return api(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers: {
      origin: `http://127.0.0.1:${server.port}`,
      "content-type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function propose(
  issues: number[],
  repository = "acme/shop",
): Promise<ApiTicketList> {
  const response = await call("POST", "/api/ticket-lists", {
    repository,
    specIssue: 1,
    issues,
  })
  expect(response.status).toBe(201)
  return ((await response.json()) as ProposeTicketListResponse).list
}

function answer(list: { id: string }, body: unknown) {
  return call("POST", `/api/ticket-lists/${list.id}/answer`, body)
}

async function stateOf(id: string): Promise<string | undefined> {
  const response = await call("GET", "/api/ticket-lists")
  const { lists } = (await response.json()) as TicketListsResponse
  return lists.find((list) => list.id === id)?.state
}

test("a proposed list waits for the owner, and a newer approval closes the open list", async () => {
  const first = await propose([2, 3])
  expect(first.state).toBe("pending")
  expect(pushes.at(-1)?.title).toBe("Approve 2 tickets for acme/shop?")
  const pending = await call("GET", "/api/ticket-lists?state=pending")
  expect(
    ((await pending.json()) as TicketListsResponse).lists.map((l) => l.id),
  ).toEqual([first.id])

  const approved = await answer(first, {
    answer: "approve",
    version: first.version,
  })
  expect(approved.status).toBe(200)
  expect(await stateOf(first.id)).toBe("approved")

  const second = await propose([3, 4])
  expect(await stateOf(first.id)).toBe("approved")
  const again = await answer(second, {
    answer: "approve",
    version: second.version,
    note: "4 is new.",
  })
  expect(again.status).toBe(200)
  expect(await stateOf(second.id)).toBe("approved")
  expect(await stateOf(first.id)).toBe("closed")
})

test("an answer with an old version, or to a list that has an answer, gets 409 and changes nothing", async () => {
  const replaced = await propose([5])
  const list = await propose([5, 6])
  // The newer list replaced the older pending one.
  expect(await stateOf(replaced.id)).toBe("closed")
  const late = await answer(replaced, {
    answer: "approve",
    version: replaced.version,
  })
  expect(late.status).toBe(409)
  expect(((await late.json()) as ApiError).error.code).toBe("conflict")

  const stale = await answer(list, {
    answer: "approve",
    version: list.version + 1,
  })
  expect(stale.status).toBe(409)
  expect(await stateOf(list.id)).toBe("pending")

  const denied = await answer(list, { answer: "deny", version: list.version })
  expect(denied.status).toBe(200)
  const twice = await answer(list, {
    answer: "approve",
    version: list.version,
  })
  expect(twice.status).toBe(409)
  expect(await stateOf(list.id)).toBe("denied")
})

// A call of the external status app: the token, and no Origin.
function machine(method: string, path: string, body?: unknown) {
  return api(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

test("the token reads and answers a list with no Origin, with the 409 of a stale version, and the answer sends a push", async () => {
  const list = await propose([7])
  const read = await machine("GET", "/api/ticket-lists?state=pending")
  expect(
    ((await read.json()) as TicketListsResponse).lists.map((l) => l.id),
  ).toEqual([list.id])

  const path = `/api/ticket-lists/${list.id}/answer`
  const stale = await machine("POST", path, {
    answer: "approve",
    version: list.version + 1,
  })
  expect(stale.status).toBe(409)
  const approved = await machine("POST", path, {
    answer: "approve",
    version: list.version,
  })
  expect(approved.status).toBe(200)
  expect(await stateOf(list.id)).toBe("approved")
  expect(pushes.at(-1)?.title).toBe("Approved: 1 ticket for acme/shop")
})

// Bug: a stolen token approves a list on a cleared repository, and the runs
// open pull requests with no card, so nobody approved them (spec 5.5, 12.1).
test("the token cannot approve a list on a cleared repository, and the owner can", async () => {
  const list = await propose([20], "acme/clear")
  const path = `/api/ticket-lists/${list.id}/answer`
  const refused = await machine("POST", path, {
    answer: "approve",
    version: list.version,
  })
  expect(refused.status).toBe(403)
  expect(((await refused.json()) as ApiError).error.message).toContain(
    "acme/clear",
  )
  expect(await stateOf(list.id)).toBe("pending")

  const owner = await answer(list, { answer: "approve", version: list.version })
  expect(owner.status).toBe(200)
  expect(await stateOf(list.id)).toBe("approved")
})

test("the token may still deny a list on a cleared repository", async () => {
  const list = await propose([21], "acme/clear")
  const denied = await machine("POST", `/api/ticket-lists/${list.id}/answer`, {
    answer: "deny",
    version: list.version,
  })
  expect(denied.status).toBe(200)
  expect(await stateOf(list.id)).toBe("denied")
})

// Bug: a stolen token releases a blocker on a cleared repository, and the
// waiting tickets start runs that open pull requests with no card.
test("the token cannot release a blocker on a cleared repository, and may still cancel it", async () => {
  const list = await propose([22], "acme/clear")
  const approved = await answer(list, {
    answer: "approve",
    version: list.version,
  })
  expect(approved.status).toBe(200)
  const [card] = await syncBlockerCards(db, list.id, [
    {
      nodeId: "I_9",
      repository: "acme/clear",
      number: 9,
      closed: "not_planned",
    },
  ])
  if (card === undefined) throw new Error("No card.")
  const path = `/api/ticket-cards/${card.id}/answer`

  const refused = await machine("POST", path, {
    answer: "release",
    version: card.version,
  })
  expect(refused.status).toBe(403)
  const [after] = await listTicketCards(db, { state: "pending" })
  expect(after?.id).toBe(card.id)

  const cancelled = await machine("POST", path, {
    answer: "cancel",
    version: card.version,
  })
  expect(cancelled.status).toBe(200)
  expect(
    ((await cancelled.json()) as AnswerTicketCardResponse).card.answer,
  ).toBe("cancel")
})

test("of all routes of the service, only the four of the spec take the token", async () => {
  const routes = defaultRoutes(
    { db, engine: engineRoutes({ config, registry, db, executor }) },
    config,
    { keepaliveMs: 1 },
  )
  const taken: string[] = []
  for (const route of routes) {
    const path = route.path
      .replaceAll(":steerId", "00000000-0000-4000-8000-000000000000")
      .replaceAll(":id", "00000000-0000-4000-8000-000000000000")
      .replaceAll(":agent", "coder")
    // With a good Origin, so only the token can be the reason of a refusal.
    const response = await call(
      route.method,
      path,
      route.method === "GET" ? undefined : {},
      { authorization: `Bearer ${token}` },
    )
    if (response.status !== 403) taken.push(`${route.method} ${route.path}`)
    await response.body?.cancel()
  }
  expect(taken.toSorted()).toEqual([
    "GET /api/ticket-cards",
    "GET /api/ticket-lists",
    "POST /api/ticket-cards/:id/answer",
    "POST /api/ticket-lists/:id/answer",
  ])
})
