// The door for GitHub events on a real Postgres (event triggers spec 5.7).

import {
  type EventTrigger,
  type GitHubEvent,
  gitHubEventKey,
  gitHubEventSchema,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"

import { storeGitHubStates } from "../db/automation-events"
import {
  changeAutomation,
  deleteAutomation,
  makeAutomation,
  pauseAutomation,
  resumeAutomation,
} from "../db/automations"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { takeEvents } from "./door"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type { WakeEvents } from "./door"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  await runMigrations({ connectionString: postgres.url })
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const at = (time: string) => new Date(`2027-01-11T${time}Z`)
const MADE = at("08:00:00")

const repository = "octo/shop"
const opened = (filter: { from?: "anyone"; mine?: boolean } = {}) =>
  ({
    kind: "event",
    source: "github",
    event: "pull_request.opened",
    filter: { repository, ...filter },
  }) satisfies EventTrigger

/** An event of a person with write access, with its key. */
function eventOf(
  fields: Partial<GitHubEvent> & Pick<GitHubEvent, "event">,
): GitHubEvent {
  const event = {
    at: at("09:00:00").getTime(),
    repository,
    link: "https://github.com/octo/shop/pull/421",
    private: false,
    writer: true,
    mine: false,
    ...fields,
  }
  return gitHubEventSchema.parse({ ...event, key: gitHubEventKey(event) })
}

const pull = (number: number, fields: Partial<GitHubEvent> = {}) =>
  eventOf({ event: "pull_request.opened", number, ...fields })

/** An automation on a runner of its own. */
async function setUp(trigger: EventTrigger) {
  const runner = `runner-${crypto.randomUUID()}`
  const { id } = await makeAutomation(
    db,
    {
      kind: "run",
      name: "Review it",
      prompt: "Review the pull request.",
      trigger,
      madeBy: { kind: "page" },
      runner,
      place: null,
      provider: "claude",
      model: "",
      permissionMode: "default",
    },
    { now: MADE },
  )
  /** The number of events that each wake of the settle found. */
  const settled: number[] = []
  const count: WakeEvents = async (_, automation) => {
    settled.push((await claims(automation)).length)
  }
  return {
    id,
    settled,
    report: (events: GitHubEvent[], wake = count) =>
      takeEvents(
        { db, wake },
        { source: "runner", runner, events, now: at("09:01:00") },
      ),
  }
}

/** The keys that an automation claimed, with their states. */
async function claims(id: string): Promise<string[]> {
  const rows = await db.query<{ key: string; state: string }>(
    `SELECT key, state FROM automation_events
     WHERE automation_id = $1 ORDER BY key`,
    [id],
  )
  return rows.map(({ key, state }) => `${key} ${state}`)
}

/** Which of the events an automation with this trigger takes. */
async function taken(
  trigger: EventTrigger,
  events: Record<string, GitHubEvent>,
): Promise<string[]> {
  const { id, report } = await setUp(trigger)
  await report(Object.values(events))
  const claimed = await claims(id)
  return Object.keys(events).filter((name) =>
    claimed.includes(`${events[name]?.key} waits`),
  )
}

test("the same pull request starts two runs", async () => {
  const { id, settled, report } = await setUp(opened())
  // The runner had no answer and reports again while the first one works.
  await Promise.all([1, 2, 3, 4].map(() => report([pull(421), pull(422)])))
  expect(settled).toHaveLength(1)
  expect(await claims(id)).toHaveLength(2)
})

test("a runner that lost its store starts each old pull request again", async () => {
  const { id, settled, report } = await setUp(opened())
  await report([pull(421)])
  await db.query("UPDATE automation_events SET state = 'sent'")
  await report([pull(421)])
  expect(settled).toHaveLength(1)
  expect(await claims(id)).toEqual([
    "github:pull_request.opened:octo/shop#421 sent",
  ])
})

test("a new automation starts for a pull request that is older than it", async () => {
  const old = pull(12, { at: at("07:00:00").getTime() })
  expect(await taken(opened(), { old, new: pull(421) })).toEqual(["new"])

  // The Mac slept, so its first read is long after a change or a resume.
  const { id, report } = await setUp(opened())
  await changeAutomation(
    db,
    id,
    { trigger: opened({ from: "anyone" }) },
    { now: at("08:30:00") },
  )
  await report([
    pull(13, { at: at("08:10:00").getTime() }),
    pull(14, { at: at("08:31:00").getTime() }),
  ])
  await pauseAutomation(db, id, { now: at("08:40:00") })
  await resumeAutomation(db, id, { now: at("08:50:00") })
  await report([
    pull(15, { at: at("08:45:00").getTime() }),
    pull(16, { at: at("08:51:00").getTime() }),
  ])
  expect((await claims(id)).map((claim) => claim.split(" ")[0])).toEqual([
    "github:pull_request.opened:octo/shop#14",
    "github:pull_request.opened:octo/shop#16",
  ])
})

test("an event is lost when its run cannot start", async () => {
  const { id, settled, report } = await setUp(opened())
  const broken = report([pull(421)], () => Promise.reject(new Error("full")))
  await expect(broken).rejects.toThrow()
  expect(await claims(id)).toEqual([])
  await report([pull(421)])
  expect(settled).toHaveLength(1)
})

test("a stranger's pull request on a public repository starts a run", async () => {
  const pulls = {
    writer: pull(1),
    stranger: pull(2, { writer: false }),
  }
  expect(await taken(opened(), pulls)).toEqual(["writer"])
  expect(await taken(opened({ from: "anyone" }), pulls)).toEqual([
    "writer",
    "stranger",
  ])

  // An issue form adds its label in the name of the stranger.
  const label: EventTrigger = {
    kind: "event",
    source: "github",
    event: "label.added",
    filter: { repository, label: "bug" },
  }
  const labeled = (fields: Partial<GitHubEvent>) =>
    eventOf({ event: "label.added", number: 7, label: "bug", ...fields })
  expect(
    await taken(label, {
      writer: labeled({}),
      form: labeled({ number: 8, writer: false }),
      docs: labeled({ label: "docs" }),
    }),
  ).toEqual(["writer"])

  const check = (filter: { from?: "anyone"; pullRequests?: boolean }) =>
    ({
      kind: "event",
      source: "github",
      event: "check.failed",
      filter: { repository, ...filter },
    }) satisfies EventTrigger
  const failed = (fields: Partial<GitHubEvent>) =>
    eventOf({ event: "check.failed", head: "1a2b3c4", ...fields })
  const checks = {
    main: failed({ branch: "main", defaultBranch: true }),
    release: failed({ branch: "release", defaultBranch: false }),
    pull: failed({ number: 1, fork: false }),
    fork: failed({ number: 2, fork: true }),
  }
  expect(await taken(check({}), checks)).toEqual(["main"])
  expect(await taken(check({ pullRequests: true }), checks)).toEqual(["pull"])
  expect(
    await taken(check({ pullRequests: true, from: "anyone" }), checks),
  ).toEqual(["pull", "fork"])
})

test("an automation that opens a pull request starts itself", async () => {
  const pulls = { own: pull(1, { mine: true }), other: pull(2) }
  expect(await taken(opened(), pulls)).toEqual(["other"])
  expect(await taken(opened({ from: "anyone" }), pulls)).toEqual(["other"])
  expect(await taken(opened({ mine: true }), pulls)).toEqual(["own", "other"])
})

test("a paused or deleted automation starts a run", async () => {
  for (const stop of [pauseAutomation, deleteAutomation]) {
    const { id, settled, report } = await setUp(opened())
    await stop(db, id)
    await report([pull(421)])
    expect([settled, await claims(id)]).toEqual([[], []])
  }
})

test("a late report hides that the sign-in has ended", async () => {
  const runner = `runner-${crypto.randomUUID()}`
  const store = (
    time: string,
    github: "ok" | "signed_out",
    repositories: Record<string, "ok" | "no_access">,
  ) =>
    storeGitHubStates(
      db,
      runner,
      { readAt: at(time).getTime(), github, repositories },
      at("10:00:00"),
    )
  await store("09:00:00", "ok", { "octo/shop": "no_access", "octo/docs": "ok" })
  // The clock of the runner is ahead.
  await store("23:00:00", "signed_out", { "octo/docs": "ok" })
  await store("09:30:00", "ok", { "octo/shop": "ok", "octo/docs": "no_access" })
  const states = () =>
    db.query(
      `SELECT g.state AS github, r.repository, r.state, r.read_at
       FROM runner_github g JOIN runner_github_repositories r USING (runner)
       WHERE runner = $1 ORDER BY r.repository`,
      [runner],
    )
  expect(await states()).toEqual([
    {
      github: "signed_out",
      repository: "octo/docs",
      state: "ok",
      read_at: at("10:00:00"),
    },
    {
      github: "signed_out",
      repository: "octo/shop",
      state: "ok",
      read_at: at("09:30:00"),
    },
  ])
})
