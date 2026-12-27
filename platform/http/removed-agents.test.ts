// The server after the removal of the agents in code
// (docs/specs/remove-agents-in-code, issue 13).

import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"

import { publishAutomationChange } from "../automations/changes"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { connectFakeRunner } from "../hub/fake-runner"
import { createLineServer, LINE_PATH } from "../hub/line"
import { publishMarkChange } from "../repo/marks"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { signIn, type SignedIn } from "@/tests/support/sign-in"

let postgres: TestPostgres
let db: Db
let server: HttpServer
let device: SignedIn

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  server = startServer({
    config: loadConfig({
      DATABASE_URL: postgres.url,
      PUBLIC_ORIGIN: "https://tiller.example.com",
    }),
    deps: { db, line: createLineServer({ db, log: () => {} }) },
    staticDir: "/nonexistent",
    port: 0,
  })
  device = await signIn(db)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await db?.close()
  await postgres?.stop()
})

function read(path: string, signal?: AbortSignal): Promise<Response> {
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    headers: {
      authorization: device.authorization,
      [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
    },
    signal,
  })
}

// An app of an older version in an open tab still reads these. Without the
// JSON answer it would take a hung read or the page of the app for its data.
test("a route of the agents in code still answers", async () => {
  const id = crypto.randomUUID()
  const statuses: Record<string, number> = {}
  for (const path of [
    "/v1/info",
    "/v1/threads",
    "/v1/automations",
    "/api/machine",
    "/api/repository-marks",
    "/api/agents",
    "/api/runs",
    `/api/runs/${id}/events`,
    "/api/threads",
    `/api/approvals/${id}`,
    `/api/attachments/${id}`,
    "/api/credentials",
    "/api/findings",
    "/api/handoffs",
    "/api/outcomes",
    "/api/repositories",
    "/api/schedule",
    "/api/ticket-lists",
    "/api/ticket-cards",
    "/api/usage",
    "/hooks/daily",
  ]) {
    const response = await read(path)
    statuses[path] = response.status
    await response.body?.cancel()
  }
  const { true: kept, false: gone } = Object.groupBy(
    Object.entries(statuses),
    ([, status]) => `${status === 200}`,
  )
  expect(kept?.map(([path]) => path)).toEqual([
    "/v1/info",
    "/v1/threads",
    "/v1/automations",
    "/api/machine",
    "/api/repository-marks",
  ])
  expect([...new Set(gone?.map(([, status]) => status))]).toEqual([404])
})

test("a change of an automation or a mark on one device shows on another only after a reload", async () => {
  const abort = new AbortController()
  const stream = await read("/api/events", abort.signal)
  let text = ""
  for await (const chunk of stream.body ?? []) {
    text += new TextDecoder().decode(chunk)
    // The changes come after the first frame, so the stream listens.
    if (
      text.includes("event: snapshot\n") &&
      !text.includes("event: marks\n")
    ) {
      publishMarkChange()
      publishAutomationChange()
    }
    if (text.includes("event: automations\n")) break
  }
  abort.abort()
  expect(
    [...text.matchAll(/^event: (\w+)$/gm)].map(([, name]) => name),
  ).toEqual(["snapshot", "marks", "automations"])
})

// The query and the `profiles` frame are those of an app of before
// 0.1.0-pre.39 in an open tab.
test("the thread list of an app that still asks for the host threads fails", async () => {
  const runner = "mac-1"
  const thread = crypto.randomUUID()
  const line = await connectFakeRunner(
    `ws://127.0.0.1:${server.port}${LINE_PATH}`,
    {
      authorization: (await signIn(db, { runner })).authorization,
      hello: {
        type: "hello",
        version: PROTOCOL_VERSION,
        runner,
        name: "Test Mac",
      },
      threads: [
        {
          log: {
            id: `log-${thread}`,
            entries: [
              {
                seq: 1,
                at: 1_000,
                event: {
                  type: "thread.start",
                  runner,
                  place: {},
                  provider: "claude",
                  model: "model",
                  permissionMode: "default",
                },
              },
            ],
          },
          summary: {
            id: thread,
            runner,
            state: "idle",
            needsYou: false,
            place: {},
            provider: "claude",
            model: "model",
            firstAt: 1_000,
            lastAt: 1_000,
            seq: 1,
            archived: false,
          },
        },
      ],
    },
  )
  await line.next("ack", (ack) => ack.thread === thread && ack.seq === 1)

  const list = await read("/v1/threads?host=include")
  expect(list.status).toBe(200)
  const body = (await list.json()) as { threads: { id: string }[] }
  expect(body.threads.map((summary) => summary.id)).toEqual([thread])
  expect(body).not.toHaveProperty("profiles")

  // The stream of the list reaches `live` too, or the phone never shows it.
  const abort = new AbortController()
  const stream = await read("/v1/threads/events?host=include", abort.signal)
  let text = ""
  for await (const chunk of stream.body ?? []) {
    text += new TextDecoder().decode(chunk)
    if (text.includes("event: live\n")) break
  }
  abort.abort()
  expect(text).toContain(thread)
  expect(text).not.toContain("event: profiles\n")
})
