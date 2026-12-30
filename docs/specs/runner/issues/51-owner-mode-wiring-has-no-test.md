# The line that passes the owner mode to the driver has no test

Status: closed with no test. The test scores 40 of 100, under the bar of 60. Found in the review of PR 772.

## The score

The bug: "an owner plan mode does not reach the driver from the runner start". Score: 40 of 100. The bar of 60 comes from this issue (section "Tests"), which borrows it from the browser test rule of `docs/testing.md`.

- The risk is one line of wiring: the `ownerMode` option that `runner/main.ts` passes to `makeClaudeDriver`. A rename of the `ownerMode` field of the settings already fails typecheck. Only a deletion of the line, or a wrong constant, goes past it.
- A test at the level that proves it needs one of two things. The first is an export of the driver options of `main.ts` that only the test uses: production code that exists for a test. The second is a full runner start with a fake Claude Code that calls `ExitPlanMode` in a plan-mode thread. That test costs seconds per run and adds the timing of a process start.
- The driver rule itself has its test: the driver refuses `ExitPlanMode` when `ownerMode` gives the plan mode and `ownerAsks` says that no owner asks (`runner/mcp/server.test.ts`).

A cheaper guard is open, if the owner wants one: make `ownerMode` a required field of the Claude driver config. Then a deletion of the line fails typecheck. Each `makeClaudeDriver` call in the tests must then pass it.

Spec: [the runner](../spec.md), section 5.3, the driver.

## What happens

`runner/main.ts:394` passes the owner mode to the Claude driver: `ownerMode: () => settings().ownerMode ?? ""`. The driver reads it to refuse `ExitPlanMode` in a thread that the owner set to plan mode, but only when no owner asks: no message of the owner started or steered the turn (`ownerAsks`). In a turn of the owner, a plan card opens (`runner/drivers/claude/driver.ts:1013-1023`).

No test runs this line of `main.ts`. `runner/mcp/server.test.ts:824` has a copy of the same line in its own setup, so a break in `main.ts` does not fail it.

## Why

If the line goes or reads the wrong field, the driver gets no owner mode. Then an agent can leave a plan mode that the owner set, and no test fails.

## What to do

1. Score the test first, by the repo rule in `docs/testing.md`. A test that scores under 60 is not added.
2. If it scores 60 or more, add a test that builds the driver options through the code of `main.ts`, not a copy.
3. If it scores under 60, close this issue with no test, and say the score.

## Acceptance check

- The score is written in the pull request or in this file.
- `bun preflight` passes.

## Tests

Score the test first. The bug name to score is "an owner plan mode does not reach the driver from the runner start". Under 60 of 100, do not add it.

## Dependencies

None.

<!--
Sources of each fact:
- The wiring line: read, runner/main.ts:308 on origin/main 78884c641.
- The driver reads ownerMode for ExitPlanMode: read, runner/drivers/claude/driver.ts:682-693 on origin/main 78884c641.
- server.test.ts copies the line: read, runner/mcp/server.test.ts:736 on origin/main 78884c641.
- No other test names ownerMode in runner/: read, a search of runner/ tests on origin/main 78884c641.
-->
