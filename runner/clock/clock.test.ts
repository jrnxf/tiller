// The clock of the automations, with the real core and store of a runner, a
// fake driver and a clock that the test sets. No test waits for a due time.
import { gitHubEventKey } from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startRunner, type Runner } from "../core/core"
import { makeFakeDriver, stoppedResult, type FakeStep } from "../drivers/fake"
import { openStore, type Store } from "../store/store"
import {
  startClock,
  type AutomationNews,
  type Clock,
  type Taken,
} from "./clock"

import type {
  AutomationCreate,
  AutomationTrigger,
  GitHubEvent,
} from "@jrnxf/tiller/chat/protocol"

import type { ApprovalAsk } from "../queue/types"
import type { ClockAnswer } from "./clock"

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

async function waitFor(check: () => boolean | Promise<boolean>, what: string) {
  const deadline = Date.now() + 10_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(2)
  }
}

const approval: ApprovalAsk = {
  step: null,
  toolName: "Bash",
  toolUseId: "tool-1",
  input: {},
  reason: null,
  question: "Run the tests?",
  effect: "Runs a command.",
  fields: [],
  body: null,
  calls: 1,
}

const cron = (rule: string, timeZone = "UTC"): AutomationTrigger => ({
  kind: "time",
  rule: { type: "cron", cron: rule, timeZone },
})

function valueOf<T>(answer: ClockAnswer<T>): T {
  if (!answer.ok) throw new Error(answer.message)
  return answer.value
}

/** One data folder. `start` opens a runner on it, at the time `at`. */
function setUp(at: string) {
  const folder = mkdtempSync(join(tmpdir(), "clock-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  let time = Date.parse(at)
  let runner: Runner | null = null
  const h = {
    /** What each turn does before it ends well. */
    steps: [] as FakeStep[],
    /** The first message of each turn that started. */
    turns: [] as string[],
    news: [] as AutomationNews[],
    /** What the listener of the news does after it noted them. */
    takes: (() => {}) as (news: AutomationNews) => Taken | Promise<Taken>,
    set: (to: string) => {
      time = Date.parse(to)
    },
    /** Sets the time, and does the tick that the timer would do. */
    tick(to: string) {
      h.set(to)
      h.clock().tick()
    },
    clock(): Clock {
      if (runner === null) throw new Error("No runner.")
      return runner.clock
    },
    runner(): Runner {
      if (runner === null) throw new Error("No runner.")
      return runner
    },
    async start() {
      runner = startRunner({
        folder,
        now: () => time,
        keepAwake: { setTurns() {}, stop() {} },
        makeDriver: ({ sink }) =>
          makeFakeDriver({
            sink,
            script({ text }) {
              h.turns.push(text)
              return {
                steps: h.steps,
                result: {
                  ...stoppedResult,
                  status: "success",
                  subtype: "success",
                },
              }
            },
          }),
      })
      runner.clock.onNews((news) => {
        h.news.push(news)
        return h.takes(news)
      })
      await runner.ready
    },
    async stop() {
      await runner?.stop()
      runner = null
    },
    /** Opens the store of a stopped runner. */
    async withStore(does: (store: Store) => void | Promise<void>) {
      const store = openStore({ folder, now: () => time })
      try {
        await does(store)
      } finally {
        store.close()
      }
    },
    /**
     * A clock whose runner stops before the core gets a command: the row of
     * the run is in the store, and nothing started.
     */
    deafClock: (store: Store) =>
      startClock({
        store,
        runner: store.runnerId(),
        now: () => time,
        core: {
          ready: Promise.resolve(),
          command: () => new Promise(() => {}),
          watch: () => () => {},
        },
      }),
    async make(
      trigger: AutomationTrigger,
      more: Partial<Extract<AutomationCreate, { kind: "run" }>> = {},
    ) {
      const made = await h.clock().api.create({
        kind: "run",
        name: "Morning report",
        prompt: "Report.",
        madeBy: { kind: "page" },
        runner: h.runner().id,
        provider: "claude",
        model: "claude-haiku-5-5",
        trigger,
        ...more,
      })
      return valueOf(made).id
    },
    /** Starts a thread with one turn, and waits for its end. */
    async thread() {
      const id = crypto.randomUUID()
      await h.runner().command({
        type: "thread.create",
        id: crypto.randomUUID(),
        thread: id,
        runner: h.runner().id,
        place: {},
        provider: "claude",
        model: "claude-haiku-5-5",
        message: { id: crypto.randomUUID(), text: "Hello." },
      })
      await waitFor(
        () => h.runner().thread(id)?.state === "idle",
        "the turn ends",
      )
      return id
    },
    /** A reminder each day at 9, with a line in the thread when it has one. */
    async remind(thread?: string, trigger = cron("0 9 * * *")) {
      const made = await h.clock().api.create({
        kind: "reminder",
        name: "Deploy",
        prompt: "Check the deploy.",
        madeBy: { kind: "page" },
        trigger,
        ...(thread === undefined
          ? {}
          : { line: { thread, runner: h.runner().id } }),
      })
      return valueOf(made).id
    },
    /** The lines of reminders in a thread. */
    lines: (thread: string) =>
      (h.runner().log(thread) ?? []).filter(
        ({ event }) => event.type === "reminder",
      ),
    /** The history, the oldest first. */
    async history(id: string) {
      return valueOf(await h.clock().api.history(id)).runs.toReversed()
    },
    /** Each row as its outcome and its count of due times. */
    async rows(id: string) {
      const runs = await h.history(id)
      return runs.map((run) => `${run.outcome ?? "works"} ${run.count}`)
    },
    /** Waits until no run goes on. */
    settled: (id: string) =>
      waitFor(async () => {
        const runs = await h.history(id)
        return runs.every(({ endedAt, thread }) => !thread || endedAt !== null)
      }, "each run ends"),
  }
  cleanups.push(h.stop)
  return h
}

// "My morning report ran two times after a restart."
test("a restart between the row of a run and its start gives one run", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const id = await h.make(cron("0 9 * * *"))
  await h.stop()

  // The runner stops after the commit of the row, before the start.
  h.set("2026-12-01T09:00:10Z")
  let sends: ReturnType<Store["automationRuns"]["allOpen"]>[number]["sends"] =
    null
  await h.withStore(async (store) => {
    const clock = h.deafClock(store)
    await waitFor(() => store.automationRuns.allOpen().length === 1, "the row")
    clock.stop()
    sends = store.automationRuns.allOpen()[0]?.sends ?? null
  })
  expect(sends).not.toBeNull()

  await h.start()
  await waitFor(() => h.turns.length === 1, "the run starts")
  await h.settled(id)
  h.clock().tick()
  const [run] = await h.history(id)
  await h.stop()

  // The runner stops after the start, before the row says so.
  await h.withStore((store) => {
    store.automationRuns.set(run?.id ?? "", {
      sends,
      outcome: null,
      endedAt: null,
      startedAt: null,
      turn: null,
    })
  })
  await h.start()
  h.tick("2026-12-01T09:02:00Z")
  await h.settled(id)
  expect(await h.rows(id)).toEqual(["ran 1"])
  expect(h.turns).toHaveLength(1)
})

// "My Mac slept for a night and started 8 runs."
test("the due times of a sleep fold into one run", async () => {
  const h = setUp("2026-12-01T22:30:00Z")
  await h.start()
  const id = await h.make(cron("0 * * * *"))
  h.tick("2026-12-02T07:10:00Z")
  await h.settled(id)
  h.tick("2026-12-02T07:11:00Z")
  expect(await h.rows(id)).toEqual(["missed 8", "ran 1"])
  expect(h.turns).toHaveLength(1)
})

// "I paused an automation while my Mac was off and it ran in the morning."
// The phone keeps the write and sends it again when no answer came.
test("a write of a phone that comes again has one effect, also after a restart", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const id = await h.make(cron("0 9 * * *"))
  const pause = crypto.randomUUID()
  valueOf(await h.clock().api.act(id, "pause", pause))
  await h.stop()
  await h.start()
  h.tick("2026-12-02T09:00:30Z")
  expect(h.turns).toEqual([])

  // The owner turns it on at the machine, and then the pause comes again.
  valueOf(await h.clock().api.act(id, "resume"))
  const again = valueOf(await h.clock().api.act(id, "pause", pause))
  expect(again).toMatchObject({ id, state: "active" })

  const made = {
    kind: "run",
    name: "From the phone",
    prompt: "Report.",
    madeBy: { kind: "page" },
    runner: h.runner().id,
    provider: "claude",
    model: "claude-haiku-5-5",
    trigger: cron("0 9 * * *"),
  } as const
  const create = crypto.randomUUID()
  const first = valueOf(await h.clock().api.create(made, create))
  valueOf(await h.clock().api.remove(first.id))
  const second = valueOf(await h.clock().api.create(made, create))
  expect(second.id).toBe(first.id)
  expect(valueOf(await h.clock().api.list())).toHaveLength(1)
})

// "A run from yesterday started this evening."
test("a due time more than 12h late starts nothing, and tells the owner once", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const id = await h.make(cron("0 9 * * *"))
  await h.stop()
  h.set("2026-12-01T21:30:00Z")
  await h.start()
  h.clock().tick()
  expect(await h.rows(id)).toEqual(["missed 1"])
  expect(h.turns).toEqual([])
  expect(h.news.map(({ kind }) => kind)).toEqual(["missed"])
  h.tick("2026-12-02T09:00:00Z")
  await h.settled(id)
  expect(await h.rows(id)).toEqual(["missed 1", "ran 1"])
})

// "My Mac crashed at 9, and the morning report started at 22:30."
test("a run whose start a crash cut is missed after 12h, for a due time and for an event", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const daily = await h.make(cron("0 9 * * *"))
  const issues = await h.make(onIssue, { name: "Issues" })
  await h.stop()
  h.set("2026-12-01T09:00:10Z")
  await h.withStore(async (store) => {
    const clock = h.deafClock(store)
    clock.take("example/app", [opened(1, "2026-12-01T09:00:00Z")])
    await waitFor(() => store.automationRuns.allOpen().length === 2, "the rows")
    clock.stop()
  })
  h.set("2026-12-01T22:30:00Z")
  await h.start()
  await h.settled(daily)
  await h.settled(issues)
  expect(await h.rows(daily)).toEqual(["missed 1"])
  expect(await h.rows(issues)).toEqual(["missed 1"])
  expect(h.turns).toEqual([])
})

// "An automation started again while its last run waited for my approval."
test("no run starts while the last one waits on the owner", async () => {
  const h = setUp("2026-12-01T08:30:00Z")
  h.steps = [{ kind: "approval", request: approval }]
  await h.start()
  const id = await h.make(cron("0 * * * *"))
  h.tick("2026-12-01T09:00:00Z")
  await waitFor(
    async () => (await h.rows(id))[0] === "waits 1",
    "the run waits on the owner",
  )
  h.tick("2026-12-01T10:00:00Z")
  h.tick("2026-12-01T11:00:00Z")
  expect(await h.rows(id)).toEqual(["waits 1", "skipped 2"])
  expect(h.turns).toHaveLength(1)
  expect(h.news.map(({ kind }) => kind)).toEqual(["asks"])
  // A day later the owner hears of it again.
  h.tick("2026-12-02T09:30:00Z")
  expect(h.news.at(-1)).toMatchObject({ kind: "asks", again: true })

  const [run] = await h.history(id)
  const thread = run?.thread ?? ""
  const asked = h
    .runner()
    .log(thread)
    ?.find(({ event }) => event.type === "approval")
  await h.runner().command({
    type: "approval.answer",
    id: crypto.randomUUID(),
    thread,
    approval: String(asked?.event.id),
    answer: "approve",
  })
  await h.settled(id)
  h.steps = []
  h.tick("2026-12-02T10:00:00Z")
  await h.settled(id)
  expect((await h.rows(id)).at(-1)).toBe("ran 1")
})

// "My 02:30 job ran twice, or not at all, on the day the clocks changed."
test.each([
  ["spring", "2027-03-13T12:00:00Z", ["03-14T07:00", "03-15T06:30"]],
  ["autumn", "2027-11-06T12:00:00Z", ["11-07T05:30", "11-08T06:30"]],
])("a daily rule runs once a day over the %s change", async (_, from, due) => {
  const h = setUp(from)
  await h.start()
  // 02:30 is not there in spring, so it runs at 03:00. 01:30 comes twice in
  // autumn, and runs at the first one.
  const isSpring = from.includes("-03-")
  const id = await h.make(
    cron(isSpring ? "30 2 * * *" : "30 1 * * *", "America/New_York"),
  )
  const start = Date.parse(from)
  // Each half hour of two days.
  for (let half = 1; half <= 96; half += 1) {
    h.tick(new Date(start + half * 30 * 60_000).toISOString())
    await h.settled(id)
  }
  const times = (await h.history(id)).map(({ dueAt }) =>
    new Date(dueAt).toISOString().slice(5, 16),
  )
  expect(times).toEqual(due)
})

// "The clock of my Mac was wrong for an hour, and my report came twice."
test("a clock that steps back fires no due time again, and one that was ahead loses none", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const id = await h.make(cron("0 9 * * *"))
  h.tick("2026-12-01T09:00:00Z")
  await h.settled(id)
  h.tick("2026-12-01T08:30:00Z")
  h.tick("2026-12-01T09:00:00Z")
  await h.settled(id)
  expect(await h.rows(id)).toEqual(["ran 1"])
  h.tick("2026-12-02T09:00:00Z")
  await h.settled(id)
  expect(await h.rows(id)).toEqual(["ran 1", "ran 1"])

  // Made while the clock was a week ahead: its first due time is then too.
  h.tick("2026-12-08T10:00:00Z")
  await h.settled(id)
  const ahead = await h.make(cron("0 10 * * *"), { name: "Ahead" })
  h.tick("2026-12-03T08:00:00Z")
  h.tick("2026-12-03T10:00:00Z")
  await h.settled(ahead)
  expect(await h.rows(ahead)).toEqual(["ran 1"])
  // A push that waits for the owner drops when the last change is after the
  // fire.
  const history = await h.clock().api.history(ahead)
  const run = history.ok ? history.value.runs[0]?.id : undefined
  expect(h.clock().reminded(run ?? "")).not.toBeNull()
})

// "My clock was wrong for a minute, and my report did not come for a week."
test("one tick of a clock that is ahead takes no later run away", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const daily = await h.make(cron("0 9 * * *"))
  const once = await h.make(
    {
      kind: "time",
      rule: { type: "once", at: "2026-12-03T10:00", timeZone: "UTC" },
    },
    { name: "Once" },
  )
  const issues = await h.make(onIssue, { name: "Issues", dailyCap: 1 })
  h.set("2026-12-08T10:00:00Z")
  h.clock().take("example/app", [opened(1, "2026-12-08T09:59:00Z")])
  h.clock().tick()
  await h.settled(daily)
  await h.settled(issues)
  expect(await h.rows(daily)).toEqual(["missed 7", "ran 1"])
  expect(await h.rows(once)).toEqual(["missed 1"])

  // The clock is right again, after the first of the seven due times.
  h.tick("2026-12-01T09:30:00Z")
  expect(await h.rows(daily)).toEqual(["missed 1", "ran 1"])
  expect(await h.rows(once)).toEqual([])
  h.clock().take("example/app", [opened(2, "2026-12-01T09:29:00Z")])
  await h.settled(issues)
  expect(await h.rows(issues)).toEqual(["ran 1", "ran 1"])
  for (const day of ["02", "03", "04"]) {
    h.tick(`2026-12-${day}T09:00:00Z`)
    await h.settled(daily)
    h.tick(`2026-12-${day}T10:00:00Z`)
    await h.settled(once)
  }
  expect(await h.rows(daily)).toEqual([
    "missed 1",
    "ran 1",
    "ran 1",
    "ran 1",
    "ran 1",
  ])
  expect(await h.rows(once)).toEqual(["ran 1"])
})

// "My clock was an hour ahead when I made it. It started nothing, and I got a
// push each minute."
test("an automation from a clock that was ahead takes its events, and tells once", async () => {
  const h = setUp("2026-12-01T11:00:00Z")
  await h.start()
  const id = await h.make(onIssue)
  h.tick("2026-12-01T11:05:00Z")

  // The clock is right again: it is 5m after the save. A read of GitHub comes
  // before the next tick.
  h.set("2026-12-01T10:05:20Z")
  const { taken } = h
    .clock()
    .take("example/app", [
      opened(1, "2026-11-30T10:00:00Z"),
      opened(2, "2026-12-01T10:03:00Z"),
    ])
  expect(taken).toHaveLength(2)
  await h.settled(id)
  expect(await h.rows(id)).toEqual(["ran 1"])

  for (const minute of ["06", "07", "08"]) {
    h.tick(`2026-12-01T10:${minute}:00Z`)
    h.clock().read({
      github: "signed_out",
      machine: "Work Mac",
      repository: {
        name: "example/app",
        state: "no_access",
        at: new Date(`2026-12-01T10:${minute}:00Z`),
      },
    })
  }
  expect(h.news.map(({ push }) => push.title)).toEqual([
    "No GitHub events on Work Mac",
    "No GitHub events from example/app",
  ])
})

const opened = (number: number, at: string): GitHubEvent => {
  const event = {
    event: "issue.opened" as const,
    at: Date.parse(at),
    repository: "example/app",
    number,
    title: "A bug",
    login: "octocat",
    link: `https://github.com/example/app/issues/${number}`,
    private: false,
    writer: true,
    mine: false,
  }
  return { ...event, key: gitHubEventKey(event) }
}

const onIssue: AutomationTrigger = {
  kind: "event",
  source: "github",
  event: "issue.opened",
  filter: { repository: "example/app" },
}

// "One issue started two runs", and "an issue that came during a run was lost".
test("an event starts one run, and events during a run start one together after it", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  h.steps = [{ kind: "approval", request: approval }]
  await h.start()
  const id = await h.make(onIssue)
  h.set("2026-12-01T08:05:00Z")
  const first = opened(1, "2026-12-01T08:04:00Z")
  expect(h.clock().take("example/app", [first]).taken).toEqual([first.key])
  h.clock().take("example/app", [first])
  await waitFor(
    async () => (await h.rows(id))[0] === "waits 1",
    "the run waits on the owner",
  )
  h.clock().take("example/app", [
    opened(2, "2026-12-01T08:04:10Z"),
    opened(3, "2026-12-01T08:04:20Z"),
  ])
  expect(await h.rows(id)).toEqual(["waits 1"])

  h.steps = []
  const [run] = await h.history(id)
  await h.runner().command({
    type: "thread.delete",
    id: crypto.randomUUID(),
    thread: run?.thread ?? "",
  })
  h.tick("2026-12-01T08:06:00Z")
  await h.settled(id)
  const runs = await h.history(id)
  expect(runs.map(({ outcome, events }) => [outcome, events])).toEqual([
    ["failed", 1],
    ["ran", 2],
  ])
})

// "Two issues opened while the app was closed, and I heard only of one."
test("each event of a reminder that nobody saw still comes", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const id = await h.remind(await h.thread(), onIssue)
  h.takes = () => "nobody"
  h.set("2026-12-01T08:05:00Z")
  h.clock().take("example/app", [opened(1, "2026-12-01T08:04:00Z")])
  h.clock().take("example/app", [opened(2, "2026-12-01T08:04:10Z")])
  await waitFor(
    async () => Bun.deepEquals(await h.rows(id), ["failed 1", "failed 1"]),
    "nobody saw one of them",
  )
  h.takes = () => {}
  h.tick("2026-12-01T08:06:00Z")
  await waitFor(
    async () => Bun.deepEquals(await h.rows(id), ["ran 1", "ran 1"]),
    "both were seen",
  )
})

// "The runner crashed while it read GitHub, and my issue never started a run."
test("the seen key and the run of an event are written together or not at all", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const id = await h.make(onIssue)
  await h.stop()
  const event = opened(1, "2026-12-01T08:04:00Z")
  h.set("2026-12-01T08:05:00Z")
  await h.withStore((store) => {
    const events = {
      ...store.events,
      take() {
        throw new Error("The disk is full.")
      },
    }
    const clock = h.deafClock({ ...store, events })
    expect(() => clock.take("example/app", [event])).toThrow("full")
    clock.stop()
  })
  await h.start()
  expect(await h.rows(id)).toEqual([])
  h.clock().take("example/app", [event])
  await h.settled(id)
  expect(await h.rows(id)).toEqual(["ran 1"])
})

// "My automation made a new thread each day, though I told it to go on in one."
test("a run goes on in the thread of the last one, also from the archive", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const id = await h.make(cron("0 9 * * *"), { result: "continue" })
  h.tick("2026-12-01T09:00:00Z")
  await h.settled(id)
  const [first] = await h.history(id)
  const thread = first?.thread ?? ""
  await h.runner().command({
    type: "thread.update",
    id: crypto.randomUUID(),
    thread,
    archived: true,
  })
  valueOf(await h.clock().api.runNow(id))
  await h.settled(id)
  const runs = await h.history(id)
  expect(runs.map((run) => [run.thread, run.outcome])).toEqual([
    [thread, "ran"],
    [thread, "ran"],
  ])
  expect(h.runner().thread(thread)?.archived).toBe(false)
})

// "The agent made the same automation again each time I asked for a change."
test("a thread that makes a twin gets the first one back", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const madeBy = { kind: "thread" as const, thread: crypto.randomUUID() }
  const id = await h.make(cron("0 9 * * *"), { madeBy })
  const second = await h.clock().api.create({
    kind: "run",
    name: "Morning report",
    prompt: "Report again.",
    madeBy,
    runner: h.runner().id,
    provider: "claude",
    model: "claude-haiku-5-5",
    trigger: cron("0 10 * * *"),
  })
  expect(second).toMatchObject({ ok: false, twin: { id } })
  expect(valueOf(await h.clock().api.list())).toHaveLength(1)
})

// "My reminder came two times", "my reminder never came", and "a reminder used
// my subscription".
test("a reminder gives one push and one line with no turn, also when the runner stops between them", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const thread = await h.thread()
  const id = await h.remind(thread)
  await h.stop()

  // The runner stops after the commit of the row, before the line and the push.
  h.set("2026-12-01T09:00:10Z")
  await h.withStore(async (store) => {
    const clock = h.deafClock(store)
    await waitFor(() => store.automationRuns.unsent().length === 1, "the row")
    clock.stop()
  })

  // The next runner stops while the push goes out, so nobody knows whether it
  // did. The sender gets the same run again.
  h.takes = () => new Promise(() => {})
  h.set("2026-12-01T12:00:10Z")
  await h.start()
  await waitFor(() => h.lines(thread).length === 1, "the line")
  await waitFor(() => h.news.length === 1, "the push")
  h.tick("2026-12-01T12:01:10Z")
  expect(h.news).toHaveLength(1)
  await h.stop()

  h.takes = () => {}
  await h.start()
  await waitFor(() => h.news.length === 2, "the push again")
  await h.stop()
  await h.start()
  h.tick("2026-12-01T12:02:10Z")
  expect(h.news).toHaveLength(2)
  const [run] = await h.history(id)
  for (const news of h.news) {
    expect(news).toMatchObject({ kind: "reminder", run: run?.id, thread })
  }
  expect(h.news[1]?.push).toEqual({
    title: "Deploy",
    body: "Check the deploy. (late by 3h)",
    url: `/threads/${thread}`,
  })
  expect(h.lines(thread)).toHaveLength(1)
  expect(await h.rows(id)).toEqual(["ran 1"])
  // Only the turn that made the thread.
  expect(h.turns).toEqual(["Hello."])
})

// "My Mac woke with no network, and my reminder never came", and "the history
// says that a reminder was sent, and I have no phone".
test("a reminder comes again until its push went out, and fails when no device gets it", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const id = await h.remind()
  h.takes = () => Promise.reject(new Error("No network."))
  h.tick("2026-12-01T09:00:00Z")
  await Bun.sleep(0)
  h.takes = () => {}
  h.tick("2026-12-01T09:01:00Z")
  await Bun.sleep(0)
  h.tick("2026-12-01T09:02:00Z")
  expect(h.news).toHaveLength(2)
  expect(await h.rows(id)).toEqual(["ran 1"])

  h.takes = () => "nobody"
  h.tick("2026-12-02T09:00:00Z")
  await waitFor(
    async () => (await h.rows(id)).at(-1) === "failed 1",
    "the history says that it reached nobody",
  )
})

// "I opened the app a minute after my reminder, and it said nothing. The
// history says to this day that nobody saw it."
test("a reminder that nobody saw waits for an app for 24h, also after a restart", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const thread = await h.thread()
  const id = await h.remind(thread)
  h.takes = () => "nobody"
  h.tick("2026-12-01T09:00:00Z")
  // The line in the thread alone tells nobody.
  await waitFor(
    async () => (await h.rows(id))[0] === "failed 1",
    "the history says that nobody saw it",
  )
  expect(h.lines(thread)).toHaveLength(1)
  await h.stop()

  h.takes = () => {}
  h.set("2026-12-01T09:05:00Z")
  await h.start()
  await waitFor(
    async () => (await h.rows(id))[0] === "ran 1",
    "the history says that it was sent",
  )
  expect((await h.history(id))[0]?.reason).toBeNull()
  const seen = h.news.length
  h.tick("2026-12-01T09:06:00Z")
  expect(h.news).toHaveLength(seen)

  // The next one stays unseen, and is too old a day later.
  h.takes = () => "nobody"
  h.tick("2026-12-02T09:00:00Z")
  await waitFor(
    async () => (await h.rows(id))[1] === "failed 1",
    "the second one reached nobody",
  )
  h.tick("2026-12-03T09:00:00Z")
  await Bun.sleep(0)
  h.news.length = 0
  h.takes = () => {}
  h.tick("2026-12-03T09:01:00Z")
  await waitFor(
    async () => (await h.rows(id))[2] === "ran 1",
    "the third one was seen",
  )
  expect(h.news).toHaveLength(1)
  expect((await h.rows(id))[1]).toBe("failed 1")
})

// "I opened the app, and it showed the same reminder eight times." The first
// ones are from before a stop of the runner that no listener answered.
test("of the fires of a reminder that nobody saw, only the newest comes", async () => {
  const h = setUp("2026-12-01T08:00:00Z")
  await h.start()
  const id = await h.remind()
  h.takes = () => new Promise(() => {})
  h.tick("2026-12-01T09:00:00Z")
  valueOf(await h.clock().api.runNow(id))
  await h.stop()

  h.takes = () => "nobody"
  h.set("2026-12-01T10:00:00Z")
  await h.start()
  valueOf(await h.clock().api.runNow(id))
  h.set("2026-12-01T10:00:30Z")
  valueOf(await h.clock().api.runNow(id))
  await waitFor(
    async () =>
      Bun.deepEquals(
        await h.rows(id),
        Array.from({ length: 4 }, () => "failed 1"),
      ),
    "nobody saw one of them",
  )

  h.news.length = 0
  h.takes = () => {}
  h.clock().tellAgain()
  h.tick("2026-12-01T10:01:00Z")
  await waitFor(
    async () => (await h.rows(id)).includes("ran 1"),
    "the newest was seen",
  )
  h.tick("2026-12-01T10:02:00Z")
  expect(h.news).toHaveLength(1)
  expect(await h.rows(id)).toEqual([
    "failed 1",
    "failed 1",
    "failed 1",
    "ran 1",
  ])
})

// "The history says that a reminder was sent, but I had deleted its thread and
// have no phone." The answer of the sender and the line come in either order.
test.each(["the push", "the line"])(
  "a reminder whose thread is gone reached nobody, and %s ends first",
  async (first) => {
    const h = setUp("2026-12-01T08:00:00Z")
    await h.start()
    const thread = await h.thread()
    const id = await h.remind(thread)
    const push = Promise.withResolvers<"nobody">()
    h.takes = () => (first === "the push" ? "nobody" : push.promise)
    // The delete is in the lane of the thread before the line is.
    const gone = h.runner().command({
      type: "thread.delete",
      id: crypto.randomUUID(),
      thread,
    })
    h.tick("2026-12-01T09:00:00Z")
    await gone
    // The host of the thread stopped with the line in its lane, so the next
    // tick sends the line again.
    h.tick("2026-12-01T09:01:00Z")
    if (first === "the line") {
      await waitFor(
        async () => (await h.history(id))[0]?.thread === null,
        "the history names no thread",
      )
      expect(await h.rows(id)).toEqual(["ran 1"])
      push.resolve("nobody")
    }
    await waitFor(
      async () => (await h.rows(id))[0] === "failed 1",
      "the history says that it reached nobody",
    )
  },
)
