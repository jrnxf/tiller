import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../../platform/testing/postgres"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { listenTicketChanges } from "./ticket-changes"
import {
  answerTicketCard,
  answerTicketList,
  claimTicket,
  getTicketList,
  insertTicketList,
  listTicketLists,
  pendingServiceList,
  replacePendingItems,
  stopTicket,
  syncBlockerCards,
  type ClaimResult,
  type NewTicketClaim,
} from "./tickets"
import { wrappedDb } from "@/tests/support/faulty-db"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

// The loop has one live run in all repositories. Each test starts with none.
afterEach(async () => {
  await db.query(
    `UPDATE ticket_claims SET state = 'needs_human', reason = 'test ended'
     WHERE state = 'running'`,
  )
})

afterAll(async () => {
  await db.close()
  await postgres.stop()
})

// An approved list of two tickets that nothing blocks. Each test has its own
// repository and agent, so the claims and run numbers of one test do not
// reach the next.
async function approvedList(repository: string): Promise<string> {
  const list = await insertTicketList(db, {
    repository,
    specIssue: 1,
    items: [2, 3].map((issueNumber) => ({
      issueNumber,
      nodeId: `I_${issueNumber}`,
      title: `Ticket ${issueNumber}`,
      body: "Do the thing.",
      blockedBy: [],
    })),
  })
  const approved = await answerTicketList(db, {
    listId: list.id,
    answer: "approve",
    version: list.version,
  })
  if (!approved.answered) throw new Error(`Not approved: ${approved.reason}`)
  return list.id
}

function claimOf(
  listId: string,
  agentId: string,
  issueNumber: number,
): NewTicketClaim {
  return {
    listId,
    issueNumber,
    run: {
      agentId,
      input: { ticket: { issue: issueNumber, attempt: 1 } },
      title: `Ticket ${issueNumber}`,
      pool: "api",
    },
  }
}

async function counts(agentId: string, repository: string) {
  const [row] = await db.query<{ runs: number; claims: number }>(
    `SELECT
       (SELECT count(*)::int FROM runs WHERE agent_id = $1) AS runs,
       (SELECT count(*)::int FROM ticket_claims WHERE repository = $2) AS claims`,
    [agentId, repository],
  )
  return row
}

/** Waits until this many queries of the test database wait for a lock. */
async function lockWaiters(count: number): Promise<void> {
  for (;;) {
    const [row] = await db.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    )
    if (row?.waiting === count) return
    await Bun.sleep(5)
  }
}

// Bug: "a ticket is stuck after a crash", or "a ticket runs with no claim and
// runs again". A write that fails after the run insert must take the run and
// its number back with it.
test("a claim that fails after the run insert leaves no claim and no run", async () => {
  const repository = "example/fail"
  const agentId = "coder-fail"
  const listId = await approvedList(repository)

  // Any failure of the claim insert stands for a crash after the run insert.
  await db.query(`
    CREATE FUNCTION fail_claim() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'the claim insert fails'; END $$;
    CREATE TRIGGER fail_claim BEFORE INSERT ON ticket_claims
      FOR EACH ROW EXECUTE FUNCTION fail_claim();
  `)
  try {
    await expect(claimTicket(db, claimOf(listId, agentId, 2))).rejects.toThrow(
      "the claim insert fails",
    )
  } finally {
    await db.query(`
      DROP TRIGGER fail_claim ON ticket_claims;
      DROP FUNCTION fail_claim();
    `)
  }
  expect(await counts(agentId, repository)).toEqual({ runs: 0, claims: 0 })

  // The run number went back too: the next claim makes run 1.
  const result = await claimTicket(db, claimOf(listId, agentId, 2))
  if (!result.claimed) throw new Error(`refused: ${result.reason}`)
  expect(result.run.number).toBe(1)
  expect(result.run.state).toBe("queued")
  expect(result.claim.runId).toBe(result.run.id)
})

// Bug: "a ticket runs two times", and "two ticks start two runs at once"
// (criteria 74 and 75).
test("claims at the same time make one claim and one run", async () => {
  const repository = "example/race"
  const agentId = "coder-race"
  const listId = await approvedList(repository)

  // The test holds the ticket rows, so all three claims start and wait before
  // their checks. Only the lock of the loop then makes them go one by one.
  const holder = await db.pool.connect()
  let settled: PromiseSettledResult<ClaimResult>[]
  try {
    await holder.query("BEGIN")
    await holder.query("LOCK TABLE ticket_list_items IN EXCLUSIVE MODE")
    const claims = Promise.allSettled([
      claimTicket(db, claimOf(listId, agentId, 2)),
      claimTicket(db, claimOf(listId, agentId, 2)),
      claimTicket(db, claimOf(listId, agentId, 3)),
    ])
    await lockWaiters(3)
    await holder.query("COMMIT")
    settled = await claims
  } finally {
    holder.release()
  }

  const results = settled.map((outcome) => {
    if (outcome.status === "rejected") throw outcome.reason
    return outcome.value
  })
  const won = results.filter((result) => result.claimed)
  expect(won).toHaveLength(1)
  expect(await counts(agentId, repository)).toEqual({ runs: 1, claims: 1 })

  // A later claim of the claimed ticket is refused for its claim, not only
  // for the live run of the loop.
  const winner = won[0]
  if (!winner?.claimed) throw new Error("no claim")
  await db.query(
    `UPDATE ticket_claims SET state = 'needs_human', reason = 'failed'
     WHERE repository = $1`,
    [repository],
  )
  expect(
    await claimTicket(db, claimOf(listId, agentId, winner.claim.issueNumber)),
  ).toEqual({ claimed: false, reason: "claimed" })
})

// Bug: "an approved ticket waits for good". An approval that keeps a ticket
// but leaves out its blocker in the list would leave that ticket blocked by a
// ticket that never runs (spec 5.1).
test("an approval refuses a left-out blocker and cancels only the left-out tickets", async () => {
  const repository = "example/pick"
  const pin = (issueNumber: number, blockers: number[]) => ({
    issueNumber,
    nodeId: `I_${issueNumber}`,
    title: `Ticket ${issueNumber}`,
    body: "Do the thing.",
    blockedBy: blockers.map((number) => ({
      nodeId: `I_${number}`,
      repository,
      number,
    })),
  })
  // #3 waits on #2, and #4 waits on #3.
  const list = await insertTicketList(db, {
    repository,
    specIssue: 1,
    items: [pin(2, []), pin(3, [2]), pin(4, [3]), pin(5, [])],
  })

  const refused = await answerTicketList(db, {
    listId: list.id,
    answer: "approve",
    version: list.version,
    issues: [2, 4, 5],
  })
  expect(refused).toEqual({
    answered: false,
    reason: "invalid",
    message: "#4 waits on #3, so keep it too or leave #4 out.",
  })

  const approved = await answerTicketList(db, {
    listId: list.id,
    answer: "approve",
    version: list.version,
    issues: [2, 5],
  })
  if (!approved.answered) throw new Error(`refused: ${approved.reason}`)
  expect(approved.list.state).toBe("approved")
  const answeredAt = approved.list.answeredAt?.getTime() ?? null
  expect(
    approved.list.items.map((item) => [
      item.issueNumber,
      item.cancelledAt?.getTime() ?? null,
    ]),
  ).toEqual([
    [2, null],
    [3, answeredAt],
    [4, answeredAt],
    [5, null],
  ])
})

// The bug: `tiller tickets propose` writes in its own process, so an event in
// that process never reached the live stream of the service.
test("a list written on another connection reaches the change listener", async () => {
  const heard: string[] = []
  const listener = listenTicketChanges(postgres.url, (kind) => heard.push(kind))
  try {
    // The listener connects in the background. A note sent before its LISTEN
    // would be lost, so wait for the connection first.
    for (let i = 0; i < 100; i++) {
      const rows = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database()
           AND application_name = 'tiller-ticket-changes'
           AND query LIKE 'LISTEN%'`,
      )
      if ((rows[0]?.n ?? 0) > 0) break
      await Bun.sleep(20)
    }
    const other = createDb(postgres.url)
    try {
      await insertTicketList(other, {
        repository: "example/notify",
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
    } finally {
      await other.close()
    }
    for (let i = 0; i < 100 && heard.length === 0; i++) await Bun.sleep(20)
    expect(heard).toEqual(["list"])
  } finally {
    await listener.stop()
  }
})

// The bugs: a cancel walked through a ticket with a claim, which the cancel
// keeps and which can still merge, so it dropped the tickets after it. And a
// walk that stopped at a released claim, which never merges, left the tickets
// after it blocked for good. A stopped ticket keeps its reason, so a cancel
// leaves it, and the card counts only what the cancel drops.
test("a cancel of a blocker stops its walk at a claim that can still merge", async () => {
  const repository = "example/walk"
  const pinned = (number: number, repo = repository) => ({
    nodeId: `I_${repo}_${number}`,
    repository: repo,
    number,
  })
  const ticket = (n: number, blockedBy: ReturnType<typeof pinned>[]) => ({
    issueNumber: n,
    nodeId: `I_${repository}_${n}`,
    title: `Ticket ${n}`,
    body: "Do the thing.",
    blockedBy,
  })
  // #2, #3, #6 and #8 wait on the blocker. #4 waits on #3, #5 on #2, #7 on
  // #6, and #10 on #8.
  const blocker = pinned(9, "example/other")
  const list = await insertTicketList(db, {
    repository,
    specIssue: 1,
    items: [
      ticket(2, [blocker]),
      ticket(3, [blocker]),
      ticket(4, [pinned(3)]),
      ticket(5, [pinned(2)]),
      ticket(6, [blocker]),
      ticket(7, [pinned(6)]),
      ticket(8, [blocker]),
      ticket(10, [pinned(8)]),
    ],
  })
  const approved = await answerTicketList(db, {
    listId: list.id,
    answer: "approve",
    version: list.version,
  })
  if (!approved.answered) throw new Error(`Not approved: ${approved.reason}`)
  const claimed = await claimTicket(db, claimOf(list.id, "coder-walk", 3))
  if (!claimed.claimed) throw new Error(`Not claimed: ${claimed.reason}`)
  // #3 has a pull request open. The owner released #6.
  await db.query(
    `UPDATE ticket_claims
     SET state = 'pr_open', pr_url = 'https://github.com/example/walk/pull/1'
     WHERE repository = $1 AND issue_number = 3`,
    [repository],
  )
  const second = await claimTicket(db, claimOf(list.id, "coder-walk", 6))
  if (!second.claimed) throw new Error(`Not claimed: ${second.reason}`)
  await db.query(
    `UPDATE ticket_claims SET state = 'released'
     WHERE repository = $1 AND issue_number = 6`,
    [repository],
  )

  // #8 changed since the approval, so it stopped. It never runs again.
  await stopTicket(db, { listId: list.id, issueNumber: 8, reason: "edited" })

  const [card] = await syncBlockerCards(db, list.id, [
    { ...blocker, closed: "not_planned" },
  ])
  if (card === undefined) throw new Error("no card")
  expect(card.dependents).toEqual([2, 5, 7, 10])

  const answer = await answerTicketCard(db, {
    cardId: card.id,
    answer: "cancel",
    version: card.version,
  })
  expect(answer.answered).toBe(true)
  const after = await getTicketList(db, list.id)
  expect(
    after?.items.map((i) => [i.issueNumber, i.cancelledAt !== null]),
  ).toEqual([
    [2, true],
    [3, false],
    [4, false],
    [5, true],
    [6, false],
    [7, true],
    [8, false],
    [10, true],
  ])
})

// The bug: the owner answers a pending list that shows its new tickets with
// its old version, so the answer is refused as "changed". Each read stops
// after it reads the list row, a change of the list commits, and then the
// read reads the tickets.
test("a read of a pending list during a change gives the tickets of its version", async () => {
  const repository = "acme/torn-read"
  const item = (issueNumber: number) => ({
    issueNumber,
    nodeId: `I_${issueNumber}`,
    title: `Ticket ${issueNumber}`,
    body: "Do the thing.",
    blockedBy: [],
  })
  // One ticket at an odd version, two at an even one.
  const itemsAt = (version: number) =>
    version % 2 === 1 ? [item(2)] : [item(2), item(3)]
  const list = await insertTicketList(db, {
    repository,
    specIssue: 1,
    proposedBy: "service",
    items: itemsAt(1),
  })
  let version = list.version

  let stop: { reached: () => void; go: Promise<void> } | undefined
  const stopping = wrappedDb(db, async (text, _values, send) => {
    const result = await send()
    const hold = stop
    if (hold && /^select .*from "ticket_lists"/i.test(text)) {
      stop = undefined
      hold.reached()
      await hold.go
    }
    return result
  })
  // Runs `read` on the stopping db, and changes the list while it stops.
  async function readDuringChange<T>(
    read: (reader: Db) => Promise<T>,
  ): Promise<T> {
    const reached = Promise.withResolvers<void>()
    const go = Promise.withResolvers<void>()
    stop = { reached: reached.resolve, go: go.promise }
    const reading = read(stopping)
    try {
      await Promise.race([reached.promise, reading])
      const next = await replacePendingItems(
        db,
        { id: list.id, version },
        itemsAt(version + 1),
      )
      expect(next?.version).toBe(version + 1)
    } finally {
      go.resolve()
    }
    const seen = await reading
    version += 1
    return seen
  }
  const shown = (read: { version: number; items: unknown[] } | undefined) => [
    read?.version,
    read?.items.length,
  ]

  const one = await readDuringChange((reader) => getTicketList(reader, list.id))
  expect(shown(one ?? undefined)).toEqual([1, 1])
  const all = await readDuringChange((reader) => listTicketLists(reader))
  expect(shown(all.find((each) => each.id === list.id))).toEqual([2, 2])
  const pending = await readDuringChange((reader) =>
    pendingServiceList(reader, repository, 1),
  )
  expect(shown(pending ?? undefined)).toEqual([3, 1])
})
