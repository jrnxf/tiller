// The rules of the thread panel that a wrong number would hide from the
// owner: which pull request opens, what the thread spent, and how full the
// context is (thread screens issue 05, "Tests").
import { describe, expect, test } from "bun:test"

import {
  gitStep,
  branchLines,
  changesPanel,
  childStopTurn,
  contextUse,
  fixBox,
  keptStops,
  pullRequestPanel,
  runningTurnStart,
  stepsText,
  taskRows,
  threadSpent,
} from "./thread-panel"

import type { PlaceChanges } from "../protocol"
import type { PullRequestCheck, PullRequestView } from "./owner-label"

function check(
  name: string,
  state: PullRequestCheck["state"],
): PullRequestCheck {
  return { name, state, startedAt: null, endedAt: null }
}

function pr(
  number: number,
  more: Partial<PullRequestView> = {},
): PullRequestView {
  return {
    number,
    title: `Pull request ${number}`,
    state: "open",
    checks: [check("lint", "passed"), check("test", "passed")],
    fixer: null,
    tries: 0,
    triesLimit: null,
    ...more,
  }
}

/** The sender of a fix notice of the watch. */
function watch(number: number) {
  return { kind: "watch", repository: "example/race-day", number }
}

/** A fix turn of the watch that runs, for one pull request. */
function fixTurn(number: number) {
  return { id: `fix-${number}`, from: watch(number) }
}

const tokens = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

function usage(step: number, more: Partial<typeof tokens>) {
  return { event: { type: "step.usage", step, ...tokens, ...more } }
}

function stepStart(step: number, parentToolUseId?: string) {
  return {
    event: {
      type: "step.start",
      step,
      kind: "text",
      ...(parentToolUseId === undefined ? {} : { parentToolUseId }),
    },
  }
}

function cost(queryCostUsd: number, totalCostUsd: number) {
  return {
    seq: totalCostUsd,
    event: {
      type: "cost",
      queryCostUsd,
      totalCostUsd,
      steps: [],
      estimate: true,
    },
  }
}

describe("the open card", () => {
  test("is never a merged pull request while another one fails", () => {
    // Bug: the owner opens the thread and sees a merged pull request, while
    // the one that waits on them hides in a row.
    const failing = pr(33, { checks: [check("test", "failed")], tries: 3 })
    const panel = pullRequestPanel([pr(31, { state: "merged" }), failing], {
      running: null,
    })
    expect(panel.open?.pr.number).toBe(33)
    expect(panel.merged.map((p) => p.pr.number)).toEqual([31])
  })

  test("takes the order of spec 5.7 for five pull requests", () => {
    const panel = pullRequestPanel(
      [
        pr(209, { state: "merged" }),
        pr(211, { state: "merged" }),
        pr(214, { checks: [check("e2e", "failed")], fixer: "agent", tries: 2 }),
        pr(215, { checks: [check("test", "running")] }),
        pr(216),
      ],
      { running: fixTurn(214) },
    )
    // No failed check waits on the owner, so the fix of the agent opens.
    expect(panel.open?.pr.number).toBe(214)
    // The open card keeps its place in the list (round 12).
    expect(panel.items.map((p) => p.pr.number)).toEqual([214, 215, 216])
    expect(panel.merged).toHaveLength(2)
    expect(panel.mergedOpen).toBe(false)
  })
})

describe("the fix box", () => {
  test("waits on the owner once the agent stopped its fix", () => {
    // Bug: after "Stop the fix" no turn runs, but the box still says that
    // the agent fixes it now, so the owner leaves a failed check alone.
    const failing = pr(214, {
      checks: [check("e2e", "failed")],
      fixer: "agent",
      tries: 2,
    })
    const panel = pullRequestPanel([failing], { running: null })
    expect(panel.open?.state).toBe("waits-on-you")
    expect(fixBox(failing, "waits-on-you")?.who).toBe("you")
  })

  test("never offers to stop a turn that the owner started", () => {
    // Bug: the owner sends a message after the fix notice, and "Stop the
    // fix" cancels the owner's own turn.
    const failing = pr(214, {
      repository: "example/race-day",
      checks: [check("e2e", "failed")],
      fixer: "agent",
      tries: 1,
    })
    const owner = runningTurnStart([
      { turn: "fix", event: { type: "user.message", from: watch(214) } },
      { turn: "fix", event: { type: "result" } },
      { turn: "owner", event: { type: "user.message" } },
    ])
    expect(pullRequestPanel([failing], { running: owner }).open).toMatchObject({
      state: "waits-on-you",
      fixTurn: null,
    })
    const fixing = runningTurnStart([
      { turn: "owner", event: { type: "user.message" } },
      { turn: "owner", event: { type: "result" } },
      { turn: "fix", event: { type: "user.message", from: watch(214) } },
      // A steer of the owner into the fix turn keeps it the fix turn.
      { turn: "fix", event: { type: "steer" } },
    ])
    expect(pullRequestPanel([failing], { running: fixing }).open).toMatchObject(
      { state: "agent-fixing", fixTurn: "fix" },
    )
  })
})

describe("the context use", () => {
  test("leaves out the output tokens", () => {
    const use = contextUse(
      [
        stepStart(1),
        usage(1, {
          inputTokens: 12_000,
          cacheReadTokens: 380_000,
          cacheCreationTokens: 20_000,
          outputTokens: 90_000,
        }),
      ],
      "claude-opus-5-5",
    )
    expect(use?.used).toBe(412_000)
    expect(use?.window).toBe(1_000_000)
    expect(use?.warn).toBe(false)
  })

  test("keeps the use of a call that ends with a tool step", () => {
    // The mapper gives the input tokens to the first step of a call only, so
    // the last step of the call shows 0. The bar must not drop to empty.
    const use = contextUse(
      [
        stepStart(1),
        usage(1, { inputTokens: 2000, cacheReadTokens: 160_000 }),
        stepStart(2),
        usage(2, { outputTokens: 400 }),
      ],
      "claude-haiku-5-5",
    )
    expect(use?.used).toBe(162_000)
    // 162k of 200k is 81%: the warning color.
    expect(use?.warn).toBe(true)
  })

  test("leaves out a step of a subagent, which reads another context", () => {
    const use = contextUse(
      [
        stepStart(1),
        usage(1, { inputTokens: 50_000 }),
        stepStart(2, "toolu_agent"),
        usage(2, { inputTokens: 9000 }),
      ],
      "claude-opus-5-5",
    )
    expect(use?.used).toBe(50_000)
  })
})

describe("Spent", () => {
  // Thread protocol issue 16: a tail of a 30-turn thread showed the cost of
  // its 2 turns, and the number grew as each page loaded.
  test("a tail shows the spend of the whole thread", () => {
    const whole = { usd: 30, steps: 90 }
    // The tail holds the last 2 of 30 turns of $1.
    const tail = [cost(1, 29), cost(1, 30)]
    expect(threadSpent(whole, tail, true)).toEqual(whole)
    // A page loads: the number stays.
    expect(threadSpent(whole, [...tail, ...tail], true)).toEqual(whole)
    // A source with no `spent` waits for the page that reaches `seq` 1.
    expect(threadSpent(undefined, tail, true)).toBeNull()
  })
})

// Review of PR 505: a branch with no change at all said "Each change is
// committed.", and the panel said "No changes yet." before the first read.
describe("changesPanel", () => {
  type List = PlaceChanges["uncommitted"]
  const empty: List = { files: [], more: 0 }
  const one: List = {
    files: [{ path: "a.ts", added: 1, removed: 0 }],
    more: 0,
  }

  test("before the first read, the panel shows no empty text", () => {
    expect(changesPanel("reading")).toEqual({ reading: true })
  })

  test("the uncommitted view says committed only when the branch has changes", () => {
    const text = (branchFiles: List, view: "branch" | "uncommitted") => {
      const panel = changesPanel(
        { uncommitted: empty, branch: { ...branchFiles, base: "main" } },
        view,
      )
      return panel.reading ? null : panel.empty
    }
    expect(text(one, "uncommitted")).toBe("Each change is committed.")
    expect(text(empty, "uncommitted")).toBe("No changes yet.")
    expect(text(empty, "branch")).toBe("No changes yet.")
  })
})

describe("Stop of a child row", () => {
  test("names the turn of the summary, so a late click cannot stop the next turn", () => {
    expect(childStopTurn({ state: "running", turn: "turn-2" })).toBe("turn-2")
    expect(childStopTurn({ state: "waiting", turn: "turn-2" })).toBe("turn-2")
    // With no turn id the panel cannot send Stop (spec 5.7).
    expect(childStopTurn({ state: "running" })).toBeNull()
    // An idle child has nothing to stop, even with a turn left in its row.
    expect(childStopTurn({ state: "idle", turn: "turn-1" })).toBeNull()
  })
})

// A text reply has no step, and "0 steps" reads as a fault.
test("a count of no step shows no text", () => {
  expect(stepsText(0)).toBeNull()
  expect(stepsText(1)).toBe("1 step")
  expect(stepsText(9)).toBe("9 steps")
})

// The background tasks of the agent (thread screens issue 13).
describe("the task list", () => {
  test("a stopped task shows as stopping until the summary drops it, and then leaves", () => {
    const dev = {
      id: "t1",
      kind: "shell",
      description: "bun run dev",
      startedAt: 0,
    }
    const review = {
      id: "t2",
      kind: "agent",
      description: "Review the column",
      startedAt: 0,
    }
    const clicked = new Set(["t1"])
    // The receipt came, but the summary still lists the task.
    const waiting = keptStops(clicked, [dev, review])
    expect(
      taskRows([dev, review], waiting, 60_000).map((row) => row.stopping),
    ).toEqual([true, false])
    // The summary dropped it: no row, and no stop waits for it.
    const done = keptStops(waiting, [review])
    expect(done.size).toBe(0)
    expect(taskRows([review], done, 60_000).map((row) => row.id)).toEqual([
      "t2",
    ])
  })
})

// The bug: a staged edit in a closed folder kept the step on "Commit",
// whose dialog then listed 0 files, so Push never showed.
test("a place whose only uncommitted rows are in a closed folder shows the push step", () => {
  const closed = {
    added: 0,
    removed: 0,
    uncounted: true,
    unsearchable: true,
  } as const
  const changes = (
    files: PlaceChanges["uncommitted"]["files"],
  ): PlaceChanges => ({
    uncommitted: { files, more: 0 },
    ahead: 1,
    head: "c0ffee",
  })
  const step = (files: PlaceChanges["uncommitted"]["files"]) => {
    const found = gitStep(changes(files), {
      busy: false,
      openPullRequest: false,
      github: "signed_in",
    })
    return found.kind === "step" ? found.id : found.kind
  }

  expect(step([{ path: "sub/g.txt", ...closed }])).toBe("git-push")
  // A staged removal in a closed folder is in the dialog, so it commits.
  expect(step([{ path: "sub/g.txt", ...closed, stagedRemoval: true }])).toBe(
    "git-commit",
  )
})

// The bugs: "1 commit ahead of main" on main itself, and a branch name of
// the start of the thread on a detached HEAD.
test("the branch lines follow the read, not the start of the thread", () => {
  const none = { files: [], more: 0 }
  const place = { branch: "feat/old" }
  const lines = (changes: Partial<PlaceChanges>) =>
    branchLines({ uncommitted: none, ...changes }, place)
  const branch = { ...none, base: "origin/main", commits: 1 }

  expect(branchLines("reading", place)).toEqual({
    name: "feat/old",
    detail: "In the checkout",
  })
  expect(lines({ branch, current: "feat/new", linked: true })).toEqual({
    name: "feat/new",
    detail: "1 commit ahead of main · in a worktree",
  })
  expect(lines({ branch, current: "main" })?.detail).toBe(
    "1 commit ahead of origin/main · in the checkout",
  )
  expect(lines({ branch })?.name).toBeNull()
  // Git takes the branch off during a rebase, and puts it back at the end.
  expect(lines({ branch, rebasing: "feat/x" })?.none).toBe("Rebasing feat/x")
  // No git, so no branch, whatever the start said.
  expect(branchLines(undefined, place)).toBeNull()
})

// The bug: on main, the panel said "Nothing to ship." over changed files,
// because the runner gives no `head` there.
test("a place that takes no owner commit says why, only when it has work", () => {
  const files = [{ path: "split.ts", added: 2, removed: 1 }]
  const by = (changes: Partial<PlaceChanges>) => {
    const found = gitStep(
      { uncommitted: { files, more: 0 }, ...changes },
      { busy: false, openPullRequest: false, github: "signed_in" },
    )
    return found.kind === "blocked" ? found.by : found.kind
  }

  expect(by({ current: "main" })).toBe("base")
  // Git refuses `git switch -c` then, and a commit would lose the merge.
  expect(by({ current: "main", operation: "merge" })).toBe("operation")
  expect(by({ current: "fix", head: "c0ffee", operation: "merge" })).toBe(
    "operation",
  )
  expect(by({})).toBe("detached")
  expect(by({ current: "main", unborn: true })).toBe("unborn")
  expect(by({ current: "main", uncommitted: { files: [], more: 0 } })).toBe(
    "none",
  )
})

// The bug: with no `origin` on github.com, "Create PR" drafted a text for 8s
// and then refused. Only the commit can work there.
test("a place off GitHub gives the commit step only", () => {
  const files = [{ path: "split.ts", added: 2, removed: 1 }]
  const step = (changes: Partial<PlaceChanges>) => {
    const found = gitStep(
      {
        uncommitted: { files: [], more: 0 },
        branch: { files, more: 0, base: "main" },
        current: "fix/split",
        head: "c0ffee",
        ahead: 0,
        offGithub: true,
        ...changes,
      },
      { busy: false, openPullRequest: false, github: "signed_in" },
    )
    return found.kind === "step" ? found.id : found.kind
  }

  expect(step({ uncommitted: { files, more: 0 } })).toBe("git-commit")
  expect(step({ ahead: 1 })).toBe("none")
  expect(step({})).toBe("none")
})

// The bug: with `gh` signed out, "Create PR" drafted a text and then
// refused, and "Push" refused. Only the commit works with no sign-in.
test("a machine with no gh sign-in gives the commit step only", () => {
  const files = [{ path: "split.ts", added: 2, removed: 1 }]
  const step = (
    github: "signed_in" | "signed_out" | "missing" | "unknown",
    changes: Partial<PlaceChanges>,
  ) => {
    const found = gitStep(
      {
        uncommitted: { files: [], more: 0 },
        branch: { files, more: 0, base: "main" },
        current: "fix/split",
        head: "c0ffee",
        ahead: 0,
        ...changes,
      },
      { busy: false, openPullRequest: false, github },
    )
    return found.kind === "step" ? found.id : found.kind
  }

  for (const github of ["signed_out", "missing"] as const) {
    expect(step(github, { uncommitted: { files, more: 0 } })).toBe("git-commit")
    expect(step(github, { ahead: 1 })).toBe("none")
    expect(step(github, {})).toBe("none")
  }
  // A runner that says nothing of its sign-in keeps the steps.
  expect(step("unknown", {})).toBe("pr-create")
})
