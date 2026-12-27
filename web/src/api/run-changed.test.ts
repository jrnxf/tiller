import { QueryClient, type QueryKey } from "@tanstack/react-query"
import { describe, expect, test } from "bun:test"

import { keys } from "./keys"
import { runChanged, type RunChange } from "./run-changed"

// A real QueryClient that holds one cached query for each screen that shows
// data of a run. The run r1 of the agent echo is the run that changes. The
// run r2 and the agent digest are the ones that a caller does not name.
const cached = {
  run: keys.run("r1"),
  otherRun: keys.run("r2"),
  agentRecent: keys.recent("echo"),
  otherAgentRecent: keys.recent("digest"),
  threads: keys.sidebar,
  schedule: keys.schedule,
  machine: keys.machine,
} satisfies Record<string, QueryKey>

type Cached = keyof typeof cached
const all = Object.keys(cached) as Cached[]

/** The cached queries that a change left fresh, in the order of `cached`. */
function freshAfter(change: RunChange): Cached[] {
  const client = new QueryClient()
  for (const name of all) client.setQueryData(cached[name], {})
  runChanged(client, change)
  return all.filter(
    (name) => client.getQueryState(cached[name])?.isInvalidated !== true,
  )
}

// Bug: after a run changes, a screen that shows data of that run (its row,
// the runs of its agent, the thread lists, the schedule or the run counts of
// the machine) keeps old data until a reload.
describe("a changed run marks stale each cache that can show it", () => {
  // What the caller knows of the run, and the caches that stay fresh. A cache
  // stays fresh only when the caller named another run or another agent.
  const cases: [string, RunChange, Cached[]][] = [
    [
      "a run and its agent",
      { runId: "r1", agentId: "echo" },
      ["otherRun", "otherAgentRecent"],
    ],
    // Bug: after a follow-up, the thread page reads the runs of the thread
    // from its first run, so it kept the run before the follow-up.
    [
      "a follow-up of the thread of r1",
      { runId: "r3", agentId: "echo", chain: "r1" },
      ["otherRun", "otherAgentRecent"],
    ],
    // Bug: the page of the tip r2 of a longer thread reads the tip from the
    // row of r2, so it did not follow a follow-up started outside the page.
    [
      "a follow-up that continues r2",
      { runId: "r3", agentId: "echo", chain: "r1", continues: "r2" },
      ["otherAgentRecent"],
    ],
    // A refused cancel or answer (409) names no agent: it can be any agent.
    ["a run with no agent", { runId: "r1" }, ["otherRun"]],
    // A snapshot after a gap and a refused "run now" name no run.
    ["no run and no agent", {}, []],
  ]
  for (const [name, change, fresh] of cases) {
    test(name, () => {
      expect(freshAfter(change)).toEqual(fresh)
    })
  }
})
