import { describe, expect, test } from "bun:test"

import { failureView, firstCommand, type RunFailure } from "./failure"

const said =
  "The feeds key is empty, so there is nothing to read. Add feed URLs with `tiller store set daily-digest feeds '[...]'`."

function failure(overrides: Partial<RunFailure>): RunFailure {
  return {
    kind: null,
    message: "timed out",
    detail: null,
    step: 4,
    ...overrides,
  }
}

describe("firstCommand", () => {
  test("gives the first code span of the text", () => {
    expect(firstCommand(said)).toBe(
      "tiller store set daily-digest feeds '[...]'",
    )
    expect(firstCommand("Run `a` then `b`.")).toBe("a")
    expect(firstCommand("No command here.")).toBeNull()
    expect(firstCommand("Empty `` span.")).toBeNull()
    expect(firstCommand("Two\n`lines`x`")).toBe("lines")
    expect(firstCommand(null)).toBeNull()
  })
})

describe("failureView", () => {
  test("a run with no valid result quotes the model and offers only a new start", () => {
    const view = failureView(
      failure({
        kind: "result",
        message: said,
        detail:
          "The run ended with error_max_structured_output_retries: too many tries",
      }),
    )
    expect(view.said).toBe(said)
    expect(view.command).toBe("tiller store set daily-digest feeds '[...]'")
    // The failed step shows the error of the SDK, not the words of the model.
    expect(view.stepError).toContain("error_max_structured_output_retries")
    // The same input fails again, so a retry from the step cannot pass.
    expect(view.fromStep).toBe(false)
  })

  test("a failed tool call offers a retry from its step", () => {
    const view = failureView(failure({ kind: "tool", message: "HTTP 500" }))
    expect(view.said).toBeNull()
    expect(view.command).toBeNull()
    expect(view.stepError).toBe("HTTP 500")
    expect(view.fromStep).toBe(true)
  })

  test("only a failure at a step has a retry from that step", () => {
    const cases = [
      { kind: "tool", step: 4, fromStep: true },
      { kind: null, step: 2, fromStep: true },
      { kind: null, step: null, fromStep: false },
      { kind: "platform", step: null, fromStep: false },
      { kind: "start", step: null, fromStep: false },
      { kind: "init_tools", step: null, fromStep: false },
      // A run that could not start has nothing to reuse, even with a step.
      { kind: "start", step: 3, fromStep: false },
      { kind: "init_tools", step: 3, fromStep: false },
      { kind: "result", step: 3, fromStep: false },
      // A child that exited at startup ran no step, so nothing is kept.
      { kind: "process", step: null, fromStep: false },
      { kind: "process", step: 2, fromStep: true },
    ] as const
    for (const { kind, step, fromStep } of cases) {
      expect({
        kind,
        step,
        fromStep: failureView(failure({ kind, step })).fromStep,
      }).toEqual({ kind, step, fromStep })
    }
  })
})

// The bug: the web offers "Retry from step" for a run whose volume is gone
// or over its disk limit, and the owner gets a 409 from the API.
describe("a failed run with a workspace", () => {
  test("offers the retry from the step only when its volume can be copied", () => {
    expect(failureView(failure({ kind: "tool", copy: "ok" })).fromStep).toBe(
      true,
    )
    for (const copy of ["gone", "over_limit"] as const) {
      const view = failureView(failure({ kind: "tool", copy }))
      expect(view.fromStep).toBe(false)
      expect(view.stepError).toBe("timed out")
    }
    // A kind that never offers the step keeps its own words.
    expect(failureView(failure({ kind: "result", copy: "gone" })).label).toBe(
      "No valid result",
    )
  })
})
