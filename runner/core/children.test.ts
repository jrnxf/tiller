import { expect, test } from "bun:test"

import { causeId } from "../tools/ids"
import { makeChildren } from "./children"

import type { Command, Entry, ThreadSummary } from "@jrnxf/tiller/chat/protocol"

const parent = "00000000-0000-4000-8000-000000000001"
const child = "00000000-0000-4000-8000-000000000002"

function summary(id: string, extra: Partial<ThreadSummary> = {}) {
  return { id, state: "idle", ...extra } as ThreadSummary
}

/** A stored tool call of the parent whose output quotes a wait result. */
function toolCall(toolName: string, at: number): Entry[] {
  const toolUseId = `toolu_${toolName}`
  const output = JSON.stringify({
    timedOut: false,
    threads: [{ thread: child, title: "Fix", state: "idle", answer: "Done." }],
  })
  return [
    {
      seq: 1,
      at,
      turn: "p1",
      event: { type: "step.start", step: 1, kind: "tool", toolName, toolUseId },
    },
    {
      seq: 2,
      at: at + 1,
      turn: "p1",
      event: {
        type: "tool.result",
        step: 1,
        toolUseId,
        isError: false,
        output,
      },
    },
  ] as Entry[]
}

/** A stored end of a turn of the child. */
function result(seq: number, at: number, turn: string): Entry {
  const event = { type: "result", status: "success", subtype: "success" }
  return { seq, at, turn, event: { ...event, text: "Done." } } as Entry
}

async function recovered(
  parentLog: Entry[],
  childLog = [result(1, 10, "c1")],
  startSeq = 1,
): Promise<Command[]> {
  const sent: Command[] = []
  const children = makeChildren({
    threads: () => [summary(parent), summary(child, { parent, title: "Fix" })],
    log: (thread) => (thread === child ? childLog : parentLog),
    command: (command) => {
      sent.push(command)
      return Promise.resolve({ command: command.id, state: "accepted" })
    },
    hasReceipt: () => false,
    startsLater: () => false,
    note: () => {},
  })
  await children.recover(new Map([[child, startSeq]]))
  return sent
}

// Bug: the start found a wait of the parent by the text of any tool output,
// so a Bash call that printed a wait result hid the lost notice of a child.
test("a tool output that quotes a wait result swallows a lost notice", async () => {
  expect(await recovered(toolCall("Bash", 20))).toHaveLength(1)
  expect(await recovered(toolCall("mcp__thread__wait", 20))).toHaveLength(0)
})

// Bug: the start compared the time of a child result with the clock of the
// start, so a clock that stepped back before the restart (NTP, a manual
// change) hid the lost notice, and the parent never heard of the end.
test("a clock that steps back before a start keeps the lost notice", async () => {
  const hour = 3_600_000
  const t = 1_767_225_600_000
  // c1 ended before the crash. The clock then stepped back 1h, and c2 ended
  // after this start, with its own notice.
  const log = [result(1, t, "c1"), result(2, t - hour + 50, "c2")]
  const sent = await recovered([], log, 1)
  expect(sent.map((one) => one.id)).toEqual([causeId(`notice:${child}:c1`)])
})

// Bug: a turn that opened for the card of a sub-agent told the parent that the
// child finished, and hid the lost notice of the turn before it.
test("the card of a sub-agent of a child sends the parent a notice", async () => {
  const card = (seq: number, type: string) =>
    ({ seq, at: 20, turn: "c2", event: { type, origin: "approval" } }) as Entry
  const log = [
    result(1, 10, "c1"),
    card(2, "run.start"),
    card(3, "approval"),
    result(4, 30, "c2"),
  ]
  const sent = await recovered([], log, 4)
  expect(sent.map((one) => one.id)).toEqual([causeId(`notice:${child}:c1`)])
})

// Bug: the start compared the time of a stored wait of the parent with the
// time of the child result, so after a clock step back an older wait, which
// gave an earlier turn, hid the lost notice of the last turn.
test("an older wait hides the lost notice after a clock step back", async () => {
  const hour = 3_600_000
  const t = 1_767_225_600_000
  // c1 ended, then the clock stepped back 1h, and c2 ended before the crash.
  const log = [result(1, t, "c1"), result(2, t - hour, "c2")]
  // A wait result names the last turn that ended, or no turn (an older
  // runner stored it).
  const wait = (at: number, turn?: string) => {
    const one = { thread: child, state: "idle", answer: "Done." }
    const threads = [turn === undefined ? one : { ...one, turn }]
    const output = JSON.stringify({ timedOut: false, threads })
    const toolUseId = "toolu_wait"
    const toolName = "mcp__thread__wait"
    return [
      {
        seq: 1,
        at,
        turn: "p1",
        event: { type: "step.start", toolName, toolUseId },
      },
      {
        seq: 2,
        at,
        turn: "p1",
        event: { type: "tool.result", toolUseId, output },
      },
    ] as Entry[]
  }
  const notices = async (parentLog: Entry[]) =>
    (await recovered(parentLog, log, 2)).map((one) => one.id)
  const c2 = causeId(`notice:${child}:c2`)
  expect(await notices(wait(t + 10, "c1"))).toEqual([c2])
  expect(await notices(wait(t - hour + 10, "c2"))).toEqual([])
  // A wait with no turn falls back to the time of its result.
  expect(await notices(wait(t - hour - 10))).toEqual([c2])
  expect(await notices(wait(t - hour + 10))).toEqual([])
})

// Bug: "Send now" in a child told the agent of the parent "was stopped: (no
// answer)" while the child went on with the message.
test("a turn of a child that Send now cut sends no notice", async () => {
  const cut = (cause: string): Entry[] => {
    const event = { type: "run.cancel", from: "running", step: null, cause }
    const end = { type: "result", status: "error", subtype: "stopped" }
    return [
      { seq: 1, at: 10, turn: "c1", event },
      { seq: 2, at: 11, turn: "c1", event: end },
      { seq: 3, at: 12, turn: "c2", event: { type: "user.message" } },
    ] as Entry[]
  }
  expect(await recovered([], cut("send_now"), 2)).toHaveLength(0)
  expect(await recovered([], cut("stop"), 2)).toHaveLength(1)

  // Bug: the turn of a card of a sub-agent passed for the turn of the message.
  // The message could not start, and the parent never heard of the stop.
  const card = ["run.start", "approval", "result"].map((type, index) => ({
    seq: 3 + index,
    at: 12 + index,
    turn: "c2",
    event: { type, origin: "approval", status: "success" },
  })) as Entry[]
  const log = [...cut("send_now").slice(0, 2), ...card]
  expect(await recovered([], log, 5)).toHaveLength(1)
})
