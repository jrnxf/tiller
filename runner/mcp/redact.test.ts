import { expect, test } from "bun:test"

import { approvalAsk, questionPlan } from "../drivers/codex/asks"
import { noTokens } from "../drivers/codex/map"
import { recordingSink } from "../drivers/contract"
import { stoppedResult } from "../queue/types"
import { redactedSink } from "./redact"
import { makeTokenRegistry } from "./registry"

import type { DeltaEvent, ResultEvent } from "@jrnxf/tiller/chat/protocol"

const success: ResultEvent = {
  type: "result",
  status: "success",
  subtype: "success",
  stopReason: null,
  terminalReason: null,
  totalCostUsd: null,
  costIsEstimate: true,
  usage: noTokens(),
  text: null,
  structuredOutput: null,
  errors: [],
}

// Bug: an agent writes the token of its thread, its driver sends it in two
// live deltas, and each client gets the whole token, as neither delta holds
// all of it to redact. A tail that the sink holds back must still reach the
// client, after a stop as after the end of the step.
test.each([
  ["a text, cut by a stop", "text.delta"],
  ["a command, up to its input", "command.delta"],
] as const)(
  "a token in two live deltas of %s never reaches a client",
  async (_, type) => {
    const registry = makeTokenRegistry()
    const token = registry.issue("thread-a")
    const record = recordingSink()
    const sink = redactedSink(record.sink, {
      urls: { thread: "", pr: "", chat: "", automations: "" },
      token,
      redact: registry.redact,
    })
    const parts = [
      `curl -H 'Bearer ${token.slice(0, 20)}`,
      `${token.slice(20)}' x`,
    ]
    let at = 0
    for (const text of parts) {
      const delta: DeltaEvent =
        type === "text.delta"
          ? { type, step: 1, text, stored: false }
          : { type, step: 1, toolUseId: "u1", at, text, stored: false }
      sink.live("turn-1", delta)
      at += text.length
    }
    if (type === "command.delta") {
      sink.event("turn-1", {
        type: "tool.input",
        step: 1,
        toolUseId: "u1",
        toolName: "Bash",
        input: {},
      })
    }
    // The result of a stop, as each driver ends a stopped turn.
    sink.ended("turn-1", { result: stoppedResult(success) })
    // What a client shows: the texts joined, and a command delta only where
    // its offset meets the text so far.
    let shown = ""
    for (const call of record.calls) {
      if (call.kind !== "live") continue
      const delta = call.delta
      if (delta.type === "command.delta" && delta.at !== shown.length) continue
      shown += "text" in delta ? delta.text : ""
    }
    expect(shown).toBe("curl -H 'Bearer [redacted]' x")
  },
)

// Bug: an ACP tool output that changes sends a cut, and the sink held back
// the last word of it. That tail went out later with the cut flag too, so
// each client replaced the whole output with the last word.
test("the held tail of a cut tool output adds to it", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token: registry.issue("thread-a"),
    redact: registry.redact,
  })
  const output = (text: string, cut?: true): DeltaEvent => ({
    type: "tool.output",
    step: 1,
    toolUseId: "u1",
    text,
    ...(cut ? { cut } : {}),
    stored: false,
  })
  sink.live("turn-1", output("old output"))
  sink.live("turn-1", output("new output abc", true))
  sink.ended("turn-1", { result: stoppedResult(success) })
  // What a client shows: a cut replaces the output, other parts add to it.
  let shown = ""
  for (const call of record.calls) {
    if (call.kind !== "live" || call.delta.type !== "tool.output") continue
    shown = call.delta.cut === true ? call.delta.text : shown + call.delta.text
  }
  expect(shown).toBe("new output abc")
})

// Bug: a stored event held only a piece of the token of its thread, as a
// tool result that a size limit cut through the token, or the end of an
// output whose start went out live. The redact finds only a whole token,
// so the piece went out raw, while a live delta marks it.
test("a piece of the token at an edge or a cut of a stored event is marked", () => {
  const registry = makeTokenRegistry()
  const token = registry.issue("thread-a")
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
    redact: registry.redact,
  })
  const outputs = [
    `curl -H 'Bearer ${token.slice(0, 20)}`,
    `${token.slice(20)}' x`,
    `curl -H 'Bearer ${token.slice(0, 20)}… (cut, 30 more characters)`,
    `Bearer ${token.slice(0, 20)}\n[… 2 KB cut …]\n${token.slice(30)}' x`,
    // A run of 6 or more that other text touches on both sides is marked too.
    `the id=${token.slice(4, 12)}; is marked`,
  ]
  for (const [at, output] of outputs.entries()) {
    sink.event("turn-1", {
      type: "tool.result",
      step: 1,
      toolUseId: `u${at}`,
      isError: false,
      output,
    })
  }
  const stored = record.calls.flatMap((call) =>
    call.kind === "event" && call.event.type === "tool.result"
      ? [call.event.output]
      : [],
  )
  expect(stored).toEqual([
    "curl -H 'Bearer [redacted]",
    "[redacted]' x",
    "curl -H 'Bearer [redacted]… (cut, 30 more characters)",
    "Bearer [redacted]\n[… 2 KB cut …]\n[redacted]' x",
    "the id=[redacted]; is marked",
  ])
})

// Bug: the sink ran the redact on the JSON text of a value. A token that
// starts with n, wrapped after its first character, puts `\n` and the rest
// of the token in the JSON. The redact took that for a whole token and
// wrote `\[redacted]`, which is not JSON, so the event threw in the sink.
test("a token wrapped after its first character does not break an event", () => {
  const token = `n${"Q7x".repeat(14)}`
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
  })
  const output = `token: ${token.slice(0, 1)}\n${token.slice(1)}\nnext ${token}`
  sink.event("turn-1", {
    type: "tool.result",
    step: 1,
    toolUseId: "u1",
    isError: false,
    output,
  })
  const stored = record.calls.flatMap((call) =>
    call.kind === "event" && call.event.type === "tool.result"
      ? [call.event.output]
      : [],
  )
  // The event goes out, and the whole token in it is marked.
  expect(stored).toHaveLength(1)
  expect(stored[0]).toEndWith("\nnext [redacted]")
})

// Bug: a command delta jumps past a gap in the middle of a token. The sink
// sends the start of the token that it held back, and the delta after the
// gap starts with the rest. Neither part holds the whole token, so both went
// out raw.
test("a token cut by a gap in a command reaches no client in either part", () => {
  const registry = makeTokenRegistry()
  const token = registry.issue("thread-a")
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
    redact: registry.redact,
  })
  const command = (at: number, text: string): DeltaEvent => ({
    type: "command.delta",
    step: 1,
    toolUseId: "u1",
    at,
    text,
    stored: false,
  })
  const start = `curl -H 'Bearer ${token.slice(0, 20)}`
  sink.live("turn-1", command(0, start))
  sink.live("turn-1", command(start.length + 3, token.slice(23, 30)))
  sink.live("turn-1", command(start.length + 10, `${token.slice(30)}' x`))
  sink.ended("turn-1", { result: stoppedResult(success) })
  // Each part of the token is marked, and the rest of the text stays.
  const texts = record.calls.flatMap((call) =>
    call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
  )
  expect(texts.join("")).toBe("curl -H 'Bearer [redacted]' x")
})

// Bug: a gap after a mark dropped the held tail, and the sink still sent a
// frame with no text (PR 636, re-check 3).
test("a command gap after a mark sends no empty frame", () => {
  const registry = makeTokenRegistry()
  const token = registry.issue("thread-a")
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
    redact: registry.redact,
  })
  const command = (at: number, text: string): DeltaEvent => ({
    type: "command.delta",
    step: 1,
    toolUseId: "u1",
    at,
    text,
    stored: false,
  })
  const start = `curl -H 'Bearer ${token.slice(0, 20)}`
  sink.live("turn-1", command(0, start))
  sink.live("turn-1", command(start.length + 3, token.slice(23, 30)))
  sink.live("turn-1", command(start.length + 13, `${token.slice(33)}' x`))
  sink.ended("turn-1", { result: stoppedResult(success) })
  const texts = record.calls.flatMap((call) =>
    call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
  )
  expect(texts).not.toContain("")
  expect(texts.join("")).toBe("curl -H 'Bearer [redacted]' x")
})

// Bug: a short piece of a token after each break waited whole in the tail,
// and the check at the next break saw only that piece. A break every few
// characters sent the whole token raw, 5 characters at a time. A break
// after every character still showed 36 of its 43 characters between marks.
test("a token split by a break every few characters shows 5 raw characters at most", () => {
  for (const size of [1, 2, 3, 4, 5, 6, 7]) {
    const registry = makeTokenRegistry()
    const token = registry.issue("thread-a")
    const record = recordingSink()
    const sink = redactedSink(record.sink, {
      urls: { thread: "", pr: "", chat: "", automations: "" },
      token,
      redact: registry.redact,
    })
    const text = (part: string): DeltaEvent => ({
      type: "text.delta",
      step: 1,
      text: part,
      stored: false,
    })
    sink.live("turn-1", text("Bearer "))
    for (let at = 0; at < token.length; at += size) {
      sink.live("turn-1", text(token.slice(at, at + size)))
      // A stored event of the step sends the tail that waits.
      sink.event("turn-1", {
        type: "tool.input",
        step: 1,
        toolUseId: `u${at}`,
        toolName: "Bash",
        input: {},
      })
    }
    sink.live("turn-1", text(" x"))
    sink.ended("turn-1", { result: stoppedResult(success) })
    const shown = record.calls
      .flatMap((call) =>
        call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
      )
      .join("")
    // The text around the token stays, and at most 5 raw characters of the
    // token go out before the mark.
    expect(shown).toMatch(/^Bearer [A-Za-z0-9_~-]{0,5}\[redacted\] x$/)
  }
})

// Bug: the agent wrote the mark text itself, with no token, and the sink
// took it for its own mark. It dropped the word after it at the next break,
// as if the word were the rest of a token.
test("plain text after a mark that the agent wrote stays", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token: registry.issue("thread-a"),
    redact: registry.redact,
  })
  const text = (part: string): DeltaEvent => ({
    type: "text.delta",
    step: 1,
    text: part,
    stored: false,
  })
  sink.live("turn-1", text("The log keeps [redacted]"))
  sink.live("turn-1", text("s"))
  // A stored event of the step sends the tail that waits.
  sink.event("turn-1", {
    type: "tool.input",
    step: 1,
    toolUseId: "u1",
    toolName: "Bash",
    input: {},
  })
  sink.live("turn-1", text(" only"))
  sink.ended("turn-1", { result: stoppedResult(success) })
  const shown = record.calls
    .flatMap((call) =>
      call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
    )
    .join("")
  expect(shown).toBe("The log keeps [redacted]s only")
})

test("a token after a break with token characters glued to its end is marked", () => {
  const registry = makeTokenRegistry()
  const token = registry.issue("thread-a")
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
    redact: registry.redact,
  })
  const text = (part: string): DeltaEvent => ({
    type: "text.delta",
    step: 1,
    text: part,
    stored: false,
  })
  sink.live("turn-1", text(`Bearer ${token.slice(0, 2)}`))
  // A stored event of the step sends the tail that waits.
  sink.event("turn-1", {
    type: "tool.input",
    step: 1,
    toolUseId: "u1",
    toolName: "Bash",
    input: {},
  })
  sink.live("turn-1", text(`${token.slice(2)}x`))
  sink.ended("turn-1", { result: stoppedResult(success) })
  const shown = record.calls
    .flatMap((call) =>
      call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
    )
    .join("")
  expect(shown).toBe(`Bearer ${token.slice(0, 2)}[redacted]x`)
})

// Bug: a background task named the token of its thread in its command, and
// the task list of the summary sent it to each client (review of PR 600).
test("a task description that holds the token reaches no client", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const token = registry.issue("thread-a")
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
    redact: registry.redact,
  })
  const description = `curl -H 'Bearer ${token}' x`
  sink.tasks([{ id: "t1", kind: "shell", description, startedAt: 0 }])
  expect(record.calls.map((c) => c.kind)).toEqual(["tasks"])
  expect(JSON.stringify(record.calls)).not.toContain(token)
})

// Bug: a Codex approval cut a long command through the token, and each
// client got the start of the token in the title, as the redact finds only
// a whole token (review of PR 657).
test("a token cut by an approval cap leaves no raw piece", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const token = registry.issue("thread-a")
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
    redact: registry.redact,
  })
  // The title keeps 194 characters of the command, so the cap cuts the
  // token after its 18th character.
  const command = `echo ${"word ".repeat(34)}${token} x`
  const asked = approvalAsk(
    "item/commandExecution/requestApproval",
    { turnId: "t1", itemId: "c1", command: `${command}‮` },
    () => ({ step: null, item: null }),
    "/repo",
  )
  if (asked === null || !("ask" in asked)) throw new Error("No card.")
  void sink.approval("turn-1", asked.ask)
  const sent = JSON.stringify(record.calls)
  for (let at = 0; at + 6 <= token.length; at++) {
    expect(sent).not.toContain(token.slice(at, at + 6))
  }
})

test("a token cut by a question label cap leaves no raw piece", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const token = registry.issue("thread-a")
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
    redact: registry.redact,
  })
  // A label keeps 200 characters, so the cap cuts the token.
  const { plan } = questionPlan({
    turnId: "t1",
    itemId: "q1",
    questions: [
      {
        id: "pick",
        header: "Pick",
        question: "Which one?",
        isSecret: false,
        options: [
          { label: `${"k".repeat(180)} ${token}`, description: "One." },
          { label: "Other", description: "Two." },
        ],
      },
    ],
  })
  if (plan === null) throw new Error("No plan.")
  void sink.question("turn-1", {
    step: null,
    toolUseId: plan.itemId,
    questions: plan.shown,
  })
  const sent = JSON.stringify(record.calls)
  for (let at = 0; at + 6 <= token.length; at++) {
    expect(sent).not.toContain(token.slice(at, at + 6))
  }
})

// The grid of the redact rule. Each text is a start, a piece of the token, an
// escape that a delta break cuts in two, and an end. Each text is split at
// every character, and at the split each end of a held tail runs. Two fixed
// tokens keep the grid deterministic: a random one, and one whose windows
// repeat and overlap.
const gridTokens = [
  "pY1UYrztFnzW0FvoA8c6ykSlnihSNwdKBK32QFBtgRR",
  `${"Q7x".repeat(7)}-${"Zp9".repeat(7)}`,
]

// A colour code with 142 parameter bytes, more than any hold cap.
const longColour = `\u001b[${"1;".repeat(70)}31m`
const gridStarts = ["", "\n", "id=", "\u001b[1m", longColour, "\\n", "TOKENs"]

// The piece of the token in each text: the longest that stays, the
// shortest that is marked, and a whole token, longer than the held tail.
// The named rows below hold two pieces glued.
function gridPieces(token: string): string[] {
  return [token.slice(0, 5), token.slice(0, 6), token]
}

// Each escape, cut in two by the split that falls between its parts.
const gridEscapes: readonly (readonly [string, string])[] = [
  ["\\", "n"],
  ["\\u", "0041"],
  ["\\u0", "041"],
  ["\\u00e", "9"],
  ["\u001b", "[1m"],
  ["\u001b[", "1m"],
  ...[4, 14, 64, 130].map(
    (size) => [`\u001b[${"1".repeat(size)}`, "m"] as const,
  ),
  ["\\n\\", "t"],
  ["", ""],
  [" ", ""],
]

// What ends the held tail at the split, in four groups that the sink
// treats alike: nothing, a forced send, a command gap that moves the offset
// of a command delta, and a cut that starts a tool output again. Each split
// runs one end of each group, and the end of a group turns from one split
// to the next, so the grid keeps each end kind and each split point in
// about 1.5s.
type GridEnd =
  | "next delta"
  | "stored event of another step"
  | "stored event of the step"
  | "approval"
  | "question"
  | "end of the turn"
  | "command gap"
  | "cut"

const gridEnds: readonly (readonly GridEnd[])[] = [
  ["next delta", "stored event of another step"],
  ["stored event of the step", "approval", "question", "end of the turn"],
  ["command gap"],
  ["cut"],
]

type GridType =
  | "text.delta"
  | "thinking.delta"
  | "tool.output"
  | "command.delta"

const gridTypes: readonly GridType[] = [
  "text.delta",
  "thinking.delta",
  "tool.output",
  "command.delta",
]

const gridAsk = (() => {
  const asked = approvalAsk(
    "item/commandExecution/requestApproval",
    { turnId: "t1", itemId: "c1", command: "ls" },
    () => ({ step: null, item: null }),
    "/repo",
  )
  if (asked === null || !("ask" in asked)) throw new Error("No card.")
  return asked.ask
})()

/** A step of a named row: a live text, or an end of the held tail. */
type GridStep = string | { end: Exclude<GridEnd, "next delta"> }

// Plays the steps on a new sink, with each live text of one type. Gives
// the live texts joined, the live text that a client shows (a cut replaces
// what came before it), and the JSON of each other call, on demand.
function play(token: string, steps: readonly GridStep[], type: GridType) {
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
  })
  let at = 0
  let cut = false
  let ended = false
  for (const step of steps) {
    if (ended) break
    if (typeof step === "string") {
      const delta: DeltaEvent =
        type === "command.delta"
          ? { type, step: 1, toolUseId: "u0", at, text: step, stored: false }
          : type === "tool.output"
            ? {
                type,
                step: 1,
                toolUseId: "u0",
                text: step,
                stored: false,
                ...(cut ? { cut } : {}),
              }
            : { type, step: 1, text: step, stored: false }
      sink.live("turn-1", delta)
      at += step.length
      cut = false
      continue
    }
    switch (step.end) {
      case "stored event of the step":
      case "stored event of another step":
        sink.event("turn-1", {
          type: "tool.input",
          step: step.end === "stored event of the step" ? 1 : 2,
          toolUseId: "u1",
          toolName: "Bash",
          input: {},
        })
        break
      case "approval":
        void sink.approval("turn-1", gridAsk)
        break
      case "question":
        void sink.question("turn-1", {
          step: null,
          toolUseId: "q1",
          questions: [],
        })
        break
      case "command gap":
        at += 3
        break
      case "cut":
        cut = true
        break
      case "end of the turn":
        sink.ended("turn-1", { result: success })
        ended = true
        break
    }
  }
  if (!ended) sink.ended("turn-1", { result: success })
  let joined = ""
  let shown = ""
  for (const call of record.calls) {
    if (call.kind !== "live") continue
    const { delta } = call
    joined += delta.text
    shown =
      delta.type === "tool.output" && delta.cut === true
        ? delta.text
        : shown + delta.text
  }
  const stored = () =>
    JSON.stringify(record.calls.filter((call) => call.kind !== "live"))
  return { joined, shown, stored }
}

// Each text of the grid, with its name, and the live types it runs with.
function* gridTexts(): Generator<{
  name: string
  token: string
  text: string
}> {
  for (const token of gridTokens) {
    const pieces = gridPieces(token)
    for (const [startAt, start] of gridStarts.entries()) {
      for (const [pieceAt, piece] of pieces.entries()) {
        for (const [head, rest] of gridEscapes) {
          yield {
            name: `token ${gridTokens.indexOf(token)}, start ${startAt}, piece ${pieceAt}, escape ${JSON.stringify(head + rest)}`,
            token,
            text: `${start.replace("TOKEN", token)}${piece}${head}${rest}x done`,
          }
        }
      }
    }
  }
}

// The windows of the token: each run of 6 characters of it.
function windowsOf(token: string): Set<string> {
  const windows = new Set<string>()
  for (let at = 0; at + 6 <= token.length; at++)
    windows.add(token.slice(at, at + 6))
  return windows
}

// The first window of the token in a text, or null.
function leakIn(text: string, windows: Set<string>): string | null {
  for (const run of windows) if (text.includes(run)) return run
  return null
}

// The text with each character that stands in a window of the token marked,
// and one mark for a run of them: what one delta of the whole text gives.
function reference(text: string, windows: Set<string>): string {
  const hit = Array.from({ length: text.length }, () => false)
  for (let at = 0; at + 6 <= text.length; at++) {
    if (windows.has(text.slice(at, at + 6))) hit.fill(true, at, at + 6)
  }
  let out = ""
  for (let at = 0; at < text.length; at++) {
    if (!hit[at]) out += text.charAt(at)
    else if (!hit[at - 1]) out += "[redacted]"
  }
  return out
}

// The characters of a text that are no mark and no token character.
const plain = (text: string) =>
  text.replaceAll("[redacted]", "").replaceAll(/[A-Za-z0-9_-]/g, "")

const [gridToken = "", repeatToken = ""] = gridTokens
const [head, rest] = [gridToken.slice(0, 20), gridToken.slice(20)]
const overHold = gridToken.slice(0, 30) + gridToken.slice(25, 38)
const colour83 = `\u001b[${"1;".repeat(40)}31m`
const event = { end: "stored event of the step" } as const

// The inputs that broke a redact before, each by name: the issues, each
// round of PR 710, and the follow-ups of PR 678 and PR 688. Each runs with
// each live type.
const namedRows: readonly {
  name: string
  token: string
  steps: readonly GridStep[]
}[] = [
  {
    name: "issue 12: a whole escape, then the rest",
    token: gridToken,
    steps: [`=${head}\\n`, `${rest}.done`],
  },
  {
    name: "issue 13: an escape that the break cuts",
    token: gridToken,
    steps: [`{"t":"${head}\\`, `n${rest}"}`],
  },
  {
    name: "PR 710 round 1: a whole escape before a cut one",
    token: gridToken,
    steps: [`id=${head}\\n\\`, "t done"],
  },
  {
    name: "PR 710 round 2: a run over 42 before a cut colour code",
    token: gridToken,
    steps: [` ${overHold}\u001b[1`, "m done"],
  },
  {
    name: "PR 710 round 3: a run over 42 before a cut backslash",
    token: gridToken,
    steps: [` ${overHold}\\`, "x done"],
  },
  {
    name: "PR 710 round 3: a run over 42 before a cut \\u0",
    token: gridToken,
    steps: [` ${overHold}\\u0`, "041 done"],
  },
  {
    name: "PR 710 round 3: a held run that a stored event sends",
    token: "sFVwNf1UicS1CcJsmVkCiYQqsGy0lZvMpYDBDcO1mJJ",
    steps: [`\\u00e9BDcO1mJJNf1UicS\u001b[${"1".repeat(14)}`, event, "111h."],
  },
  {
    name: "PR 710 round 4: a long colour code, a short run, a cut backslash",
    token: gridToken,
    steps: [`${colour83}${gridToken.slice(4)}\\`, "x done"],
  },
  {
    name: "PR 710 round 5: a long colour code, a long run, a stored event",
    token: gridToken,
    steps: [colour83 + gridToken.slice(30) + gridToken.slice(0, 29), event],
  },
  {
    name: "issue 13: digits after a colour code with no final byte",
    token: `abcd812345${gridToken.slice(10)}`,
    steps: ["x\u001b[812345 done"],
  },
  {
    name: "issue 13: glue after a whole token that runs on into the next delta",
    token: repeatToken,
    steps: [
      `see ${repeatToken}s`,
      `${"s".repeat(37)}${repeatToken.slice(0, 5)}`,
      `${repeatToken.slice(5, 10)}.more`,
    ],
  },
  {
    name: "PR 678 follow-up: a second token glued to more token characters after a mark",
    token: gridToken,
    steps: [
      gridToken.slice(0, 6),
      event,
      gridToken.slice(6) + gridToken.slice(0, 6),
      `${gridToken.slice(6)}x done`,
    ],
  },
  {
    name: "PR 688 review: a token split by a line break and a tab, its rest glued to a long run",
    token: gridToken,
    steps: [
      `a ${head}\n${rest}${"zq".repeat(15)}`,
      ` b c ${head}`,
      `\t${rest} d`,
    ],
  },
  {
    name: "PR 764 review: a cut drops the start of a window that a client got",
    token: gridToken,
    steps: [` pY1UpY${"q".repeat(42)}`, { end: "cut" }, "Yr!"],
  },
  {
    name: "PR 764 re-check: a cut after 10 characters that the scan keeps",
    token: gridToken,
    steps: [` pY1UYQFBtg${"q".repeat(42)}`, { end: "cut" }, "r!"],
  },
]

// The stored texts by name. Each one goes whole into a tool result, an
// approval, a question, the result of a turn and a task list.
const storedRows: readonly { name: string; token: string; text: string }[] = [
  {
    name: "PR 678 follow-up: a token piece that a cut line the sink does not know ends",
    token: gridToken,
    text: `curl -H 'Bearer ${gridToken.slice(0, 30)}[truncated]`,
  },
  {
    name: "PR 678 follow-up: a token piece that an ellipsis cut",
    token: gridToken,
    text: `curl -H 'Bearer ${head}… (cut)`,
  },
  {
    name: "PR 688 review: a token split by a line break and a tab",
    token: gridToken,
    text: `a ${head}\n${rest} b c ${head}\t${rest} d`,
  },
  {
    name: "PR 688 review: a token split by a hidden character",
    token: gridToken,
    text: `echo a ${head}‮${rest} b`,
  },
  {
    name: "PR 696 review: a token split by a colour code",
    token: gridToken,
    text: `'Bearer=${head}\u001b[0m${rest}'`,
  },
  {
    name: "PR 696 review: a token split by grep colour codes",
    token: gridToken,
    text: `TOKEN="${gridToken.slice(0, 15)}\u001b[01;31m\u001b[K${gridToken.slice(15, 19)}\u001b[m\u001b[K${gridToken.slice(19)}"`,
  },
  {
    name: "PR 696 review: a token split by a JSON line break",
    token: gridToken,
    text: `{"t":"${head}\\n${rest}"}`,
  },
  {
    name: "PR 696 review: a token split by a JSON tab",
    token: gridToken,
    text: `{"t":"${head}\\t${rest}"}`,
  },
]

// Sends a text whole in each stored value, and gives the JSON of each call.
function storeWhole(token: string, text: string): string {
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
  })
  sink.event("turn-1", {
    type: "tool.result",
    step: 1,
    toolUseId: "u1",
    isError: false,
    output: text,
  })
  const asked = approvalAsk(
    "item/commandExecution/requestApproval",
    { turnId: "t1", itemId: "c1", command: text },
    () => ({ step: null, item: null }),
    "/repo",
  )
  if (asked === null || !("ask" in asked)) throw new Error("No card.")
  void sink.approval("turn-1", asked.ask)
  void sink.question("turn-1", {
    step: null,
    toolUseId: "q1",
    questions: [
      {
        id: "pick",
        header: text,
        question: text,
        multiSelect: false,
        options: [{ label: text, description: text }],
      },
    ],
  })
  sink.tasks([{ id: "t1", kind: "shell", description: text, startedAt: 0 }])
  sink.ended("turn-1", { result: { ...success, text } })
  return JSON.stringify(record.calls)
}

// Bug: an agent prints its token with an escape, a colour code or a line
// break in it, or a cut or a delta break splits it, and a client or the
// store gets a piece long enough to guess the rest (issues 12 and 13 of
// tools for threads, and each review of PR 688, PR 696 and PR 710).
test("no text that the sink sends holds 6 characters in a row of the token, for every split, escape, run length and end of a held tail", () => {
  const failures: string[] = []
  // The grid gives the first 10 of its failures, and each named row gives
  // its own.
  const fail = (what: string) => {
    if (failures.length < 10) failures.push(what)
  }
  let runs = 0
  for (const { name, token, text } of gridTexts()) {
    const windows = windowsOf(token)
    const stored = leakIn(storeWhole(token, text), windows)
    if (stored !== null) fail(`${name}, stored: ${stored}`)
    const plainText = plain(text)
    for (let split = 1; split < text.length; split++) {
      for (const group of gridEnds) {
        runs += 1
        const end = group[(split + runs) % group.length] ?? "next delta"
        const type =
          end === "command gap"
            ? "command.delta"
            : end === "cut"
              ? "tool.output"
              : (gridTypes[runs % 4] ?? "text.delta")
        const [first, second] = [text.slice(0, split), text.slice(split)]
        const steps: GridStep[] =
          end === "next delta" ? [first, second] : [first, { end }, second]
        const { joined, shown } = play(token, steps, type)
        const leak =
          leakIn(joined, windows) ??
          (shown === joined ? null : leakIn(shown, windows))
        if (leak !== null)
          fail(`${name}, split ${split}, ${end}, ${type}: ${leak}`)
        // A forced send loses and repeats no other character.
        const sent = end === "end of the turn" ? plain(first) : plainText
        if (plain(joined) !== sent)
          fail(`${name}, split ${split}, ${end}, ${type}: lost text`)
      }
    }
  }
  for (const { name, token, steps } of namedRows) {
    const windows = windowsOf(token)
    for (const type of gridTypes) {
      const { joined, shown, stored } = play(token, steps, type)
      const leak =
        leakIn(joined, windows) ??
        leakIn(shown, windows) ??
        leakIn(stored(), windows)
      if (leak !== null) failures.push(`${name}, ${type}: ${leak}`)
    }
  }
  for (const { name, token, text } of storedRows) {
    const leak = leakIn(storeWhole(token, text), windowsOf(token))
    if (leak !== null) failures.push(`${name}: ${leak}`)
  }
  expect(failures).toEqual([])
  expect(runs).toBeGreaterThan(0)
}, 30_000)

// Bug: a delta break changes what a client sees. A word waits and never
// comes, shows two times, or goes away after a mark (the `s` of
// `<token>s`), so the live text differs from the stored one.
test("a delta break changes no live text: every split gives the text of one delta", () => {
  const failures: string[] = []
  let runs = 0
  for (const { name, token, text } of gridTexts()) {
    const windows = windowsOf(token)
    const whole = reference(text, windows)
    for (let split = 1; split < text.length; split++) {
      {
        runs += 1
        const end =
          runs % 2 === 0 ? "next delta" : "stored event of another step"
        const type = gridTypes[runs % 4] ?? "text.delta"
        const [first, second] = [text.slice(0, split), text.slice(split)]
        const steps: GridStep[] =
          end === "next delta" ? [first, second] : [first, { end }, second]
        const { joined } = play(token, steps, type)
        if (joined !== whole && failures.length < 20) {
          failures.push(
            `${name}, split ${split}, ${end}, ${type}: ${JSON.stringify(joined)}`,
          )
        }
      }
    }
  }
  for (const { name, token, steps } of namedRows) {
    if (steps.some((step) => typeof step !== "string")) continue
    const whole = reference(steps.join(""), windowsOf(token))
    for (const type of gridTypes) {
      const { joined } = play(token, steps, type)
      if (joined !== whole)
        failures.push(`${name}, ${type}: ${JSON.stringify(joined)}`)
    }
  }
  expect(failures).toEqual([])
})

// Bug: a cut drops the characters that wait, and the scan keeps them, or
// forgets the ones that a client got. The text of the cut then shows a
// window that the client can join, or gets a mark it does not need (review
// of PR 764).
test("the text of a cut completes a window that a client got, and only that one", () => {
  // The client got " pY1U" of the first output and joins it with "Yr".
  // Of the second output, it got only the space.
  const cuts = [
    { output: ` pY1UpY${"q".repeat(42)}`, cut: "Yr!", shown: "[redacted]!" },
    { output: ` pY1UY${"q".repeat(42)}`, cut: "rztFn!", shown: "rztFn!" },
    // The scan keeps 10 characters, because 9 lose this one: the client got
    // " pY1UY" and joins it with "r".
    { output: ` pY1UYQFBtg${"q".repeat(42)}`, cut: "r!", shown: "[redacted]!" },
  ]
  for (const { output, cut, shown } of cuts) {
    const steps: GridStep[] = [output, { end: "cut" }, cut]
    expect(play(gridToken, steps, "tool.output").shown).toBe(shown)
  }
})

// The saved state of a driver goes back to the agent on a resume, and the
// agent runs a command by its name, so a wrong mark there would change what
// the agent reads or runs. Both keep the whole-token rule: a whole token is
// marked, and a piece of 6 stays (decisions 4 and 6 of issue 13). The text
// of a command only shows, so it gets the window rule (review of PR 764).
test("the saved state and a command name mark a whole token and keep a piece", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const token = registry.issue("thread-a")
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
    redact: registry.redact,
  })
  const text = `a ${token} b ${token.slice(0, 6)} c`
  sink.saved({ session: text })
  sink.commands([
    { name: text, description: text, hint: text, source: "agent" },
  ])
  const shown = `a [redacted] b ${token.slice(0, 6)} c`
  const marked = "a [redacted] b [redacted] c"
  expect(record.calls).toEqual([
    { kind: "saved", data: { session: shown } },
    {
      kind: "commands",
      list: [
        { name: shown, description: marked, hint: marked, source: "agent" },
      ],
    },
  ])
})

// Bug: a plain word in a stored value matched a run of 6 of the token, so
// the sink marked a field name ("output") or a command description, and
// the event lost its output. A minted token holds a `~` in each run of 6,
// so a word with no `~` never matches. The plain words here each share 5
// characters with the token: a run of 6 of it, with its `~` set to "x".
test("a word with no ~ in a stored key or text stays, against a minted token", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const token = registry.issue("thread-a")
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
    redact: registry.redact,
  })
  const near = Array.from({ length: token.length - 5 }, (_, at) =>
    token.slice(at, at + 6).replace("~", "x"),
  )
  const command = {
    name: "build",
    description: "Runs the build",
    hint: "x",
    source: "agent",
  } as const
  const event = {
    type: "tool.result",
    step: 1,
    toolUseId: "u1",
    isError: false,
    output: near.join(" "),
  } as const
  sink.commands([command])
  sink.event("turn-1", event)
  sink.event("turn-1", { ...event, output: JSON.stringify(near) })
  expect(record.calls).toEqual([
    { kind: "commands", list: [command] },
    { kind: "event", turn: "turn-1", event },
    {
      kind: "event",
      turn: "turn-1",
      event: { ...event, output: JSON.stringify(near) },
    },
  ])
})

// Bug: a prompt-injected agent carries the token out as the keys of a
// stored value, 6 characters each. The window rule on keys marks each one.
test("the token carried out in keys of 6 characters is marked in each key", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const token = registry.issue("thread-a")
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
    redact: registry.redact,
  })
  const pieces: Record<string, number> = {}
  for (let at = 0; at + 6 <= token.length; at += 6) {
    pieces[token.slice(at, at + 6)] = at
  }
  sink.event("turn-1", {
    type: "tool.result",
    step: 1,
    toolUseId: "u1",
    isError: false,
    output: JSON.stringify(pieces),
  })
  void sink.approval("turn-1", {
    kind: "tool",
    toolUseId: "u2",
    tool: "x",
    input: pieces,
  } as never)
  const out = JSON.stringify(record.calls)
  expect(Object.keys(pieces)).toHaveLength(7)
  expect(Object.keys(pieces).filter((piece) => out.includes(piece))).toEqual([])
})

// Bug: without ~ in the token class, the held tail of a live delta stops at
// the last ~ of another thread's token, so redact never sees the 43
// characters together and the token goes out whole.
test("another thread's token in two live deltas never reaches a client", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const token = registry.issue("thread-a")
  const other = registry.issue("thread-b")
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
    redact: registry.redact,
  })
  const text = (part: string): DeltaEvent => ({
    type: "text.delta",
    step: 1,
    text: part,
    stored: false,
  })
  sink.live("turn-1", text(`see ${other.slice(0, 30)}`))
  sink.live("turn-1", text(`${other.slice(30)} end`))
  sink.ended("turn-1", { result: stoppedResult(success) })
  const shown = record.calls
    .flatMap((call) =>
      call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
    )
    .join("")
  expect(shown).toBe("see [redacted] end")
})
