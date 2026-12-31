// The tests of the loop of the GitHub reads (event triggers issue 08, no
// server issue 15). Each one moves a clock of its own and runs the rounds by
// hand. The flows have the real core and clock of a runner behind the loop,
// and the tests of the pace have a list.
import { gitHubEventKey } from "@jrnxf/tiller/chat/protocol"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startClock, type AutomationNews } from "../clock/clock"
import { startRunner, type Runner } from "../core/core"
import { makeFakeDriver, stoppedResult } from "../drivers/fake"
import { makeGithubClient, type RepositoryRead } from "../github/client"
import { makeFakeGh, type FakeGh } from "../github/fake-gh"
import { openStore } from "../store/store"
import {
  EVENT_PACE,
  startEventLoop,
  type EventLoop,
  type EventLoopOptions,
} from "./loop"

import type {
  EventTrigger,
  GitHubEvent,
  GithubSignIn,
  GitHubTriggers,
} from "@jrnxf/tiller/chat/protocol"

import type { ClockAnswer, GitHubRead } from "../clock/clock"

const REPOSITORY = "acme/widgets"
const START = Date.parse("2026-12-26T12:00:00Z")
const MINUTE = 60_000
const HOUR = 60 * MINUTE

let folder: string
let gh: FakeGh
let client: EventLoopOptions["github"]
let time: number
let signIn: GithubSignIn
let loop: EventLoop | null
let runner: Runner | null
let news: AutomationNews[]
/** The first message of each turn that started. */
let turns: string[]

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "runner-loop-"))
  gh = makeFakeGh(folder, { auth: "signed_in" })
  client = makeGithubClient({ dataFolder: gh.folder, gh: gh.path, env: gh.env })
  time = START
  signIn = "signed_in"
  loop = null
  runner = null
  news = []
  turns = []
})

afterEach(async () => {
  await stop()
  rmSync(folder, { recursive: true, force: true })
})

function startLoop(
  options: Pick<EventLoopOptions, "clock" | "store"> &
    Partial<Pick<EventLoopOptions, "github">>,
): EventLoop {
  loop = startEventLoop({
    github: client,
    machine: "Work Mac",
    signIn: () => signIn,
    checkSignIn() {},
    now: () => time,
    log() {},
    ...options,
  })
  return loop
}

/** Starts the runner on the folder of the test, with the loop. */
async function start(github = client): Promise<Runner> {
  const started = startRunner({
    folder,
    now: () => time,
    keepAwake: { setTurns() {}, stop() {} },
    makeDriver: ({ sink }) =>
      makeFakeDriver({
        sink,
        script({ text }) {
          turns.push(text)
          return {
            steps: [],
            result: { ...stoppedResult, status: "success", subtype: "success" },
          }
        },
      }),
  })
  runner = started
  started.clock.onNews((one) => {
    news.push(one)
  })
  await started.ready
  startLoop({ clock: started.clock, store: started.events, github })
  return started
}

async function stop() {
  loop?.stop()
  await runner?.stop()
  loop = null
  runner = null
}

const running = (): Runner => {
  if (runner === null) throw new Error("No runner.")
  return runner
}

/** The rounds of the loop from now on, one each 5s, as its timer runs them. */
async function pass(ms: number) {
  const end = time + ms
  while (time < end) {
    time += EVENT_PACE.tick
    await loop?.tick()
  }
}

function valueOf<T>(answer: ClockAnswer<T>): T {
  if (!answer.ok) throw new Error(answer.message)
  return answer.value
}

const on = (
  event: "issue.opened" | "pull_request.opened",
  repository = REPOSITORY,
): EventTrigger => ({
  kind: "event",
  source: "github",
  event,
  filter: { repository },
})

async function make(trigger: EventTrigger): Promise<string> {
  const { clock, id } = running()
  const made = await clock.api.create({
    kind: "run",
    name: "Review it",
    prompt: "Review it.",
    madeBy: { kind: "page" },
    runner: id,
    provider: "claude",
    model: "claude-haiku-5-5",
    trigger,
  })
  return valueOf(made).id
}

/** Waits until no run goes on, and gives the outcome of each one. */
async function outcomes(automation: string) {
  const deadline = Date.now() + 10_000
  for (;;) {
    const { runs } = valueOf(await running().clock.api.history(automation))
    if (runs.every(({ endedAt }) => endedAt !== null)) {
      return runs.map(({ outcome, events }) => [outcome, events])
    }
    if (Date.now() > deadline) throw new Error("A run did not end.")
    await Bun.sleep(2)
  }
}

type Item = { number: number; at: number; by?: string; role?: string }

const nodeOf = ({ number, at, by = "hubot", role = "MEMBER" }: Item) => ({
  number,
  title: `Item ${number}`,
  url: `https://github.com/${REPOSITORY}/issues/${number}`,
  createdAt: new Date(at).toISOString(),
  updatedAt: new Date(at).toISOString(),
  author: { login: by },
  authorAssociation: role,
  timelineItems: { nodes: [] },
})

/** What GitHub holds now in the repository of the test. */
function holds(items: { pullRequests?: Item[]; issues?: Item[] }) {
  gh.set({
    auth: "signed_in",
    viewer: "octocat",
    repositories: {
      [REPOSITORY]: {
        isPrivate: false,
        defaultBranchRef: { name: "main", target: null },
        pullRequests: {
          pageInfo: { hasNextPage: false },
          nodes: (items.pullRequests ?? []).map((item) => ({
            ...nodeOf(item),
            isDraft: false,
            isCrossRepository: false,
            commits: { nodes: [] },
          })),
        },
        issues: { nodes: (items.issues ?? []).map(nodeOf) },
      },
    },
  })
}

test("one new pull request started two reviews", async () => {
  holds({})
  await start()
  const id = await make(on("pull_request.opened"))
  await pass(MINUTE)
  holds({ pullRequests: [{ number: 7, at: time }] })
  await pass(3 * MINUTE)
  expect(await outcomes(id)).toEqual([["ran", 1]])
  await stop()
  await start()
  await pass(3 * MINUTE)
  expect(await outcomes(id)).toEqual([["ran", 1]])
  expect(turns).toHaveLength(1)
})

test("a pull request that came during a restart got no review", async () => {
  holds({})
  await start()
  const id = await make(on("pull_request.opened"))
  await pass(MINUTE)
  // The runner stops when GitHub gave the answer, and before the run.
  loop?.stop()
  holds({ pullRequests: [{ number: 7, at: time }] })
  const { clock, events } = running()
  startLoop({
    clock,
    store: events,
    github: {
      async repository(...call) {
        const answer = await client.repository(...call)
        loop?.stop()
        return answer
      },
    },
  })
  await pass(MINUTE)
  await stop()

  // The next one stops when the run is written, and before it started.
  const store = openStore({ folder, now: () => time })
  const deaf = startClock({
    store,
    runner: store.runnerId(),
    now: () => time,
    core: {
      ready: Promise.resolve(),
      command: () => new Promise(() => {}),
      watch: () => () => {},
    },
  })
  startLoop({ clock: deaf, store: store.events })
  await pass(MINUTE)
  loop?.stop()
  deaf.stop()
  store.close()
  expect(turns).toEqual([])

  await start()
  await pass(2 * MINUTE)
  expect(await outcomes(id)).toEqual([["ran", 1]])
  expect(turns).toHaveLength(1)
})

test("a stranger started my agent with an issue", async () => {
  holds({})
  await start()
  const id = await make(on("issue.opened"))
  await pass(MINUTE)
  holds({ issues: [{ number: 1, at: time, by: "stranger", role: "NONE" }] })
  await pass(2 * MINUTE)
  expect(await outcomes(id)).toEqual([])
  // The same read lets a person with write access start one.
  holds({ issues: [{ number: 2, at: time }] })
  await pass(MINUTE)
  expect(await outcomes(id)).toEqual([["ran", 1]])
  expect(turns[0]).toContain("#2")
})

test("a paused automation still costs a read each minute, and a changed one reads the old repository", async () => {
  holds({})
  await start()
  const { api } = running().clock
  const id = await make(on("issue.opened"))
  const reads = async () => {
    const before = gh.calls().length
    await pass(2 * MINUTE)
    return gh
      .calls()
      .slice(before)
      .map(({ input }) => /"name":"(\w+)"/.exec(input ?? "")?.[1])
  }
  const two = (name: string) => [name, name]
  await loop?.tick()
  expect(await reads()).toEqual(two("widgets"))
  await api.act(id, "pause")
  expect(await reads()).toEqual([])
  await api.act(id, "resume")
  await loop?.tick()
  expect(await reads()).toEqual(two("widgets"))
  await api.change(id, { trigger: on("issue.opened", "acme/gadgets") })
  await loop?.tick()
  expect(await reads()).toEqual(two("gadgets"))
  await api.remove(id)
  expect(await reads()).toEqual([])
})

test("a Mac that is signed out tells nobody, or tells it again after each restart", async () => {
  holds({})
  signIn = "signed_out"
  await start()
  const id = await make(on("issue.opened"))
  const trouble = async () =>
    valueOf(await running().clock.api.read(id)).eventTrouble
  await pass(6 * MINUTE)
  expect(gh.calls()).toEqual([])
  expect(await trouble()).toBe("github_signed_out")
  await stop()
  await start()
  await pass(2 * MINUTE)
  expect(news).toEqual([
    {
      kind: "reads_stopped",
      automations: [id],
      push: {
        title: "No GitHub events on Work Mac",
        body: "Sign in to GitHub with gh auth login on Work Mac.",
        url: `/automations/${id}`,
      },
    },
  ])

  // A new automation reads nothing either, and its owner has not heard so.
  await make(on("issue.opened"))
  await pass(2 * MINUTE)
  expect(news).toHaveLength(2)

  signIn = "signed_in"
  await loop?.tick()
  expect(await trouble()).toBeNull()
  signIn = "signed_out"
  await loop?.tick()
  expect(news).toHaveLength(3)
})

test("a repository that is readable again still shows trouble", async () => {
  await start()
  const id = await make(on("issue.opened"))
  const shown = async () => {
    const one = valueOf(await running().clock.api.read(id))
    return [one.eventTrouble, one.eventReadAt]
  }
  await loop?.tick()
  expect(await shown()).toEqual(["repository_no_access", time])
  await pass(2 * MINUTE)
  expect(news.map(({ push }) => push.body)).toEqual([
    "The GitHub sign-in of Work Mac cannot read acme/widgets.",
  ])
  const changes: (string | null)[] = []
  running().clock.onChange((automation) => changes.push(automation))
  holds({})
  await pass(2 * MINUTE)
  expect(await shown()).toEqual([null, time])
  // A new time alone makes no open list read again.
  expect(changes).toEqual([id])
})

const labels: GitHubTriggers = {
  repository: REPOSITORY,
  events: ["label.added"],
}

/** A clock with this list. It takes each event, or what `takes` lets through. */
function listClock(
  wanted: GitHubTriggers[],
  takes: (event: GitHubEvent) => boolean = () => true,
) {
  const store = openStore({ folder, now: () => time })
  const h = {
    /** The keys of each hand-in that the clock got. */
    given: [] as string[][],
    reads: [] as GitHubRead[],
    takes,
    [Symbol.dispose]() {
      loop?.stop()
      store.close()
    },
    start: (github = client) =>
      startLoop({
        store: store.events,
        github,
        clock: {
          wanted: () => wanted,
          onChange: () => () => {},
          read: (read) => h.reads.push(read),
          take(repository, events) {
            if (events.length > 0) h.given.push(events.map(({ key }) => key))
            const taken = events.filter(h.takes).map(({ key }) => key)
            store.events.take(repository, taken)
            return { taken }
          },
        },
      }),
  }
  return h
}

/** The issues that GitHub holds now: each one with the times of its labels. */
function issues(items: { number: number; labeledAt: number[] }[]) {
  gh.set({
    auth: "signed_in",
    repositories: {
      [REPOSITORY]: {
        isPrivate: true,
        defaultBranchRef: { name: "main", target: null },
        pullRequests: { pageInfo: { hasNextPage: false }, nodes: [] },
        issues: {
          nodes: items.map(({ number, labeledAt }) => ({
            number,
            title: `Issue ${number}`,
            url: `https://github.com/${REPOSITORY}/issues/${number}`,
            createdAt: "2026-12-01T08:00:00Z",
            updatedAt: new Date(
              Math.max(Date.parse("2026-12-01T08:00:00Z"), ...labeledAt),
            ).toISOString(),
            author: { login: "octocat" },
            authorAssociation: "OWNER",
            timelineItems: {
              nodes: labeledAt.map((at) => ({
                createdAt: new Date(at).toISOString(),
                actor: { login: "octocat" },
                label: { name: "agent" },
              })),
            },
          })),
        },
      },
    },
  })
}

const keyOf = (number: number, at: number) =>
  gitHubEventKey({
    event: "label.added",
    repository: REPOSITORY,
    number,
    label: "agent",
    at,
  })

const empty: RepositoryRead = {
  private: true,
  viewer: "octocat",
  defaultBranch: "main",
  branches: [],
  pullRequests: [],
  morePullRequests: false,
  issues: [],
  cut: false,
  remaining: 4_000,
}

// A process for each of 1,250 reads takes minutes, so this client is a count.
test("fifty repositories use up the GitHub limit", async () => {
  const reads = new Map<string, number>()
  using list = listClock(
    Array.from({ length: 50 }, (_, at) => ({
      repository: `acme/part-${at}`,
      events: ["issue.opened"],
    })),
  )
  list.start({
    async repository({ owner, name }) {
      const repository = `${owner}/${name}`
      reads.set(repository, (reads.get(repository) ?? 0) + 1)
      return empty
    },
  })
  await pass(60 * MINUTE - EVENT_PACE.tick)
  const counts = [...reads.values()]
  expect(counts).toHaveLength(50)
  expect(counts.reduce((sum, count) => sum + count, 0)).toBeLessThanOrEqual(
    1_250,
  )
  // Each one gets its turn, about every 144s.
  expect(Math.min(...counts)).toBeGreaterThanOrEqual(24)
})

test("an event is lost when its write failed", async () => {
  issues([])
  using list = listClock([labels])
  await list.start().tick()

  // More issues than one page has, and the oldest one is not on the first.
  const items = Array.from({ length: 45 }, (_, at) => ({
    number: at + 1,
    labeledAt: [START + at * 1_000],
  }))
  const keys = items.flatMap(({ number, labeledAt }) =>
    labeledAt.map((at) => keyOf(number, at)),
  )
  issues(items)
  list.takes = () => false
  await pass(MINUTE)
  list.takes = ({ key }) => key !== keys[0]
  await pass(MINUTE)
  list.takes = () => true
  await pass(3 * MINUTE)
  expect(list.given.map((given) => given.toSorted())).toEqual([
    keys.toSorted(),
    keys.toSorted(),
    keys.slice(0, 1),
  ])
})

test("a repository that is gone costs a call each minute", async () => {
  using list = listClock([labels])
  await list.start().tick()
  expect(list.reads).toMatchObject([{ repository: { state: "no_access" } }])
  await pass(4 * MINUTE)
  expect(gh.calls()).toHaveLength(5)
  await pass(20 * MINUTE)
  expect(gh.calls()).toHaveLength(9)
})

test("a pull request from after the save is lost when the Mac slept until the first read", async () => {
  // Saved at 04:00. The Mac wakes and reads for the first time at 12:00. The
  // filter drops what is older than the save (shared/automations/event-filter.ts).
  const opened = START - 7 * HOUR
  const night = [{ number: 2, labeledAt: [START - 13 * HOUR, opened] }]
  issues(night)
  using list = listClock([labels])
  await list.start().tick()
  expect(list.given).toEqual([[keyOf(2, opened)]])
})

test("a label on 45 issues in one go starts for the last 20 only", async () => {
  const all = Array.from({ length: 45 }, (_, at) => at + 1)
  issues(all.map((number) => ({ number, labeledAt: [] })))
  using list = listClock([labels])
  await list.start().tick()
  issues(all.map((number) => ({ number, labeledAt: [START + 1_000] })))
  await pass(MINUTE)
  expect(list.given.flat().toSorted()).toEqual(
    all.map((number) => keyOf(number, START + 1_000)).toSorted(),
  )
  // The next read of what it knows is one call again.
  const calls = gh.calls().length
  await pass(MINUTE)
  expect(gh.calls()).toHaveLength(calls + 1)
})
