// The bugs (ticket loop spec 5.1.1, 5.2.1): the owner labels a spec and must
// still run `tiller tickets propose` by hand; the list comes minutes after
// /to-tickets, or as two lists for the two deliveries of one change; the
// service proposes a list before the last sub-issue exists, or proposes a
// denied list again; and the label of a spec that gets its sub-issues later
// keeps a run of the `issueLabel` trigger going on the spec. Each step runs
// against Postgres and the real queue, with GitHub as GraphQL fixtures read
// by the real reader.

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { makeWorkerUtils } from "graphile-worker"

import { endRun } from "../db/approvals"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun } from "../db/runs"
import {
  answerTicketList,
  insertTicketList,
  listTicketLists,
} from "../db/tickets"
import { issueLabel, tickets } from "../define/triggers"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import { engineTasks } from "../triggers/engine-tasks"
import { startTriggers } from "../triggers/queue"
import { signBody } from "../triggers/webhook"
import { receiveForAgents } from "../triggers/webhook-agents"
import { dispatchTickets, type DispatchDeps } from "./dispatch"
import { fakeGraphQL, mergedCloser, type FakeIssue } from "./fake-github"
import { createGitHubTicketReader } from "./github"
import { ticketListUrl } from "./notices"

import type { Agent } from "../define"
import type { Notification } from "../notify/channel"
import type { Registry } from "../registry"
import type { Executor } from "../runs/executor"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  // The queue makes its schema on its first start. A delivery that comes
  // with no queue running still schedules into it.
  const utils = await makeWorkerUtils({ connectionString: postgres.url })
  await utils.migrate()
  await utils.release()
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db.close()
  await postgres.stop()
})

beforeEach(async () => {
  await db.query(
    `TRUNCATE ticket_lists, ticket_spec_watches, webhook_deliveries CASCADE`,
  )
  await db.query("DELETE FROM graphile_worker._private_jobs")
  await db.query("DELETE FROM runs")
})

// The ticket agent of jrnxf/kb in round 1: its own label, one repository.
const ticketAgent = {
  id: "ticket-agent",
  triggers: [
    tickets({ label: "ready-for-ticket", repositories: ["acme/shop"] }),
  ],
} as unknown as Agent

// The builder of round 1: one label for a lone issue and for the tickets of
// any repository.
const builder = {
  id: "builder",
  triggers: [
    issueLabel({ label: "ready-for-builder" }),
    tickets({ label: "ready-for-builder" }),
  ],
} as unknown as Agent

// The executor stores each run, as the real one does, and starts nothing.
const executor: DispatchDeps["executor"] = {
  submitWith: (input, create) =>
    create({
      agentId: input.agentId,
      input: input.input,
      title: "Ticket run",
      pool: "api",
    }),
}

// The executor of the label runs: it stores each run, and starts nothing.
const labelExecutor: Pick<Executor, "submit"> = {
  submit: (input) =>
    createRun(db, {
      agentId: input.agentId,
      trigger: input.trigger,
      input: input.input,
      title: "Label run",
      pool: "api",
      ...(input.issue === undefined ? {} : { issue: input.issue }),
      ...(input.repository === undefined
        ? {}
        : { repository: input.repository }),
    }),
}

function tick(
  agents: Agent[],
  github: Record<number, FakeIssue>,
  pushes: Notification[] = [],
) {
  return dispatchTickets({
    db,
    registry: { agents: () => agents },
    reader: createGitHubTicketReader(fakeGraphQL(github)),
    executor,
    ownerLogin: "owner",
    channel: {
      name: "test",
      send: async (notification) => {
        pushes.push(notification)
      },
    },
    log: () => {},
  })
}

// A spec of acme/shop with the label of the ticket agent from the owner.
function spec(subIssueNumbers: number[]): FakeIssue {
  return { labels: ["ready-for-ticket"], subIssueNumbers }
}

test("a labeled spec with sub-issues becomes one list after 2 quiet ticks, in blocker order, with one push", async () => {
  const github: Record<number, FakeIssue> = {
    1: spec([2, 3, 4]),
    // #2 waits on #4, so #4 comes first.
    2: { blockedBy: [{ number: 4, state: "OPEN" }] },
    3: {},
    4: {},
  }
  const pushes: Notification[] = []

  // The first tick sees the set, and 2 more ticks confirm it.
  for (const _ of [1, 2]) {
    const report = await tick([ticketAgent], github, pushes)
    expect(report.watch.proposed).toEqual([])
  }
  const third = await tick([ticketAgent], github, pushes)
  expect(third.watch.proposed).toHaveLength(1)
  const fourth = await tick([ticketAgent], github, pushes)
  expect(fourth.watch.proposed).toEqual([])

  const lists = await listTicketLists(db)
  expect(lists).toHaveLength(1)
  expect(lists[0]).toMatchObject({
    repository: "acme/shop",
    specIssue: 1,
    state: "pending",
    proposedBy: "service",
  })
  expect(lists[0]?.items.map((item) => item.issueNumber)).toEqual([3, 4, 2])
  expect(pushes).toEqual([
    {
      title: "Approve 3 tickets for acme/shop?",
      body: "Spec issue #1. The service proposed its open sub-issues.",
      url: ticketListUrl(lists[0]?.id ?? ""),
    },
  ])
})

test("a new sub-issue during the quiet ticks starts the count again", async () => {
  const github: Record<number, FakeIssue> = { 1: spec([2, 3]), 2: {}, 3: {} }
  await tick([ticketAgent], github)
  // /to-tickets adds the third sub-issue before the second tick.
  github[1] = spec([2, 3, 4])
  github[4] = {}
  for (const _ of [1, 2]) {
    const report = await tick([ticketAgent], github)
    expect(report.watch.proposed).toEqual([])
  }
  const last = await tick([ticketAgent], github)
  expect(last.watch.proposed.map((list) => list.specIssue)).toEqual([1])
  expect(last.watch.proposed[0]?.items.map((item) => item.issueNumber)).toEqual(
    [2, 3, 4],
  )
})

test("a spec whose list the owner denied is never proposed again by the service", async () => {
  const list = await insertTicketList(db, {
    repository: "acme/shop",
    specIssue: 1,
    items: [2, 3].map((issueNumber) => ({
      issueNumber,
      nodeId: `I_${issueNumber}`,
      title: `Ticket ${issueNumber}`,
      body: "Do the thing.",
      blockedBy: [],
    })),
  })
  const denied = await answerTicketList(db, {
    listId: list.id,
    answer: "deny",
    version: list.version,
  })
  expect(denied.answered).toBe(true)

  const github: Record<number, FakeIssue> = { 1: spec([2, 3]), 2: {}, 3: {} }
  for (const _ of [1, 2, 3, 4]) {
    const report = await tick([ticketAgent], github)
    expect(report.watch.proposed).toEqual([])
  }
  expect(await listTicketLists(db)).toHaveLength(1)
})

test("a blocker link that comes after the service list reaches the pending list at the next tick, with no push", async () => {
  // The service proposed #2 and #3 before /to-tickets linked their
  // blockers. The builder names no repository, so only the list leads the
  // tick to the spec.
  const proposed = await insertTicketList(db, {
    repository: "acme/shop",
    specIssue: 1,
    proposedBy: "service",
    items: [2, 3].map((issueNumber) => ({
      issueNumber,
      nodeId: `I_${issueNumber}`,
      title: `Issue ${issueNumber}`,
      body: "",
      blockedBy: [],
    })),
  })
  const github: Record<number, FakeIssue> = {
    1: { labels: ["ready-for-builder"], subIssueNumbers: [2, 3] },
    // The late link: #2 waits on #3, which sends no sub_issues event.
    2: {
      title: "Issue 2",
      body: "",
      blockedBy: [{ number: 3, state: "OPEN" }],
    },
    3: { title: "Issue 3", body: "" },
  }
  const pushes: Notification[] = []
  const first = await tick([builder], github, pushes)
  expect(first.watch.refreshed.map((list) => list.id)).toEqual([proposed.id])
  const [list] = await listTicketLists(db)
  expect(list?.version).toBe(proposed.version + 1)
  expect(list?.items.map((item) => item.issueNumber)).toEqual([3, 2])
  expect(list?.items[1]?.blockedBy.map((blocker) => blocker.number)).toEqual([
    3,
  ])

  // Nothing changed since, so the next tick writes nothing.
  const second = await tick([builder], github, pushes)
  expect(second.watch.refreshed).toEqual([])
  expect((await listTicketLists(db))[0]?.version).toBe(proposed.version + 1)
  expect(pushes).toEqual([])
})

test("a refused spec is proposed at the tick after its outside blocker closes, with one push for the refusal", async () => {
  const github: Record<number, FakeIssue> = {
    1: spec([2, 3]),
    // #9 is no sub-issue of the spec, so the list cannot hold it.
    2: { blockedBy: [{ number: 9, state: "OPEN" }] },
    3: {},
  }
  const pushes: Notification[] = []
  for (const _ of [1, 2, 3, 4, 5]) {
    const report = await tick([ticketAgent], github, pushes)
    expect(report.watch.proposed).toEqual([])
  }
  expect(pushes.map((push) => push.title)).toEqual(["No list for spec #1"])

  github[2] = {
    blockedBy: [
      {
        number: 9,
        state: "CLOSED",
        stateReason: "COMPLETED",
        closer: mergedCloser,
      },
    ],
  }
  const after = await tick([ticketAgent], github, pushes)
  expect(after.watch.proposed.map((list) => list.specIssue)).toEqual([1])
  expect(pushes.map((push) => push.title)).toEqual([
    "No list for spec #1",
    "Approve 2 tickets for acme/shop?",
  ])
})

function registryOf(agents: Agent[]): Registry {
  return {
    list: () => agents,
    agents: () => agents,
    get: (id) => agents.find((agent) => agent.id === id),
    getAgent: (id) => agents.find((agent) => agent.id === id),
    source: () => undefined,
  }
}

// A signed delivery of the GitHub App to the `github` source. The cancel
// ends a queued run as the executor does.
function send(agents: Agent[], event: string, payload: unknown, id: string) {
  const body = new TextEncoder().encode(JSON.stringify(payload))
  return receiveForAgents(
    {
      registry: { agents: () => agents },
      db,
      executor: labelExecutor,
      webhookSecrets: { github: "secret" },
      ownerLogin: "owner",
      tickets: {
        canceller: {
          cancel: async (runId) =>
            (await endRun(db, runId, "cancelled", {}, "queued")).run,
        },
        delayMs: 1_000,
      },
      log: () => {},
    },
    {
      agentId: "github",
      headers: new Headers({
        "x-hub-signature-256": signBody("secret", body),
        "x-github-delivery": id,
        "x-github-event": event,
      }),
      body,
      receivedAt: new Date(),
    },
  )
}

// The two deliveries of one sub-issue add, as GitHub sends them: one on the
// parent, one on the child (the shape of the GitHub sub_issues docs).
async function addSubIssue(
  agents: Agent[],
  parent: { number: number; labels: string[] },
  child: number,
) {
  const parentIssue = {
    number: parent.number,
    state: "open",
    labels: parent.labels.map((name) => ({ name })),
  }
  const childIssue = { number: child, state: "open", labels: [] }
  const repository = { full_name: "acme/shop" }
  const sender = { login: "owner" }
  await send(
    agents,
    "sub_issues",
    {
      action: "sub_issue_added",
      parent_issue_id: 1000 + parent.number,
      parent_issue: parentIssue,
      sub_issue_id: 1000 + child,
      sub_issue: childIssue,
      sub_issue_repo: repository,
      repository,
      sender,
    },
    `s-${parent.number}-${child}`,
  )
  await send(
    agents,
    "sub_issues",
    {
      action: "parent_issue_added",
      parent_issue_id: 1000 + parent.number,
      parent_issue: parentIssue,
      parent_issue_repo: repository,
      sub_issue_id: 1000 + child,
      sub_issue: childIssue,
      repository,
      sender,
    },
    `p-${parent.number}-${child}`,
  )
}

// The real queue, with the ticket deps of the service, runs the scheduled
// propose.
async function withQueue(
  agents: Agent[],
  github: Record<number, FakeIssue>,
  pushes: Notification[],
  body: () => Promise<void>,
) {
  const triggers = await startTriggers({
    databaseUrl: postgres.url,
    db,
    engine: engineTasks({
      db,
      registry: registryOf(agents),
      executor: labelExecutor,
      tickets: {
        reader: createGitHubTicketReader(fakeGraphQL(github)),
        executor,
        ownerLogin: "owner",
        channel: {
          name: "test",
          send: async (notification) => {
            pushes.push(notification)
          },
        },
      },
      log: () => {},
    }),
    pollIntervalMs: 100,
    log: () => {},
  })
  try {
    await body()
  } finally {
    await triggers.stop()
  }
}

async function waitForList() {
  const deadline = Date.now() + 15_000
  for (;;) {
    const lists = await listTicketLists(db)
    if (lists.length > 0) return lists
    if (Date.now() > deadline) throw new Error("No list came.")
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

async function proposeJobs() {
  return db.query<{ key: string }>(
    "SELECT key FROM graphile_worker.jobs WHERE task_identifier = 'tickets:propose'",
  )
}

test("3 sub-issues, each as a pair of deliveries, become one list after the debounce, with one push", async () => {
  const github: Record<number, FakeIssue> = {
    1: spec([2, 3, 4]),
    2: {},
    3: {},
    4: {},
  }
  const agents = [ticketAgent, builder]
  const pushes: Notification[] = []
  await withQueue(agents, github, pushes, async () => {
    for (const child of [2, 3, 4]) {
      await addSubIssue(
        agents,
        { number: 1, labels: ["ready-for-ticket"] },
        child,
      )
    }
    // 6 deliveries leave one job: each one moved its time.
    expect(await proposeJobs()).toEqual([
      { key: "tickets:propose:acme/shop#1" },
    ])
    const lists = await waitForList()
    expect(lists).toHaveLength(1)
    expect(lists[0]).toMatchObject({ specIssue: 1, proposedBy: "service" })
    expect(lists[0]?.items.map((item) => item.issueNumber)).toEqual([2, 3, 4])
  })
  expect(await listTicketLists(db)).toHaveLength(1)
  expect(pushes.map((push) => push.title)).toEqual([
    "Approve 3 tickets for acme/shop?",
  ])
}, 30_000)

test("a lone labeled issue starts its run at once; its first sub-issue cancels the run and proposes the spec", async () => {
  // /to-spec labels #7, and /to-tickets adds #8 to it later.
  const label = {
    action: "labeled",
    label: { name: "ready-for-builder" },
    issue: {
      number: 7,
      title: "Issue 7",
      body: "Do the thing.",
      state: "open",
      parent_issue_url: null,
      sub_issues_summary: { total: 0, completed: 0, percent_completed: 0 },
    },
    repository: { full_name: "acme/shop" },
    sender: { login: "owner" },
  }
  const started = await send([builder], "issues", label, "label-7")
  expect(started.kind).toBe("started")

  const github: Record<number, FakeIssue> = {
    7: { labels: ["ready-for-builder"], subIssueNumbers: [8] },
    8: {},
  }
  const pushes: Notification[] = []
  await withQueue([builder], github, pushes, async () => {
    await addSubIssue(
      [builder],
      { number: 7, labels: ["ready-for-builder"] },
      8,
    )
    const lists = await waitForList()
    expect(lists.map((list) => [list.specIssue, list.proposedBy])).toEqual([
      [7, "service"],
    ])
  })
  const runs = await db.query<{ issue: number; state: string }>(
    "SELECT issue_number AS issue, state FROM runs WHERE agent_id = 'builder'",
  )
  expect(runs).toEqual([{ issue: 7, state: "cancelled" }])
}, 30_000)

test("a sub-issue of a parent with no ready label schedules nothing and cancels nothing", async () => {
  const run = await labelExecutor.submit({
    agentId: "builder",
    trigger: { kind: "webhook", detail: { deliveryId: "x", event: "issues" } },
    issue: 7,
    repository: "acme/shop",
  })
  await addSubIssue([builder], { number: 7, labels: ["bug"] }, 8)
  expect(await proposeJobs()).toEqual([])
  expect(await listTicketLists(db)).toEqual([])
  const [row] = await db.query<{ state: string }>(
    "SELECT state FROM runs WHERE id = $1",
    [run.id],
  )
  expect(row?.state).toBe("queued")
})

// The bug: /to-tickets writes a ticket more than 15s after the one before
// it, so the list came without it, and the owner had to deny the list and
// propose it again by hand.
test("a sub-issue added long after the proposal shows in the same pending list, with no second push; an approved list stays as it is", async () => {
  const github: Record<number, FakeIssue> = {
    1: spec([2, 3]),
    2: {},
    3: {},
  }
  const agents = [ticketAgent, builder]
  const parent = { number: 1, labels: ["ready-for-ticket"] }
  const pushes: Notification[] = []
  await withQueue(agents, github, pushes, async () => {
    for (const child of [2, 3]) await addSubIssue(agents, parent, child)
    const [proposed] = await waitForList()
    expect(proposed?.items.map((item) => item.issueNumber)).toEqual([2, 3])
    if (proposed === undefined) return

    // The debounce of the first propose is over, so this change comes after
    // the list, as a change 60s later does.
    github[1] = spec([2, 3, 4])
    github[4] = {}
    await addSubIssue(agents, parent, 4)
    const changed = await waitFor(async () => {
      const [list] = await listTicketLists(db)
      return list?.items.length === 3 ? list : undefined
    })
    expect(await listTicketLists(db)).toHaveLength(1)
    expect(changed.id).toBe(proposed.id)
    expect(changed.state).toBe("pending")
    expect(changed.items.map((item) => item.issueNumber)).toEqual([2, 3, 4])
    // An answer to the list as first proposed gets "changed".
    expect(changed.version).toBe(proposed.version + 1)

    const approved = await answerTicketList(db, {
      listId: changed.id,
      answer: "approve",
      version: changed.version,
    })
    expect(approved.answered).toBe(true)
    github[1] = spec([2, 3, 4, 5])
    github[5] = {}
    await addSubIssue(agents, parent, 5)
    await waitFor(async () =>
      (await proposeJobs()).length === 0 ? true : undefined,
    )
    // The queue drops the job when it takes it, so give the work time to end.
    await new Promise((resolve) => setTimeout(resolve, 500))
  })
  const lists = await listTicketLists(db)
  expect(lists).toHaveLength(1)
  expect(lists[0]?.state).toBe("approved")
  expect(lists[0]?.items.map((item) => item.issueNumber)).toEqual([2, 3, 4])
  expect(pushes.map((push) => push.title)).toEqual([
    "Approve 2 tickets for acme/shop?",
  ])
}, 60_000)

async function waitFor<T>(check: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 15_000
  for (;;) {
    const found = await check()
    if (found !== undefined) return found
    if (Date.now() > deadline) throw new Error("The wait ran out.")
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

// Bug: the owner labels a second spec while the list of the first one is
// open. The service waits for the first list to end, with no word to the
// owner, and a stuck ticket there holds the second spec for good.
test("a second labeled spec gets its own list while the list of another spec is approved", async () => {
  const first = await insertTicketList(db, {
    repository: "acme/shop",
    specIssue: 1,
    items: [
      {
        issueNumber: 2,
        nodeId: "I_2",
        title: "Ticket 2",
        body: "Do the thing.",
        blockedBy: [],
      },
    ],
  })
  const approved = await answerTicketList(db, {
    listId: first.id,
    answer: "approve",
    version: first.version,
  })
  expect(approved.answered).toBe(true)

  const github: Record<number, FakeIssue> = {
    1: spec([2]),
    2: {},
    5: spec([6]),
    6: {},
  }
  const pushes: Notification[] = []
  for (const _ of [1, 2]) await tick([ticketAgent], github, pushes)
  const third = await tick([ticketAgent], github, pushes)
  expect(third.watch.proposed.map((list) => list.specIssue)).toEqual([5])

  const lists = await listTicketLists(db)
  expect(lists.map((list) => [list.specIssue, list.state]).toSorted()).toEqual([
    [1, "approved"],
    [5, "pending"],
  ])
  expect(pushes.map((push) => push.title)).toEqual([
    "Approve 1 ticket for acme/shop?",
  ])
})
