// The server with no `engine` field (docs/specs/remove-agents-in-code, issue
// 06): the hub, the automations and the machine screen need no agent and no
// executor.

import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { connectFakeRunner } from "../hub/fake-runner"
import { createLineServer, LINE_PATH } from "../hub/line"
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

test("the hub does not start without the agents", async () => {
  const statuses: Record<string, number> = {}
  for (const path of [
    "/v1/info",
    "/v1/threads",
    "/v1/automations",
    "/api/machine",
    "/api/runs",
  ]) {
    const response = await read(path)
    statuses[path] = response.status
    await response.body?.cancel()
  }
  expect(statuses).toEqual({
    "/v1/info": 200,
    "/v1/threads": 200,
    "/v1/automations": 200,
    "/api/machine": 200,
    "/api/runs": 404,
  })
})

test("the thread list of the phone fails when the host has no agents", async () => {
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
