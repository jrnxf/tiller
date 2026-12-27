import {
  type GitHubEvent,
  gitHubEventKey,
  gitHubEventSchema,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"

import { subscribeAutomationChanges } from "../automations/changes"
import { takeEvents } from "../automations/door"
import { handleAutomationEvents } from "../automations/settle"
import { AUTOMATION_EVENTS_TASK } from "../db/automation-jobs"
import { repairAutomationJobs, runAutomationNow } from "../db/automation-runs"
import {
  getAutomation,
  makeAutomation,
  pauseAutomation,
  resumeAutomation,
  type NewAutomation,
} from "../db/automations"
import { moveMailboxIn, moveMailboxRows, readMailbox } from "../db/mailbox"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  AUTOMATION_EXPIRE_TASK,
  handleAutomation,
  handleAutomationExpire,
  type AutomationDeps,
} from "./automation"
import { startTriggers } from "./queue"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type {
  AutomationTrigger,
  EventTrigger,
} from "@jrnxf/tiller/chat/protocol"

import type { AutomationLimits } from "../automations/limits"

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

const HOURLY = "0 * * * *"
const DAILY = "0 9 * * *"

function cron(rule: string): AutomationTrigger {
  return { kind: "time", rule: { type: "cron", cron: rule, timeZone: "UTC" } }
}

const at = (time: string) => new Date(`2027-01-${time}Z`)

const opened: EventTrigger = {
  kind: "event",
  source: "github",
  event: "pull_request.opened",
  filter: { repository: "octo/shop" },
}

/** A pull request of a person with write access that opened at `time`. */
function pull(number: number, time: string): GitHubEvent {
  const event = {
    event: "pull_request.opened" as const,
    at: at(time).getTime(),
    repository: "octo/shop",
    number,
    login: "octocat",
    link: `https://github.com/octo/shop/pull/${number}`,
    private: false,
    writer: true,
    mine: false,
  }
  return gitHubEventSchema.parse({ ...event, key: gitHubEventKey(event) })
}

type Row = {
  by: string
  outcome: string | null
  reason: string | null
  count: number
  due_at: Date
  due_to: Date | null
}

/**
 * An automation of a runner of its own, with a queue that runs on a test
 * clock. The act puts one command in the mailbox, as the run does.
 */
async function setUp(
  trigger: AutomationTrigger,
  made: string,
  options: {
    dailyCap?: number
    limits?: AutomationLimits
    deps?: Partial<AutomationDeps>
    /** A reminder with the act of the service, not a run. */
    reminder?: "with a thread" | "with no thread"
  } = {},
) {
  const runner = `runner-${crypto.randomUUID()}`
  await db.query(
    `INSERT INTO hub_runners (id, name, version, heard_at)
     VALUES ($1, 'Work Mac', 1, $2)`,
    [runner, at(made)],
  )
  const thread = crypto.randomUUID()
  const reminder: NewAutomation = {
    kind: "reminder",
    name: "Stand up",
    prompt: "Read the plan of the day.",
    trigger,
    madeBy: { kind: "page" },
    line: options.reminder === "with a thread" ? { thread, runner } : null,
    ...(trigger.kind === "event" && { runner }),
  }
  const run: NewAutomation = {
    kind: "run",
    name: "Check the deploy",
    prompt: "Check that the last deploy is healthy.",
    trigger,
    madeBy: { kind: "page" },
    runner,
    place: { folder: "/home/user/shop" },
    provider: "claude",
    model: "sonnet",
    permissionMode: "default",
    dailyCap: options.dailyCap,
  }
  const input = options.reminder === undefined ? run : reminder
  const { id } = await makeAutomation(db, input, {
    now: at(made),
    limits: options.limits,
  })
  const pushes: string[] = []
  const urls: string[] = []
  /** The events of each act. */
  const acts: (number | undefined)[][] = []
  let now = at(made)
  const deps: AutomationDeps = {
    db,
    ...(options.reminder === undefined && {
      act: async (tx, { run: command, events }) => {
        acts.push(events?.list.map((event) => event.number) ?? [])
        const made = crypto.randomUUID()
        await moveMailboxIn(tx, {
          type: "store",
          command: { type: "turn.retry", id: command, thread: made },
          runner,
          at: now.getTime(),
        })
        return { kind: "sent", command, thread: made }
      },
    }),
    channel: {
      name: "test",
      send: async (push) => {
        pushes.push(push.body)
        urls.push(push.url)
      },
    },
    log: () => undefined,
    now: () => now,
    ...options.deps,
  }

  /**
   * Runs each job that is due by `time`, as the queue does. With `stop`, the
   * service stops before the queue ends the job: the job is there again.
   */
  async function tick(
    time: string,
    {
      stop = false,
      ...change
    }: Partial<AutomationDeps> & { stop?: boolean } = {},
  ): Promise<void> {
    now = at(time)
    const jobs = await db.query<{
      id: string
      task: string
      payload: unknown
    }>(
      `UPDATE graphile_worker._private_jobs AS job
       SET locked_at = now(), attempts = attempts + 1
       FROM graphile_worker._private_tasks AS task
       WHERE task.id = job.task_id AND job.payload->>'id' = $1
         AND job.run_at <= $2 AND job.attempts < job.max_attempts
       RETURNING job.id, task.identifier AS task, job.payload, job.run_at`,
      [id, now],
    )
    for (const job of jobs) {
      const handle =
        {
          [AUTOMATION_EXPIRE_TASK]: handleAutomationExpire,
          [AUTOMATION_EVENTS_TASK]: handleAutomationEvents,
        }[job.task] ?? handleAutomation
      let failed = false
      await handle({ ...deps, ...change }, job.payload).catch(
        (error: unknown) => {
          // Only a test that replaces the act expects a failure.
          if (change.act === undefined) throw error
          failed = true
        },
      )
      await db.query(
        stop || failed
          ? "UPDATE graphile_worker._private_jobs SET locked_at = NULL WHERE id = $1"
          : "DELETE FROM graphile_worker._private_jobs WHERE id = $1",
        [job.id],
      )
    }
  }

  return {
    id,
    thread,
    pushes,
    urls,
    acts,
    tick,
    /** The settle of the events, beside the one of the queue. */
    settle: (time: string) =>
      handleAutomationEvents({ ...deps, now: () => at(time) }, { id }),
    /** The runner tells of events. */
    report: (time: string, ...events: GitHubEvent[]) =>
      takeEvents({ db }, { source: "runner", runner, events, now: at(time) }),
    /** The rows that hold events, oldest first, each with its pulls. */
    async held() {
      const rows = await db.query<{ row: string }>(
        `SELECT concat_ws(' ', coalesce(outcome, 'open'), reason,
           CASE WHEN catch_up THEN 'catch-up' END, events || ':',
           (SELECT string_agg(event->>'number', ',' ORDER BY at, key)
            FROM automation_events WHERE run = r.id)) AS row
         FROM automation_runs r
         WHERE automation_id = $1 AND events IS NOT NULL ORDER BY due_at`,
        [id],
      )
      return rows.map(({ row }) => row)
    },
    commands: () => readMailbox(db, runner),
    /** The runner takes each command that waits. */
    async take() {
      for (const { command } of await readMailbox(db, runner)) {
        await moveMailboxRows(db, {
          type: "receipt",
          receipt: { command: command.id, state: "accepted" },
        })
      }
    },
    /** Each run that is open ends. */
    async end() {
      await db.query(
        `UPDATE automation_runs SET outcome = 'ran'
         WHERE automation_id = $1 AND outcome IS NULL`,
        [id],
      )
    },
    /** The history, oldest first: who, what, how many, from and to. */
    async history() {
      const rows = await db.query<Row>(
        `SELECT by, outcome, reason, count, due_at, due_to
         FROM automation_runs WHERE automation_id = $1 ORDER BY due_at`,
        [id],
      )
      return rows.map((row) => {
        const time = (date: Date) => date.toISOString().slice(8, 16)
        return [
          row.by,
          row.outcome ?? "open",
          row.reason ?? "",
          row.count,
          time(row.due_at),
          time(row.due_to ?? row.due_at),
        ].join(" ")
      })
    },
  }
}

test("a stop of a day starts one run for each missed time", async () => {
  const hourly = await setUp(cron(HOURLY), "11T08:30:00")
  await hourly.tick("12T09:30:00")
  expect(await hourly.commands()).toHaveLength(1)
  expect(await hourly.history()).toEqual([
    "trigger missed hub_away 24 11T09:00 12T08:00",
    "trigger open  1 12T09:00 12T09:00",
  ])

  // Its last due time is over 12h ago, so nothing starts, and the owner hears.
  const daily = await setUp(cron(DAILY), "11T08:30:00")
  await daily.tick("11T23:30:00")
  expect(await daily.commands()).toEqual([])
  expect(await daily.history()).toEqual([
    "trigger missed hub_away 1 11T09:00 11T09:00",
  ])
  expect(daily.pushes).toHaveLength(1)
  await daily.tick("12T09:00:00")
  expect(await daily.commands()).toHaveLength(1)
})

test("a second run starts while the first still works", async () => {
  const automation = await setUp(cron(HOURLY), "11T08:30:00")
  await automation.tick("11T09:00:00")
  await automation.take()
  await automation.tick("11T10:00:00")
  await automation.tick("11T11:00:00")
  expect(await automation.commands()).toEqual([])
  await automation.end()
  await automation.tick("11T12:00:00")
  expect(await automation.commands()).toHaveLength(1)
  expect(await automation.history()).toEqual([
    "trigger ran  1 11T09:00 11T09:00",
    "trigger skipped still_working 2 11T10:00 11T11:00",
    "trigger open  1 11T12:00 11T12:00",
  ])
})

test("an automation fires twice after the service restarts during its fire", async () => {
  const automation = await setUp(cron(HOURLY), "11T08:30:00")
  // The service stops before the fire is stored: the fire comes again.
  await automation.tick("11T09:00:00", {
    act: () => Promise.reject(new Error("The service stops.")),
  })
  expect(await automation.history()).toEqual([])
  // The service stops after it: the fire is over.
  await automation.tick("11T09:01:00", { stop: true })
  await automation.take()
  await automation.end()
  await automation.tick("11T09:02:00")
  expect(await automation.history()).toEqual([
    "trigger ran  1 11T09:00 11T09:00",
  ])

  await runAutomationNow(db, automation.id, { now: at("11T09:10:00") })
  await automation.tick("11T09:10:00", { stop: true })
  await automation.take()
  await automation.end()
  await automation.tick("11T09:11:00")
  expect(await automation.commands()).toEqual([])

  // The clock of the queue is a moment ahead of the clock of the service.
  await handleAutomation(
    { db, log: () => undefined, now: () => at("11T09:59:58") },
    { id: automation.id },
  )
  expect(await getAutomation(db, automation.id)).toMatchObject({
    nextAt: at("11T11:00:00"),
  })
})

test("a command for a Mac that stays away waits for ever", async () => {
  const automation = await setUp(cron("0 9,10,11,20 * * *"), "11T08:30:00")
  for (const hour of ["09", "10", "11", "20"]) {
    await automation.tick(`11T${hour}:00:00`)
  }
  const waiting = await automation.commands()
  expect(waiting).toHaveLength(1)
  expect(automation.pushes).toEqual([])
  await automation.tick("11T21:00:00")
  expect(await automation.commands()).toEqual([])
  expect(automation.pushes).toEqual(["Missed. Work Mac was offline for 12h."])
  // The next due time tries again, and the Mac is away still.
  for (const hour of ["09", "10", "11", "20"]) {
    await automation.tick(`12T${hour}:00:00`)
  }
  expect(await automation.commands()).toHaveLength(1)
  await automation.tick("12T21:00:00")
  expect(await automation.history()).toEqual([
    "trigger missed runner_away 8 11T09:00 12T20:00",
  ])
  expect(automation.pushes).toHaveLength(2)
})

test("an event automation gets its runs of a day two times around midnight", async () => {
  const trigger: AutomationTrigger = {
    kind: "event",
    source: "github",
    event: "issue.opened",
    filter: { repository: "octo/shop" },
  }
  const automation = await setUp(trigger, "11T20:00:00", { dailyCap: 2 })
  for (const time of ["11T23:00:00", "11T23:30:00", "12T00:10:00"]) {
    await runAutomationNow(db, automation.id, { now: at(time) })
    await automation.tick(time)
    await automation.take()
    await automation.end()
  }
  await runAutomationNow(db, automation.id, { now: at("12T23:10:00") })
  await automation.tick("12T23:10:00")
  expect(await automation.history()).toEqual([
    "owner ran  1 11T23:00 11T23:00",
    "owner ran  1 11T23:30 11T23:30",
    "owner skipped daily_cap 1 12T00:10 12T00:10",
    "owner open  1 12T23:10 12T23:10",
  ])
})

test("run now does not count for the daily cap", async () => {
  const automation = await setUp(cron(HOURLY), "11T08:10:00", { dailyCap: 2 })
  for (const minute of ["20", "30"]) {
    await runAutomationNow(db, automation.id, { now: at(`11T08:${minute}:00`) })
    await automation.tick(`11T08:${minute}:00`)
    await automation.take()
    await automation.end()
  }
  await automation.tick("11T09:00:00")
  expect(await automation.commands()).toEqual([])
  // The next day has a new count, and the lower limit of the owner holds.
  await automation.tick("12T00:00:00")
  await automation.take()
  await automation.end()
  await automation.tick("12T01:00:00", {
    limits: async () => ({ minGapMs: 3_600_000, runsPerDay: 1, active: 20 }),
  })
  expect(await automation.history()).toEqual([
    "owner ran  1 11T08:20 11T08:20",
    "owner ran  1 11T08:30 11T08:30",
    "trigger skipped daily_cap 1 11T09:00 11T09:00",
    "trigger missed hub_away 14 11T10:00 11T23:00",
    "trigger ran  1 12T00:00 12T00:00",
    "trigger skipped daily_cap 1 12T01:00 12T01:00",
  ])
})

test("an automation that fired once fires again", async () => {
  const automation = await setUp(
    {
      kind: "time",
      rule: { type: "once", at: "2027-01-11T09:00", timeZone: "UTC" },
    },
    "11T08:30:00",
  )
  await automation.tick("11T09:00:00")
  await automation.take()
  await automation.end()
  expect(await getAutomation(db, automation.id)).toMatchObject({
    state: "ended",
    nextAt: null,
  })
  await automation.tick("12T09:00:00")
  expect(await automation.history()).toEqual([
    "trigger ran  1 11T09:00 11T09:00",
  ])
})

test("one run that cannot start stops the automation for good", async () => {
  const automation = await setUp(cron(HOURLY), "11T08:30:00")
  // The last try of the queue fails.
  await automation.tick("11T09:00:00", {
    act: () => Promise.reject(new Error("The disk is full.")),
    lastAttempt: true,
  })
  await automation.tick("11T10:00:00")
  // The runner refuses the command.
  const [held] = await automation.commands()
  await moveMailboxRows(db, {
    type: "receipt",
    receipt: {
      command: held?.command.id ?? "",
      state: "refused",
      reason: { code: "place_gone", message: "The folder is gone." },
    },
  })
  await automation.tick("11T11:00:00")
  // The command leaves the mailbox, and the run never starts.
  await automation.take()
  await automation.tick("11T12:00:00")
  // The service stops during the last try, so the job has no try left.
  await db.query(
    `UPDATE graphile_worker._private_jobs SET attempts = max_attempts
     WHERE payload->>'id' = $1`,
    [automation.id],
  )
  await repairAutomationJobs(db)
  await automation.tick("11T23:00:00")
  expect(await automation.history()).toEqual([
    "trigger failed fire_failed 1 11T09:00 11T09:00",
    "trigger failed place_gone 1 11T10:00 11T10:00",
    "trigger failed never_started 1 11T11:00 11T11:00",
    "trigger skipped still_working 1 11T12:00 11T12:00",
    "trigger missed hub_away 10 11T13:00 11T22:00",
    "trigger open  1 11T23:00 11T23:00",
  ])
})

test("an open page shows the old history after a fire", async () => {
  const automation = await setUp(cron(HOURLY), "11T08:30:00")
  let heard = 0
  const stop = subscribeAutomationChanges(() => {
    heard += 1
  })
  try {
    await automation.tick("11T09:00:00")
    expect(heard).toBe(1)
  } finally {
    stop()
  }
})

test("a fire that fails on each try hides behind a cap that the owner raised", async () => {
  const limits = { minGapMs: 15 * 60_000, runsPerDay: 96, active: 100 }
  const automation = await setUp(cron("*/15 * * * *"), "11T00:10:00", {
    dailyCap: 96,
    limits,
    deps: { limits: () => Promise.resolve(limits) },
  })
  await db.query(
    `INSERT INTO automation_runs
       (automation_id, slot_key, due_at, started_at, outcome, command)
     SELECT $1, 'before-' || n, '2027-01-11T00:01Z', '2027-01-11T00:01Z',
       'ran', gen_random_uuid()
     FROM generate_series(1, 24) AS n`,
    [automation.id],
  )
  await automation.tick("11T00:15:00", {
    act: () => Promise.reject(new Error("The disk is full.")),
    lastAttempt: true,
  })
  expect((await automation.history()).at(-1)).toBe(
    "trigger failed fire_failed 1 11T00:15 11T00:15",
  )
})

test("a reminder push waits for the Mac to wake", async () => {
  // No line of this Mac is open in this test.
  const kicked: string[] = []
  const reminder = await setUp(cron(DAILY), "11T08:30:00", {
    reminder: "with a thread",
    deps: { onMailboxChange: (_, thread) => kicked.push(thread) },
  })
  await reminder.tick("11T09:00:00")
  expect(reminder.pushes).toEqual(["Read the plan of the day."])
  expect(reminder.urls).toEqual([`/threads/${reminder.thread}`])
  expect(kicked).toEqual([reminder.thread])
  expect(await reminder.commands()).toMatchObject([
    {
      state: "waiting",
      command: {
        type: "reminder.post",
        thread: reminder.thread,
        text: "Read the plan of the day.",
        dueAt: at("11T09:00:00").getTime(),
        automation: { id: reminder.id, name: "Stand up" },
      },
    },
  ])

  // The push goes also when the store of the line fails in the database.
  await db.query(
    `CREATE FUNCTION no_store() RETURNS trigger LANGUAGE plpgsql
     AS $$ BEGIN RAISE EXCEPTION 'The store fails.'; END $$`,
  )
  await db.query(
    `CREATE TRIGGER no_store BEFORE INSERT ON mailbox_commands
     FOR EACH ROW EXECUTE FUNCTION no_store()`,
  )
  try {
    await reminder.tick("12T09:00:00")
  } finally {
    await db.query("DROP FUNCTION no_store CASCADE")
  }
  expect(await reminder.commands()).toHaveLength(1)
  expect(reminder.pushes).toHaveLength(2)

  const alone = await setUp(cron(DAILY), "11T08:30:00", {
    reminder: "with no thread",
  })
  await alone.tick("11T09:37:00")
  expect(alone.pushes).toEqual(["Read the plan of the day. (late by 37m)"])
  expect(alone.urls).toEqual([`/automations/${alone.id}`])
  expect(await alone.commands()).toEqual([])
})

test("a reminder command is taken back after 12h", async () => {
  const reminder = await setUp(cron(DAILY), "11T08:30:00", {
    reminder: "with a thread",
  })
  await reminder.tick("11T09:00:00")
  await reminder.tick("11T22:30:00")
  const [waiting] = await reminder.commands()
  expect(waiting?.state).toBe("waiting")
  const taken = await moveMailboxRows(db, {
    type: "take_back",
    command: waiting?.command.id ?? "",
  })
  expect(taken.kind).toBe("refused")
  // The next fire leaves it there too, and the history has no missed row.
  await reminder.tick("12T09:00:00")
  expect(await reminder.commands()).toHaveLength(2)
  expect(await reminder.history()).toEqual([
    "trigger ran  1 11T09:00 11T09:00",
    "trigger ran  1 12T09:00 12T09:00",
  ])
})

test("a night of sleep starts one run for each event", async () => {
  const automation = await setUp(opened, "09T08:00:00")
  // One event is of two days ago.
  await automation.report(
    "11T07:00:00",
    pull(1, "09T09:00:00"),
    pull(2, "10T22:00:00"),
    pull(3, "11T06:00:00"),
    pull(4, "11T06:59:30"),
  )
  await automation.tick("11T07:00:00")
  expect(await automation.commands()).toHaveLength(1)
  expect(automation.acts).toEqual([[2, 3, 4]])
  expect(await automation.held()).toEqual([
    "missed runner_away 1: 1",
    "open catch-up 3: 2,3,4",
  ])
  expect(automation.pushes).toEqual([
    "Missed. #1 opened by octocat. The Mac was away.",
  ])
})

test("reports and settles at one time start two runs or lose an event", async () => {
  const automation = await setUp(opened, "11T08:00:00")
  const numbers = Array.from({ length: 12 }, (_, index) => index + 1)
  await Promise.all(
    numbers.flatMap((number) => [
      automation.report("11T09:00:00", pull(number, "11T08:59:00")),
      automation.settle("11T09:00:00"),
    ]),
  )
  await automation.tick("11T09:00:00")
  expect(await automation.commands()).toHaveLength(1)
  await automation.take()
  await automation.end()
  await automation.report("11T09:01:00", pull(13, "11T09:00:30"))
  await automation.tick("11T09:01:00")
  expect(await automation.commands()).toHaveLength(1)
  // Each event is in one run, and only two runs hold them all.
  expect(automation.acts).toHaveLength(2)
  expect(automation.acts.flat().toSorted((a = 0, b = 0) => a - b)).toEqual([
    ...numbers,
    13,
  ])
})

test("ten events over the daily cap fill the history with ten rows", async () => {
  const automation = await setUp(opened, "11T08:00:00", { dailyCap: 1 })
  await automation.report("11T09:00:00", pull(1, "11T08:59:00"))
  await automation.tick("11T09:00:00")
  await automation.take()
  await automation.end()
  const ten = Array.from({ length: 10 }, (_, n) => pull(n + 2, "11T09:30:00"))
  await automation.report("11T09:31:00", ...ten.slice(0, 7))
  await automation.tick("11T09:31:00")
  await automation.report("11T09:32:00", ...ten.slice(7))
  await automation.tick("11T09:32:00")
  expect(automation.acts).toEqual([[1]])
  expect(await automation.held()).toEqual([
    "ran 1: 1",
    "skipped daily_cap 10: 10,11,2,3,4,5,6,7,8,9",
  ])
  // A day after that run, the next event starts one.
  await automation.report("12T09:01:00", pull(12, "12T09:00:30"))
  await automation.tick("12T09:01:00")
  expect(automation.acts).toEqual([[1], [12]])
})

// Bug: ten pull requests open during a run that stays open for a night. Each
// of them gets too old by itself, and the phone rings ten times.
test("each event behind a run of a night sends a push of its own", async () => {
  const automation = await setUp(opened, "11T08:00:00")
  await automation.report("11T10:00:00", pull(1, "11T10:00:00"))
  await automation.tick("11T10:00:00")
  await automation.take()
  // Older than the run, so the run is still open when they get too old.
  const waiting = ["10", "15", "20"].map((minute) =>
    pull(Number(minute), `11T09:${minute}:00`),
  )
  await automation.report("11T10:01:00", ...waiting)
  await automation.tick("11T10:01:00")
  for (const minute of ["10", "15", "20"]) {
    await automation.tick(`11T21:${minute}:00`)
  }
  expect(await automation.held()).toEqual([
    "missed still_working 3: 10,15,20",
    "open 1: 1",
  ])
  expect(automation.pushes).toHaveLength(1)
})

test("the events of a command that its Mac never took are lost", async () => {
  const automation = await setUp(opened, "11T08:00:00")
  await automation.report(
    "11T09:00:00",
    pull(1, "11T08:58:00"),
    pull(2, "11T08:59:00"),
  )
  await automation.tick("11T09:00:00")
  await automation.report("11T11:00:00", pull(3, "11T10:59:00"))
  await automation.tick("11T11:00:00")
  await automation.tick("11T21:00:00")
  // The one that came later gets a run of its own at once.
  await automation.tick("11T21:00:01")
  expect(await automation.held()).toEqual([
    "missed runner_away 2: 1,2",
    "open 1: 3",
  ])
  expect(await automation.commands()).toHaveLength(1)
  expect(automation.pushes).toEqual(["Missed. Work Mac was offline for 13h."])
})

test("an automation starts for an event from before its pause ended", async () => {
  const automation = await setUp(opened, "11T08:00:00")
  await automation.report("11T09:00:00", pull(1, "11T08:59:00"))
  await automation.tick("11T09:00:00")
  await automation.take()
  // It waits for the run, and the owner pauses and resumes before the end.
  await automation.report("11T09:10:00", pull(2, "11T09:09:00"))
  await pauseAutomation(db, automation.id, { now: at("11T09:20:00") })
  await resumeAutomation(db, automation.id, { now: at("11T09:40:00") })
  await automation.end()
  await automation.tick("11T09:40:00")
  // The Mac was away during the pause, so it tells of an event of it.
  await automation.report(
    "11T09:50:00",
    pull(3, "11T09:30:00"),
    pull(4, "11T09:49:00"),
  )
  await automation.tick("11T09:50:00")
  expect(automation.acts).toEqual([[1], [4]])
  expect(await automation.held()).toEqual([
    "ran 1: 1",
    "skipped changed 1: 2",
    "open 1: 4",
  ])
})

test("a settle that fails on each try leaves its events for ever", async () => {
  const automation = await setUp(opened, "11T08:00:00")
  await automation.report("11T09:00:00", pull(1, "11T08:59:00"))
  const act = () => Promise.reject(new Error("The disk is full."))
  await automation.tick("11T09:00:00", { act })
  expect(await automation.held()).toEqual([])
  // The service stops during the last try, so the job has no try left.
  await db.query(
    `UPDATE graphile_worker._private_jobs SET attempts = max_attempts
     WHERE payload->>'id' = $1`,
    [automation.id],
  )
  await repairAutomationJobs(db)
  await automation.tick("11T09:05:00")
  expect(automation.acts).toEqual([[1]])
  await automation.take()
  await automation.end()
  // The last try writes the failure, and the next event starts a run.
  await automation.report("11T09:10:00", pull(2, "11T09:09:00"))
  await automation.tick("11T09:10:00", { act, lastAttempt: true })
  await automation.report("11T09:20:00", pull(3, "11T09:19:00"))
  await automation.tick("11T09:20:00")
  expect(await automation.held()).toEqual([
    "ran 1: 1",
    "failed fire_failed 1: 2",
    "open 1: 3",
  ])
})

test("a reminder on an event does not say what happened", async () => {
  const reminder = await setUp(opened, "11T08:00:00", {
    reminder: "with a thread",
  })
  await reminder.report("11T09:00:00", pull(421, "11T08:59:00"))
  await reminder.tick("11T09:00:00")
  await reminder.report(
    "11T10:00:00",
    ...[1, 2, 3, 4, 5].map((number) => pull(number, "11T09:59:00")),
  )
  await reminder.tick("11T10:00:00")
  const text = "Read the plan of the day."
  expect(reminder.pushes).toEqual([
    `${text}\n#421 opened by octocat`,
    `${text}\n5 events: #1, #2, #3 and 2 more opened`,
  ])
  expect(await reminder.commands()).toMatchObject([
    { command: { text: reminder.pushes[0] } },
    { command: { text: reminder.pushes[1] } },
  ])
  // With no thread, only the push goes out.
  const alone = await setUp(opened, "11T08:00:00", {
    reminder: "with no thread",
  })
  await alone.report("11T09:00:00", pull(7, "11T08:59:00"))
  await alone.tick("11T09:00:00")
  expect(alone.pushes).toEqual([`${text}\n#7 opened by octocat`])
})

test("a service with no agents does not fire an automation", async () => {
  // A database of its own: the queue runs each job that is due.
  const databaseUrl = await postgres.createDatabase()
  await migrate(databaseUrl)
  await runMigrations({ connectionString: databaseUrl })
  const own = createDb(databaseUrl)
  try {
    // An hourly automation from 90m ago has a due time in the past.
    const made = new Date(Date.now() - 90 * 60_000)
    const runner = "runner-1"
    await own.query(
      `INSERT INTO hub_runners (id, name, version, heard_at)
       VALUES ($1, 'Work Mac', 1, $2)`,
      [runner, made],
    )
    const input: NewAutomation = {
      kind: "run",
      name: "Check the deploy",
      prompt: "Check that the last deploy is healthy.",
      trigger: cron(HOURLY),
      madeBy: { kind: "page" },
      runner,
      place: { folder: "/home/user/shop" },
      provider: "claude",
      model: "sonnet",
      permissionMode: "default",
    }
    await makeAutomation(own, input, { now: made })
    const triggers = await startTriggers({
      databaseUrl,
      db: own,
      pollIntervalMs: 100,
      log: () => undefined,
    })
    try {
      const deadline = Date.now() + 20_000
      let commands = await readMailbox(own, runner)
      while (commands.length === 0 && Date.now() < deadline) {
        await Bun.sleep(50)
        commands = await readMailbox(own, runner)
      }
      expect(commands).not.toEqual([])
    } finally {
      await triggers.stop()
    }
  } finally {
    await own.close()
  }
}, 30_000)
