// The tests of the loop of the GitHub reads (event triggers issue 08). Each
// one moves a clock of its own and runs the rounds by hand.
import {
  gitHubEventKey,
  type GitHubReport,
  type GithubSignIn,
  type GitHubTriggers,
} from "@jrnxf/tiller/chat/protocol"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeGithubClient } from "../github/client"
import { makeFakeGh, type FakeGh } from "../github/fake-gh"
import { openStore, type Store } from "../store/store"
import {
  EVENT_PACE,
  startEventLoop,
  type EventLoop,
  type EventLoopOptions,
} from "./loop"
import { makeTriggerList, type TriggerList } from "./triggers"

import type { RepositoryRead } from "../github/client"
import type { GitHubReportResult } from "../hub/automations"

const REPOSITORY = "acme/widgets"
const START = Date.parse("2026-12-26T12:00:00Z")
const MINUTE = 60_000
const HOUR = 60 * MINUTE

let folder: string
let gh: FakeGh
let store: Store
let triggers: TriggerList
let loop: EventLoop
let clock: number
let signIn: GithubSignIn
let reports: GitHubReport[]
/** What the hub says of a report. */
let hub: (report: GitHubReport) => GitHubReportResult

const takes = ({ events }: GitHubReport): GitHubReportResult => ({
  ok: true,
  taken: events.map(({ key }) => key),
})

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "runner-loop-"))
  gh = makeFakeGh(folder, { auth: "signed_in" })
  clock = START
  signIn = "signed_in"
  reports = []
  hub = takes
  store = openStore({ folder, now: () => clock })
  triggers = makeTriggerList()
})

afterEach(() => {
  loop.stop()
  store.close()
  rmSync(folder, { recursive: true, force: true })
})

function start(
  github: EventLoopOptions["github"] = makeGithubClient({
    gh: gh.path,
    env: gh.env,
  }),
) {
  loop = startEventLoop({
    triggers,
    github,
    signIn: () => signIn,
    checkSignIn() {},
    store: store.events,
    report: async (report) => {
      reports.push(report)
      return hub(report)
    },
    now: () => clock,
    log() {},
  })
}

/** The rounds of the loop from now on, one each 5s, as its timer runs them. */
async function pass(ms: number) {
  const end = clock + ms
  while (clock < end) {
    clock += EVENT_PACE.tick
    await loop.tick()
  }
}

const labels: GitHubTriggers = {
  repository: REPOSITORY,
  events: ["label.added"],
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
  start({
    async repository({ owner, name }) {
      const repository = `${owner}/${name}`
      reads.set(repository, (reads.get(repository) ?? 0) + 1)
      return empty
    },
  })
  triggers.set(
    Array.from({ length: 50 }, (_, at) => ({
      repository: `acme/part-${at}`,
      events: ["issue.opened"],
    })),
  )
  await pass(60 * MINUTE - EVENT_PACE.tick)
  const counts = [...reads.values()]
  expect(counts).toHaveLength(50)
  expect(counts.reduce((sum, count) => sum + count, 0)).toBeLessThanOrEqual(
    1_250,
  )
  // Each one gets its turn, about every 144s.
  expect(Math.min(...counts)).toBeGreaterThanOrEqual(24)
})

test("an event is lost when the hub is away at its read", async () => {
  issues([])
  start()
  triggers.set([labels])
  await loop.tick()
  expect(reports).toMatchObject([
    { github: "ok", repositories: { [REPOSITORY]: "ok" }, events: [] },
  ])

  // 120 labels while the hub is away: more than one report holds.
  const items = Array.from({ length: 12 }, (_, at) => ({
    number: at + 1,
    labeledAt: Array.from(
      { length: 10 },
      (_, second) => START + (at * 10 + second) * 1_000,
    ),
  }))
  const keys = items.flatMap(({ number, labeledAt }) =>
    labeledAt.map((at) => keyOf(number, at)),
  )
  issues(items)
  hub = () => ({ ok: false, lost: true, reason: "no answer" })
  await pass(MINUTE)
  hub = ({ events }) =>
    events.some(({ key }) => key === keys[0])
      ? { ok: false, lost: false, reason: "status 500" }
      : { ok: true, taken: events.map(({ key }) => key) }
  reports = []
  await pass(MINUTE)
  // The refused part holds back no other one.
  expect(reports.map(({ events }) => events.length)).toEqual([100, 20])
  hub = takes
  reports = []
  await pass(MINUTE)
  expect(reports.flatMap(({ events }) => events.map(({ key }) => key))).toEqual(
    keys.slice(0, 100),
  )
  reports = []
  await pass(MINUTE)
  expect(reports.flatMap(({ events }) => events)).toEqual([])
})

test("a repository that is gone costs a call each minute", async () => {
  start()
  triggers.set([labels])
  await loop.tick()
  expect(reports).toMatchObject([
    { repositories: { [REPOSITORY]: "no_access" } },
  ])
  await pass(4 * MINUTE)
  expect(gh.calls()).toHaveLength(5)
  await pass(20 * MINUTE)
  expect(gh.calls()).toHaveLength(9)
})

test("a Mac that is signed out tells nobody", async () => {
  issues([])
  signIn = "signed_out"
  start()
  triggers.set([labels])
  await pass(6 * MINUTE)
  expect(gh.calls()).toEqual([])
  // One at the start, and one more inside 5m.
  expect(reports).toMatchObject([
    { github: "signed_out", repositories: {} },
    { github: "signed_out", repositories: {} },
  ])
  reports = []
  signIn = "signed_in"
  await loop.tick()
  expect(reports).toMatchObject([
    { github: "ok", repositories: { [REPOSITORY]: "ok" } },
  ])
})

test("a pull request from after the save is lost when the Mac slept until the first read", async () => {
  start()
  // Saved on the phone at 04:00. The Mac wakes and gets the list at 12:00.
  // The door drops what is older than the save (platform/automations/door.ts).
  const opened = START - 7 * HOUR
  const night = [{ number: 2, labeledAt: [START - 13 * HOUR, opened] }]
  issues(night)
  hub = () => ({ ok: false, lost: true, reason: "no answer" })
  triggers.set([labels])
  await loop.tick()
  hub = takes
  reports = []
  await pass(2 * MINUTE)
  expect(reports.flatMap(({ events }) => events.map(({ key }) => key))).toEqual(
    [keyOf(2, opened)],
  )
})

test("a label on 45 issues in one go starts for the last 20 only", async () => {
  const all = Array.from({ length: 45 }, (_, at) => at + 1)
  issues(all.map((number) => ({ number, labeledAt: [] })))
  start()
  triggers.set([labels])
  await loop.tick()
  issues(all.map((number) => ({ number, labeledAt: [START + 1_000] })))
  await pass(MINUTE)
  const keys = reports.flatMap(({ events }) => events.map(({ key }) => key))
  expect(keys.toSorted()).toEqual(
    all.map((number) => keyOf(number, START + 1_000)).toSorted(),
  )
  // The next read of what it knows is one call again.
  const calls = gh.calls().length
  await pass(MINUTE)
  expect(gh.calls()).toHaveLength(calls + 1)
})
