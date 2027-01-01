import {
  initialThreadLog,
  reduceThreadLog,
  threadTurns,
  type StreamStep,
  type ThreadLog,
} from "@jrnxf/tiller/chat/client"
import { isStored } from "@jrnxf/tiller/chat/protocol"
import { createEventMapper } from "@jrnxf/tiller/chat/server"
// The diff of an Edit in a runner thread, from a recorded Claude run played
// through the event mapper of the runner's Claude driver (notes issue 05).
import { stepDiff } from "@shared/thread/step-diff"
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { stepPlace } from "./step-file"

import type { SDKMessage as SdkMessage } from "@anthropic-ai/claude-agent-sdk"

type Body = { type: string } & Record<string, unknown>

/** The log of a thread in `/work/repo` that ran `sandbox-builtins`. */
function recordedThread(): ThreadLog {
  const recording = readFileSync(
    join(
      import.meta.dir,
      "..",
      "..",
      "..",
      "..",
      "tests",
      "fixtures",
      "sdk",
      "sandbox-builtins.jsonl",
    ),
    "utf8",
  )
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as SdkMessage)
  let at = 0
  const mapper = createEventMapper({ now: () => (at += 100) })
  const bodies: Body[] = [
    {
      type: "thread.start",
      runner: "runner-1",
      place: { folder: "/work/repo" },
      provider: "claude",
      model: "claude-sonnet-5-5",
      permissionMode: "default",
    },
    { type: "user.message", text: "Fix sum() and write a note" },
  ]
  for (const sdk of recording) {
    for (const event of mapper.map(sdk)) {
      if (!isStored(event)) continue
      const { seq: _seq, ...body } = event
      bodies.push(body)
    }
  }
  return bodies.reduce((log, body, index) => {
    // One entry frame as the runner sends it: seq, loggedAt and turnId.
    const event: Body = {
      ...body,
      seq: index + 1,
      loggedAt: index * 100,
      ...(index === 0 ? {} : { turnId: "a" }),
    }
    return reduceThreadLog(log, {
      type: "frame",
      frame: { type: "event", cursor: `log:${index + 1}`, event },
    })
  }, initialThreadLog())
}

function stepsOf(log: ThreadLog): StreamStep[] {
  return threadTurns({ log, now: 600_000 }).flatMap((turn) =>
    turn.steps.map((each) => each.step),
  )
}

describe("the diff of a step in a runner thread", () => {
  // Bug: the thread view read the diff of a step only with the output format
  // `diff`, which the platform service sets and the runner never does. So no
  // Edit or Write row of a runner thread opened a diff.
  test("an Edit from a runner log, with no output format, gets its diff", () => {
    const log = recordedThread()
    const edit = stepsOf(log).find((step) => step.toolName === "Edit")
    expect(edit?.format).toBeNull()
    const diff = edit === undefined ? null : stepDiff(edit)
    expect(diff?.view.lines).toContainEqual({
      kind: "added",
      text: "  return a + b",
      line: expect.any(Number),
    })
  })

  // Risk: a cut input holds only the start of the old and new text, so a
  // diff built from it shows lines the file never had. The row must keep
  // the action that opens the whole call, unless the result has the diff.
  test("an Edit with a cut input and no result diff gets no diff", () => {
    const edit = stepsOf(recordedThread()).find(
      (step) => step.toolName === "Edit",
    )
    expect(edit).toBeDefined()
    if (edit === undefined) return
    const cuts = [{ path: ["input", "new_string"], bytes: 90_000, file: null }]
    const { resultDiff: _resultDiff, ...noResult } = edit
    expect(stepDiff({ ...noResult, cuts })).toBeNull()
    const resultDiff = "@@ -1,1 +1,1 @@\n-a\n+b\n"
    expect(stepDiff({ ...noResult, cuts, resultDiff })).not.toBeNull()
  })

  // Bug: the anchor stored the absolute path of the file. Notes spec 5.4
  // asks for the path from the root of the place, and an anchor stays in the
  // log for good.
  test("the anchor of a diff note names the file from the root of the place", () => {
    const log = recordedThread()
    const edit = stepsOf(log).find((step) => step.toolName === "Edit")
    const place =
      edit === undefined
        ? null
        : stepPlace(log.entries, edit.toolUseId, "/work/repo/src/sum.ts")
    expect(place?.file).toBe("src/sum.ts")
    expect(place?.oldFile).toBe("src/sum.ts")
  })
})
