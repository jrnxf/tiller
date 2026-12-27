// The service process of platform/tickets/crash.test.ts: the parts of
// platform/main.ts that the ticket loop writes with. It runs the real
// executor, the real queue with the dispatcher line, and the recovery at the
// start, on the database of DATABASE_URL. GitHub is the GraphQL fixture of
// TICKET_GITHUB, and the model is the fake runner, so no model runs.
//
// TICKET_RUNNER picks the stream of each run: `finish` plays the recording
// `ticket-pr` of TICKET_FIXTURES, which ends with a pull request link, and
// `hang` starts the stream and then waits until the process dies.
//
// The service prints `ready <url> recovered=<ids>` when it serves. POST
// <url>/retry with a claim key is the owner's retry of the console.
import { z } from "zod"

import { createDb } from "@/platform/db/pool"
import { defineAgent, type Agent } from "@/platform/define"
import { manual, tickets } from "@/platform/define/triggers"
import { createExecutor, type RecoverReport } from "@/platform/runs/executor"
import { createFakeRunner } from "@/platform/runtime/fake-runner"
import {
  fakeGraphQL,
  type FakeIssue,
  type FakePullRequest,
} from "@/platform/tickets/fake-github"
import { createGitHubTicketReader } from "@/platform/tickets/github"
import { retryTicket, type ClaimKey } from "@/platform/tickets/retry"
import { engineTasks } from "@/platform/triggers/engine-tasks"
import { startTriggers } from "@/platform/triggers/queue"

import type { Registry } from "@/platform/registry"

function required(name: string): string {
  const value = process.env[name]
  if (value === undefined || value === "") {
    throw new Error(`The ticket service needs ${name}.`)
  }
  return value
}

const databaseUrl = required("DATABASE_URL")
const fixtureDir = required("TICKET_FIXTURES")
const github = JSON.parse(required("TICKET_GITHUB")) as {
  issues: Record<number, FakeIssue>
  pulls: Record<number, FakePullRequest>
}
const hang = required("TICKET_RUNNER") === "hang"

// The coding agent of the loop, with no workspace: the sandbox is not under
// test here. The tickets trigger is added after the checks of defineAgent,
// which ask a workspace for it.
const coder: Agent = {
  ...defineAgent({
    id: "coder",
    description: "The coding agent of the crash tests.",
    model: "claude-haiku-5-5",
    pool: "plan",
    budget: { usdPerWeek: 5, atBudget: "queue" },
    triggers: [manual()],
    tools: [],
    limits: { maxTurns: 6 },
    result: z.object({ sentence: z.string().min(1), url: z.string() }),
    title: () => "Ticket run",
    prompt: () => "Do the ticket.",
  }),
  triggers: [
    tickets({ label: "ready-for-builder", repositories: ["acme/shop"] }),
  ],
}
const agents = [coder]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

const log = (line: string) => console.log(line)
const db = createDb(databaseUrl)
const executor = createExecutor({
  db,
  registry,
  liveRunLimit: 2,
  log,
  runner: createFakeRunner({
    recordings: { start: "ticket-pr", resumes: ["ticket-pr"] },
    fixtureDir,
    // A text delta waits for an hour: the stream has started, and the
    // process dies before it goes on.
    deltaDelayMs: hang ? 3_600_000 : 0,
  }),
})
const reader = createGitHubTicketReader(
  fakeGraphQL(github.issues, github.pulls),
)
const recovery: { report?: RecoverReport } = {}
await startTriggers({
  databaseUrl,
  db,
  engine: engineTasks({
    db,
    registry,
    executor,
    tickets: { reader, executor, ownerLogin: "owner" },
    log,
  }),
  log,
  beforeSlots: async () => {
    recovery.report = await executor.recover()
  },
})

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    if (new URL(request.url).pathname !== "/retry") {
      return new Response(null, { status: 404 })
    }
    const key = (await request.json()) as ClaimKey
    const outcome = await retryTicket({ db, registry, reader, executor }, key)
    return Response.json(outcome)
  },
})
const recovered = [
  ...(recovery.report?.recovered ?? []),
  ...(recovery.report?.requeued ?? []),
]
console.log(
  `ready http://127.0.0.1:${server.port} recovered=${recovered.join(",")}`,
)
