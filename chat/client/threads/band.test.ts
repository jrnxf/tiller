import { expect, test } from "bun:test"

import { ownerOf, type OwnerInput } from "../owner-label"
import {
  OWNER_FALLBACK_CASES,
  OWNER_TABLE_CASES,
} from "../owner-label.fixtures"
import { bandOf, hasNews } from "./band"
import { needsYouSet } from "./needs-you"
import { gapSummary, lastResult, NOW, summary } from "./summaries.fixtures"

import type { SessionState } from "../../protocol"

const MINUTE = 60_000

// Bug: a row showed another word or age than the table of spec 5.9 gives.
test("the band model gives the status and the label of each state name", () => {
  const rows: [SessionState, number, string | null, string][] = [
    ["running", 4 * MINUTE, "4m", "Working 4m"],
    // No card known: the status claims no approval (the owner line says
    // "Waits for you").
    ["waiting", 22 * MINUTE, "Waiting 22m", "Waiting 22m"],
    ["failed", 26 * 60 * MINUTE, "Failed", "Failed 1d"],
    ["idle", 3 * 60 * MINUTE, "3h", "Done 3h"],
    // Bug: a turn that just ended said "0s".
    ["idle", 0, "now", "Done now"],
    ["ended", 2 * 24 * 60 * MINUTE, null, "Ended 2d"],
  ]
  for (const [state, ago, status, label] of rows) {
    const band = bandOf({
      summary: summary({ state, lastAt: NOW - ago }),
      seenSeq: 12,
      now: NOW,
    })
    expect({
      state,
      status: band.status?.text ?? null,
      label: band.label.text,
    }).toEqual({ state, status, label })
  }
  const approval = bandOf({
    summary: summary({ state: "waiting", lastAt: NOW - 22 * MINUTE }),
    seenSeq: 12,
    openCard: {
      kind: "approval",
      id: "a1",
      seq: 3,
      turn: null,
      toolName: "pr.open",
      question: "Wants to run pr.open",
      effect: "",
    },
    now: NOW,
  })
  expect(approval.status?.text).toBe("Approval 22m")
})

/** A summary that carries each field of a case input that a summary can carry. */
function summaryOf(input: OwnerInput) {
  return summary({
    state: input.state,
    seq: input.lastSeq ?? 0,
    ...(input.lastResult === undefined
      ? {}
      : {
          lastResult:
            input.lastResult === null
              ? null
              : { turn: "turn-1", at: NOW, ...input.lastResult },
        }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.lastCardAnswer === undefined
      ? {}
      : { lastCardAnswer: input.lastCardAnswer }),
    ...(input.pullRequests === undefined
      ? {}
      : { pullRequests: [...input.pullRequests] }),
    ...(input.gitWork === undefined ? {} : { gitWork: input.gitWork }),
  })
}

// Bug: the band filtered or rebuilt the owner label, so a row and the thread
// screen said different things.
test("part 3 of the band is the output of ownerOf for each case of both tables", () => {
  for (const [name, input] of [...OWNER_TABLE_CASES, ...OWNER_FALLBACK_CASES]) {
    const now = input.now ?? NOW
    const band = bandOf({
      summary: summaryOf(input),
      seenSeq: input.seenSeq ?? 0,
      openCard: input.openCard ?? null,
      now,
    })
    expect({ name, owner: band.owner }).toEqual({
      name,
      owner: ownerOf({ ...input, now }),
    })
  }
})

// Bug: a row with no pull request data throws.
test("a summary with no gap field gives the fallback of each part", () => {
  const band = bandOf({
    summary: summary({ title: "", state: "idle" }),
    seenSeq: 12,
    now: NOW,
  })
  expect(band.latest).toEqual({ text: "New thread", isTitle: true })
  // Part 2 is empty: "No changes yet" needs each kind of work.
  expect(band.work).toEqual([])
  expect([band.owner.label, band.label.text]).toEqual(["Done", "Done 1h"])

  const known = bandOf({ summary: gapSummary(), seenSeq: 12, now: NOW })
  expect(known.work).toEqual([{ kind: "none", text: "No changes yet" }])
  expect(known.latest.text).toBe("Ran bun test: 41 passed")
})

// Bug: the runner ends a failed turn in `idle`, and a row read it as failed
// with no data to say so.
test("a failed runner turn in the state idle, with only its summary, shows Done", () => {
  const band = bandOf({
    summary: summary({ state: "idle", seq: 20 }),
    seenSeq: 14,
    now: NOW,
  })
  expect([band.label.word, band.owner.who, band.owner.label]).toEqual([
    "Done",
    "none",
    "Done",
  ])
})

// Bug: a cut turn that waits showed "The run failed" with Retry, which
// starts the cut turn again.
test("a cut turn that waits gives Needs you with no Retry, also in the state failed", () => {
  for (const state of ["idle", "failed"] as const) {
    const band = bandOf({
      summary: gapSummary({
        state,
        lastResult: lastResult("error", "runner_restart_limit"),
      }),
      seenSeq: 0,
      now: NOW,
    })
    expect({
      state,
      label: band.owner.label,
      retry: band.owner.actions.some((action) => action.kind === "retry"),
    }).toEqual({ state, label: "Needs you", retry: false })
  }
})

// Bug: part 2 counted a closed pull request, or showed a failing one as ready.
test("part 2 sums two or more pull requests and gives a chip each", () => {
  const check = (name: string, state: "passed" | "failed" | "running") => ({
    name,
    state,
    startedAt: null,
    endedAt: null,
  })
  const pr = (number: number, more: Partial<Parameters<typeof base>[0]> = {}) =>
    base({ number, ...more })
  function base(more: {
    number: number
    state?: "open" | "merged" | "closed"
    checks?: ReturnType<typeof check>[]
    fixer?: "agent" | null
  }) {
    return {
      title: `#${more.number}`,
      state: more.state ?? "open",
      checks: more.checks ?? [],
      fixer: more.fixer ?? null,
      tries: 0,
      triesLimit: null,
      number: more.number,
    }
  }
  const band = bandOf({
    summary: gapSummary({
      state: "running",
      pullRequests: [
        pr(210, { state: "merged" }),
        pr(211, { state: "merged" }),
        pr(214, { checks: [check("e2e", "failed")], fixer: "agent" }),
        pr(215, { checks: [check("lint", "running")] }),
        pr(216, { checks: [check("test", "passed")] }),
        pr(217, { state: "closed" }),
      ],
    }),
    seenSeq: 12,
    now: NOW,
  })
  const [line] = band.work
  expect(line?.kind === "pull-requests" ? line.text : null).toBe(
    "5 PRs · 2 merged · 1 failing · 1 checking · 1 ready",
  )
  expect(
    line?.kind === "pull-requests"
      ? line.chips.map((chip) => [chip.number, chip.fixing, chip.text])
      : null,
  ).toEqual([
    [210, false, "Merged"],
    [211, false, "Merged"],
    [214, true, "Agent fixing e2e"],
    [215, false, "lint runs"],
    [216, false, "Ready to merge"],
  ])
})

// Bug: after a limit reset, the row still said "5h limit · resets 6:00 PM",
// counted as needs you, and its status said the turn was done.
test("a limit that stopped the turn holds until its reset time", () => {
  const resetsAt = NOW + 6 * 60 * MINUTE
  const limited = gapSummary({
    seenSeq: 12,
    lastResult: lastResult("error", "error_during_execution"),
    limit: { window: "five_hour", resetsAt: resetsAt / 1000 },
  })
  const at = (now: number) => {
    const band = bandOf({ summary: limited, seenSeq: 12, now })
    const thread = {
      source: "runner",
      place: "mac",
      summary: limited,
    } as const
    const needsYou = needsYouSet([thread], {
      marks: { seen: {}, snoozes: {} },
      now,
    })
    return [
      band.status?.text,
      band.label.text,
      band.owner.text,
      needsYou.has(limited.id),
    ]
  }
  const machine = process.env.TZ
  process.env.TZ = "UTC"
  try {
    expect(at(resetsAt - 1)).toEqual([
      "6h",
      "Limit 6h",
      "5h limit · resets 6:00 PM",
      true,
    ])
    expect(at(resetsAt)).toEqual([
      "Failed",
      "Failed 7h",
      "The run failed",
      false,
    ])
  } finally {
    if (machine === undefined) delete process.env.TZ
    else process.env.TZ = machine
  }
})

// Bug: a turn that the owner stopped, a quiet run of an automation or a
// result that the owner read stays bright in the sidebar as a new result.
test("only a request or an unread result is news", () => {
  const passed = lastResult("success", "")
  const unread = { state: "idle", seq: 9, workSeq: 9 } as const
  const rows: [string, Parameters<typeof summary>[0], number, boolean][] = [
    ["an unread result", { ...unread, lastResult: passed }, 4, true],
    ["a read result", { ...unread, lastResult: passed }, 9, false],
    [
      "a stopped turn",
      { ...unread, lastResult: { ...passed, cancelled: true } },
      4,
      false,
    ],
    [
      "a quiet run",
      { ...unread, needsYou: false, lastResult: { ...passed, quiet: true } },
      4,
      false,
    ],
    ["a running turn", { ...unread, state: "running" }, 4, false],
    ["a request that the owner read", { ...unread, state: "waiting" }, 9, true],
  ]
  for (const [name, fields, seenSeq, news] of rows) {
    expect({ name, news: hasNews(summary(fields), seenSeq) }).toEqual({
      name,
      news,
    })
  }
})
