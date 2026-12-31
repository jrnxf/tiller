// The tests of the read and the events (event triggers issue 07). Each one
// runs the real client on the fake `gh`, and keeps the keys in a real store.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeGithubClient } from "../github/client"
import { makeFakeGh } from "../github/fake-gh"
import { openStore } from "../store/store"
import { foundOf, readEvents, watchesOf, type PullRequestTimes } from "./events"

import type { GitHubTriggers } from "@jrnxf/tiller/chat/protocol"

import type { FakeGh, FakeGhState } from "../github/fake-gh"
import type { Store } from "../store/store"

const REPOSITORY = "acme/widgets"
const START = Date.parse("2026-12-26T12:00:00Z")
const MINUTE = 60_000

let folder: string
let gh: FakeGh
let store: Store
/** The pull requests of the last read, as the loop keeps them. */
let before: PullRequestTimes | null

beforeEach(() => {
  before = null
  folder = mkdtempSync(join(tmpdir(), "runner-events-"))
  gh = makeFakeGh(folder, { auth: "signed_in" })
  store = openStore({ folder, now: () => START })
})

afterEach(() => {
  store.close()
  rmSync(folder, { recursive: true, force: true })
})

/** What GitHub holds of the repository now. */
function github(repository: NonNullable<FakeGhState["repositories"]>[string]) {
  gh.set({
    auth: "signed_in",
    repositories: {
      [REPOSITORY]: {
        isPrivate: false,
        defaultBranchRef: { name: "main", target: commit("a1", "SUCCESS") },
        pullRequests: { pageInfo: { hasNextPage: false }, nodes: [] },
        issues: { nodes: [] },
        ...repository,
      },
    },
  })
}

const commit = (
  oid: string,
  state: string | null,
  committedDate = "2026-12-01T08:00:00Z",
) => ({
  oid,
  committedDate,
  statusCheckRollup: state === null ? null : { state },
})

const label = (name: string, createdAt: string, login: string) => ({
  createdAt,
  actor: { login },
  label: { name },
})

function item(
  number: number,
  createdAt: string,
  more: { labels?: unknown[] } & Record<string, unknown> = {},
) {
  const { labels = [], ...rest } = more
  return {
    number,
    title: `Change ${number}`,
    url: `https://github.com/${REPOSITORY}/pull/${number}`,
    createdAt,
    updatedAt: createdAt,
    author: { login: "hubot" },
    authorAssociation: "MEMBER",
    timelineItems: { nodes: labels },
    ...rest,
  }
}

const pullRequests = (...nodes: ReturnType<typeof item>[]) => ({
  pullRequests: {
    pageInfo: { hasNextPage: false },
    nodes: nodes.map((node) => ({
      isDraft: false,
      isCrossRepository: false,
      commits: { nodes: [{ commit: commit(`c${node.number}`, "SUCCESS") }] },
      ...node,
    })),
  },
})

const read = (wanted: GitHubTriggers, minute: number) =>
  readEvents(
    makeGithubClient({ dataFolder: gh.folder, gh: gh.path, env: gh.env }),
    wanted,
    START + minute * MINUTE,
    START,
  )

/** One read, and the keys that the clock must get. */
async function unseen(wanted: GitHubTriggers, minute: number) {
  const found = await read(wanted, minute)
  const watches = watchesOf(wanted, found.defaultBranch)
  const fresh = store.events.unseen(
    REPOSITORY,
    watches,
    foundOf(watches, found, before),
    START + minute * MINUTE,
  )
  before = found.pullRequests
  return [...fresh]
}

test("a new automation runs for no pull request that was open before it", async () => {
  const wanted: GitHubTriggers = {
    repository: REPOSITORY,
    events: ["pull_request.opened"],
  }
  const open = item(7, "2026-12-25T23:59:00Z")
  github(pullRequests(open))
  expect(await unseen(wanted, 0)).toEqual([])

  // The list holds the 50 that changed last. A new comment brings #3 in.
  const old = item(3, "2026-03-01T08:00:00Z")
  const opened = item(8, "2026-12-26T12:00:30Z")
  github(pullRequests(opened, old, open))
  const key = `github:pull_request.opened:${REPOSITORY}#8`
  expect(await unseen(wanted, 1)).toEqual([key])
  // The clock did not take it, so the next read finds it again.
  expect(await unseen(wanted, 2)).toEqual([key])
  store.events.take(REPOSITORY, [key])
  expect(await unseen(wanted, 3)).toEqual([])
})

test("a failed check on the same commit starts one run", async () => {
  const wanted: GitHubTriggers = {
    repository: REPOSITORY,
    events: ["check.failed"],
    checks: { defaultBranch: true, branches: ["release"], pullRequests: true },
  }
  const checks = (main: unknown, pull: unknown, release: unknown) =>
    github({
      defaultBranchRef: { name: "main", target: main },
      refs: { "refs/heads/release": { target: release } },
      ...pullRequests(
        item(7, "2026-12-01T08:00:00Z", {
          commits: { nodes: [{ commit: pull }] },
        }),
      ),
    })
  const red = commit("e1", "ERROR")
  // The release branch was red before the automation.
  checks(commit("a1", "PENDING"), commit("c1", "PENDING"), red)
  expect(await unseen(wanted, 0)).toEqual([])

  checks(commit("a1", "FAILURE"), commit("c1", "FAILURE"), red)
  const keys = [
    `github:check.failed:${REPOSITORY}:#7:c1`,
    `github:check.failed:${REPOSITORY}:main:a1`,
  ]
  expect(await unseen(wanted, 1)).toEqual(keys)
  store.events.take(REPOSITORY, keys)

  // The checks run again on the same commits, and fail again.
  checks(commit("a1", "PENDING"), commit("c1", "PENDING"), red)
  expect(await unseen(wanted, 2)).toEqual([])
  checks(commit("a1", "FAILURE"), commit("c1", "FAILURE"), red)
  expect(await unseen(wanted, 3)).toEqual([])

  // A new commit has no rollup at first.
  checks(commit("a2", null), commit("c1", "FAILURE"), red)
  expect(await unseen(wanted, 4)).toEqual([])
  checks(commit("a2", "FAILURE"), commit("c1", "FAILURE"), red)
  expect(await unseen(wanted, 5)).toEqual([
    `github:check.failed:${REPOSITORY}:main:a2`,
  ])
})

test("a label of last week starts no run, and a new one starts one", async () => {
  const wanted: GitHubTriggers = {
    repository: REPOSITORY,
    events: ["label.added"],
  }
  const issues = (...nodes: unknown[]) => github({ issues: { nodes } })
  const lastWeek = label("Agent", "2026-12-19T09:00:00Z", "hubot")
  const seen = item(4, "2026-12-01T08:00:00Z", { labels: [lastWeek] })
  issues(seen)
  expect(await unseen(wanted, 0)).toEqual([])

  // A comment brings #2 in, with a label of last week too.
  const late = item(2, "2026-11-01T08:00:00Z", { labels: [lastWeek] })
  const again = label("Agent", "2026-12-26T12:00:40Z", "hubot")
  issues(late, item(4, "2026-12-01T08:00:00Z", { labels: [lastWeek, again] }))
  const key = `github:label.added:${REPOSITORY}#4:agent:2026-12-26T12:00:40Z`
  expect(await unseen(wanted, 1)).toEqual([key])
  store.events.take(REPOSITORY, [key])
  expect(await unseen(wanted, 2)).toEqual([])
})

test("a stranger who fills in an issue form counts as no writer of its label", async () => {
  const stranger = {
    author: { login: "Mallory" },
    authorAssociation: "NONE",
  }
  github({
    issues: {
      nodes: [
        item(9, "2026-12-26T12:00:00Z", {
          ...stranger,
          labels: [
            label("form", "2026-12-26T12:00:00Z", "mallory"),
            label("agent", "2026-12-26T12:05:00Z", "hubot"),
          ],
        }),
        item(10, "2026-12-26T12:00:00Z", {
          labels: [label("own", "2026-12-26T12:06:00Z", "hubot")],
        }),
      ],
    },
  })
  const { events } = await read(
    { repository: REPOSITORY, events: ["label.added"] },
    10,
  )
  expect(events.map((event) => [event.label, event.writer])).toEqual([
    ["form", false],
    ["agent", true],
    ["own", true],
  ])
})

test("a repository that the sign-in cannot read stops no other read", async () => {
  github({})
  const gone: GitHubTriggers = {
    repository: "acme/gone",
    events: ["issue.opened"],
  }
  expect(await read(gone, 0)).toMatchObject({ state: "no_access", events: [] })
})

test("an answer with a part gone makes an old red check look new", async () => {
  const wanted: GitHubTriggers = {
    repository: REPOSITORY,
    events: ["check.failed"],
    checks: { defaultBranch: true, branches: [], pullRequests: false },
  }
  const checks = (state: string | null, errors?: unknown[]) =>
    github({
      defaultBranchRef: { name: "main", target: commit("a1", state) },
      ...(errors === undefined ? {} : { errors }),
    })
  checks(null, [{ type: "RESOURCE_LIMITS_EXCEEDED", path: ["repository"] }])
  await expect(unseen(wanted, 0)).rejects.toThrow()
  checks("FAILURE")
  expect(await unseen(wanted, 1)).toEqual([])
})

test("an old red pull request starts a run after a comment", async () => {
  const wanted: GitHubTriggers = {
    repository: REPOSITORY,
    events: ["check.failed"],
    checks: { defaultBranch: false, branches: [], pullRequests: true },
  }
  const red = (number: number, createdAt: string, committedAt: string) =>
    item(number, createdAt, {
      commits: {
        nodes: [{ commit: commit(`c${number}`, "FAILURE", committedAt) }],
      },
    })
  const last = "2026-12-26T12:00:30Z"
  const old = "2026-03-01T08:00:00Z"
  github(pullRequests())
  expect(await unseen(wanted, 0)).toEqual([])

  github(
    pullRequests(
      red(3, old, old),
      // An old one with a new push, and a new one with a commit of before.
      red(4, old, last),
      red(5, last, old),
    ),
  )
  expect(await unseen(wanted, 1)).toEqual(
    [4, 5].map((n) => `github:check.failed:${REPOSITORY}:#${n}:c${n}`),
  )
})
