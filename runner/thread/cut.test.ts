// The tests of the size limit of an entry (protocol issue 08, spec 5.15):
// the cut, the file of its whole string, and the refusal of a long message.
import {
  cutsOf,
  ENTRY_MAX_BYTES,
  eventBytes,
  REFUSAL,
  type Command,
  type Entry,
  type JsonObject,
  type ResultEvent,
  type StoredEventBody,
} from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, spyOn, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ATTACHMENTS_FOLDER } from "../attachments/store"
import { startRunner, type Runner } from "../core/core"
import { questionPlan } from "../drivers/codex/asks"
import { makeFakeDriver, stoppedResult, type FakeStep } from "../drivers/fake"
import { redactedSink } from "../mcp/redact"
import { makeTokenRegistry } from "../mcp/registry"
import {
  AskRefused,
  type ApprovalAsk,
  type DriverSink,
  type QuestionAsk,
} from "../queue/types"
import { cutEvent, MAX_DEPTH, standInResult } from "./cut"

const KIB = 1024
const HOUR = 60 * 60 * 1000

const done: ResultEvent = {
  ...stoppedResult,
  status: "success",
  subtype: "success",
}

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

/**
 * A runner whose fake driver plays `events` in each turn, asks `approval`
 * when it is given, then ends the turn with `result`.
 */
function runnerWith(
  events: StoredEventBody[],
  {
    approval,
    result = done,
  }: { approval?: ApprovalAsk; result?: ResultEvent } = {},
) {
  const folder = mkdtempSync(join(tmpdir(), "runner-cut-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const clock = { now: 1_000_000 }
  const sinks: DriverSink[] = []
  const runner: Runner = startRunner({
    folder,
    makeDriver: ({ sink }) => {
      sinks.push(sink)
      return makeFakeDriver({
        sink,
        script: () => ({
          steps: [
            ...events.map((event): FakeStep => ({ kind: "event", event })),
            ...(approval === undefined
              ? []
              : [{ kind: "approval", request: approval } satisfies FakeStep]),
          ],
          result,
        }),
      })
    },
    keepAwake: { setTurns() {}, stop() {} },
    now: () => clock.now,
  })
  cleanups.push(() => runner.stop())
  return { folder, clock, runner, sinks }
}

function create(thread: string, text: string): Command {
  return {
    id: crypto.randomUUID(),
    thread,
    type: "thread.create",
    runner: "mac-1",
    place: {},
    provider: "fake",
    model: "m",
    permissionMode: "default",
    message: { id: crypto.randomUUID(), text },
  }
}

/** The entries of the thread up to the first one of the type `last`. */
async function entriesUntil(
  runner: Runner,
  thread: string,
  last = "result",
): Promise<Entry[]> {
  const follow = runner.follow(thread, null)
  if (follow === null) throw new Error("The runner holds no such thread.")
  const entries: Entry[] = []
  for await (const frame of follow.frames) {
    if (frame.type !== "entry") continue
    entries.push(frame.entry)
    if (frame.entry.event.type === last) break
  }
  follow.close()
  return entries
}

/** A text of `bytes` UTF-8 bytes, with a start and an end that differ. */
function longText(bytes: number): string {
  const lines: string[] = []
  let length = -1
  for (let n = 0; length < bytes; n += 1) {
    const line = `line ${n} of the output`
    lines.push(line)
    length += line.length + 1
  }
  return lines.join("\n").slice(0, bytes)
}

/** The size of the event as the log holds it: each file of a cut is an id. */
function loggedBytes(event: object): number {
  const cuts = cutsOf(event).map((cut) => ({ ...cut, file: "f".repeat(64) }))
  return eventBytes(cuts.length === 0 ? event : { ...event, cut: cuts })
}

/** A random number from 0 to 1, the same for each run of a seed. */
function seeded(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

/** A text of about `length` characters of one, two and three bytes. */
function mixedText(length: number, random: () => number): string {
  const kinds = ["x", "é", "中", "\n"]
  let text = ""
  while (text.length < length) {
    const kind = kinds[Math.floor(random() * kinds.length)] ?? "x"
    text += kind.repeat(1 + Math.floor(random() * 50))
  }
  return text.slice(0, length)
}

/** A string with no lone surrogate: no cut fell inside a character. */
function wellFormed(text: string): boolean {
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
    text,
  )
}

// Bug: the middle of a long output is gone from the log, and no file holds
// it, so the owner can never read the whole output.
test("a long tool output loses its middle for good", async () => {
  const output = longText(300 * KIB)
  const { folder, runner } = runnerWith([
    {
      type: "tool.result",
      step: 1,
      toolUseId: "toolu_1",
      isError: false,
      output,
    },
  ])
  const thread = crypto.randomUUID()
  await runner.ready
  expect(await runner.command(create(thread, "Run it."))).toMatchObject({
    state: "accepted",
  })
  const entries = await entriesUntil(runner, thread)
  const entry = entries.find((one) => one.event.type === "tool.result")
  if (entry === undefined) throw new Error("No tool.result entry.")

  expect(eventBytes(entry.event)).toBeLessThanOrEqual(ENTRY_MAX_BYTES)
  const text = String(entry.event.output)
  expect(text.startsWith(output.slice(0, 1000))).toBe(true)
  expect(text.endsWith(output.slice(-1000))).toBe(true)
  expect(text).toMatch(/\n\[… \d+ KB cut …\]\n/)
  const [cut, ...more] = cutsOf(entry.event)
  expect(more).toEqual([])
  expect(cut).toMatchObject({ path: ["output"], bytes: output.length })
  if (cut?.file == null) throw new Error("The cut has no file.")
  const file = await runner.attachments.open(cut.file)
  expect(await file?.file.text()).toBe(output)
  expect(file?.row.name).toBe("tool.result-output.txt")
  expect(existsSync(join(folder, ATTACHMENTS_FOLDER, cut.file))).toBe(true)
})

// Bug: the first cut keeps 56 KiB of the first string, and the event, with
// a second long string, stays over the limit.
test("an event with two long strings stays over the limit", () => {
  const tool = {
    type: "tool.input",
    step: 1,
    toolName: "Write",
    toolUseId: "toolu_1",
  }
  const fits = (input: Record<string, unknown>) => {
    const { event } = cutEvent({ ...tool, input })
    expect(loggedBytes(event)).toBeLessThanOrEqual(ENTRY_MAX_BYTES)
    return event
  }

  // Two strings of 60 KiB: the first cut keeps the room that the second
  // leaves whole, and the event fits after one cut.
  const second = `${longText(60 * KIB)}!`
  const twice = fits({ content: second, old: longText(60 * KIB) })
  expect(cutsOf(twice)).toEqual([
    { path: ["input", "content"], bytes: second.length, file: null },
  ])

  // One long string and three of 4 KiB: one cut, and the three stay whole.
  const three = fits({
    content: longText(300 * KIB),
    a: longText(4 * KIB),
    b: longText(4 * KIB),
    c: longText(4 * KIB),
  })
  expect(cutsOf(three).map((cut) => cut.path)).toEqual([["input", "content"]])

  // Forty strings of 3 KiB: the first cut leaves about 1 KiB to each later
  // one, and the event fits after them.
  const forty: Record<string, string> = {}
  for (let n = 0; n < 40; n += 1) forty[`part${n}`] = longText(3 * KIB)
  expect(cutsOf(fits(forty)).length).toBeGreaterThan(1)

  // Random events that can fit: one long string, up to 30 strings of 1 to
  // 3 KiB, and up to 30 KiB of short strings. Each cut leaves room for the
  // longest cut line it can get (`690 B` is longer than `2 KB`), so each
  // event fits.
  const random = seeded(569)
  for (let n = 0; n < 300; n += 1) {
    const input: Record<string, string> = {
      content: longText(100 * KIB + Math.floor(random() * 300 * KIB)),
    }
    const mid = Math.floor(random() * 30)
    for (let k = 0; k < mid; k += 1) {
      input[`mid${k}`] = mixedText(KIB + Math.floor(random() * 2 * KIB), random)
    }
    const short = Math.floor(random() * 60)
    for (let k = 0; k < short; k += 1) input[`short${k}`] = longText(500)
    fits(input)
  }
})

// Bug: an event that a cut cannot make fit loses its cuts, and its long
// string goes into the log whole.
test("an event that still does not fit keeps its cut", () => {
  const output = longText(300 * KIB)
  // Strings of 1,100 bytes, over 64 KiB in all: a cut of one keeps 1 KiB
  // and adds its cut line and its cut, so it would grow the event.
  const short = Array.from({ length: 100 }, () => longText(1100))
  const event = {
    type: "tool.input",
    step: 1,
    toolName: "Write",
    toolUseId: "toolu_1",
    input: { content: output, short },
  }

  const { event: fitted, parts } = cutEvent(event)

  expect(eventBytes(fitted)).toBeGreaterThan(ENTRY_MAX_BYTES)
  expect(eventBytes(fitted)).toBeLessThan(eventBytes(event))
  expect(cutsOf(fitted)).toEqual([
    { path: ["input", "content"], bytes: output.length, file: null },
  ])
  expect(parts.map((part) => part.whole)).toEqual([output])
})

// Bug: a full disk fails the write of the file of a cut, and the event is
// gone from the log with no error.
test("a failed write of the file loses the event", async () => {
  const output = longText(300 * KIB)
  const { runner } = runnerWith([
    {
      type: "tool.result",
      step: 1,
      toolUseId: "toolu_1",
      isError: false,
      output,
    },
  ])
  spyOn(runner.attachments, "put").mockRejectedValue(
    new Error("ENOSPC: no space left on device"),
  )
  const logged = spyOn(console, "error").mockImplementation(() => undefined)
  cleanups.push(() => logged.mockRestore())
  const thread = crypto.randomUUID()
  await runner.ready
  await runner.command(create(thread, "Run it."))

  const entries = await entriesUntil(runner, thread)
  const entry = entries.find((one) => one.event.type === "tool.result")
  if (entry === undefined) throw new Error("No tool.result entry.")
  expect(eventBytes(entry.event)).toBeLessThanOrEqual(ENTRY_MAX_BYTES)
  expect(cutsOf(entry.event)).toEqual([
    { path: ["output"], bytes: output.length, file: null },
  ])
  expect(logged).toHaveBeenCalled()
})

// Bug: an approval holds the whole input of a tool, and a result its whole
// text, and the two go into the log with no cut.
test("a long approval, question and result are cut", async () => {
  const content = longText(300 * KIB)
  const asking = longText(100 * KIB)
  const text = longText(200 * KIB)
  const { clock, runner, sinks } = runnerWith([], {
    approval: {
      step: null,
      toolName: "Write",
      toolUseId: "toolu_1",
      input: { file_path: "/home/user/a.txt", content },
      reason: null,
      question: "Write the file?",
      effect: "Writes a file.",
      fields: [],
      body: null,
      calls: 1,
    },
    result: { ...done, text },
  })
  const thread = crypto.randomUUID()
  await runner.ready
  await runner.command(create(thread, "Write it."))
  const asked = (await entriesUntil(runner, thread, "approval")).at(-1)
  const approval = asked?.event.id
  const turn = asked?.turn
  const sink = sinks.at(-1)
  if (typeof approval !== "string" || turn == null || sink === undefined) {
    throw new Error("No approval entry.")
  }
  // The end of the turn closes the question, with no answer.
  const question: QuestionAsk = {
    step: null,
    toolUseId: "toolu_q",
    questions: [
      { question: asking, header: "Pick", options: [], multiSelect: false },
    ],
  }
  sink.question(turn, question).catch(() => undefined)
  await entriesUntil(runner, thread, "question")
  await runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "approval.answer",
    approval,
    answer: "approve",
  })
  const entries = await entriesUntil(runner, thread)

  // Each of the three fits and holds a cut whose file stays after the
  // sweep: the commit of its entry holds the file for the thread.
  clock.now += 25 * HOUR
  await runner.attachments.sweep(clock.now)
  const wholes = new Map([
    ["approval", content],
    ["question", asking],
    ["result", text],
  ])
  for (const [type, whole] of wholes) {
    const entry = entries.find((one) => one.event.type === type)
    if (entry === undefined) throw new Error(`No ${type} entry.`)
    expect(eventBytes(entry.event)).toBeLessThanOrEqual(ENTRY_MAX_BYTES)
    const [cut, ...more] = cutsOf(entry.event)
    expect(more).toEqual([])
    expect(cut?.bytes).toBe(whole.length)
    if (cut?.file == null) throw new Error(`The cut of ${type} has no file.`)
    const file = await runner.attachments.open(cut.file)
    expect(await file?.file.text()).toBe(whole)
  }
})

/** A value nested `levels` deep. */
function nested(levels: number): JsonObject {
  let value: JsonObject = { text: "end" }
  for (let level = 0; level < levels; level += 1) value = { next: value }
  return value
}

// Bug: an event nested many levels deep overflows the call stack of the
// cut, or the store cannot write it, and the host halts: the batch is lost,
// and the turn never ends. A deep approval or question halts it too, or its
// refusal stops the turn.
test("a deep event is dropped, a deep ask is refused, and the turn ends", async () => {
  const tool = { type: "tool.input" as const, step: 1, toolName: "Write" }
  // 40,000 levels in all: JSON.stringify can write the event, but not the
  // entry around it, one level deeper.
  const edge = nested(39_998)
  const output = "Done."
  const approval: ApprovalAsk = {
    step: null,
    toolName: "Write",
    toolUseId: "toolu_2",
    input: {},
    reason: null,
    question: "Write the file?",
    effect: "Writes a file.",
    fields: [],
    body: null,
    calls: 1,
  }
  const { runner, sinks } = runnerWith(
    [
      { ...tool, toolUseId: "toolu_1", input: edge },
      {
        type: "tool.result",
        step: 1,
        toolUseId: "toolu_1",
        isError: false,
        output,
      },
    ],
    {
      approval,
      result: {
        ...stoppedResult,
        text: output,
        structuredOutput: nested(100_000),
      },
    },
  )
  const logged = spyOn(console, "error").mockImplementation(() => undefined)
  cleanups.push(() => logged.mockRestore())
  const thread = crypto.randomUUID()
  await runner.ready
  await runner.command(create(thread, "Write it."))
  // The approval of the script holds the turn open while the two deep asks
  // come.
  const asked = (await entriesUntil(runner, thread, "approval")).at(-1)
  const sink = sinks.at(-1)
  if (asked?.turn == null || sink === undefined) {
    throw new Error("No approval entry.")
  }
  const deepAsk = { ...approval, toolUseId: "toolu_3", input: edge }
  await expect(sink.approval(asked.turn, deepAsk)).rejects.toThrow(AskRefused)
  const question = {
    step: null,
    toolUseId: "toolu_q",
    questions: [],
    extra: edge,
  } as QuestionAsk
  await expect(sink.question(asked.turn, question)).rejects.toThrow(AskRefused)
  await runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "approval.answer",
    approval: String(asked.event.id),
    answer: "approve",
  })

  const entries = await entriesUntil(runner, thread)
  const types = entries.map((entry) => entry.event.type)
  expect(types).not.toContain("tool.input")
  expect(types.filter((type) => type === "approval")).toHaveLength(1)
  expect(types).not.toContain("question")
  const result = entries.find((entry) => entry.event.type === "tool.result")
  expect(result?.event).toMatchObject({ output })
  // The stand-in keeps all that it can: a stopped turn still shows as one.
  expect(entries.at(-1)?.event).toMatchObject({
    type: "result",
    status: "error",
    terminalReason: stoppedResult.terminalReason,
    text: output,
    structuredOutput: null,
    errors: ["The result of the turn could not be stored."],
  })
  // The host logs the four, and nothing halts it.
  const drop = (type: string) =>
    `The ${type} in the thread ${thread} cannot be stored: it nests more than ${MAX_DEPTH} levels.`
  expect(logged.mock.calls.map((call) => String(call[0]))).toEqual([
    drop("tool.input"),
    drop("approval"),
    drop("question"),
    drop("result"),
  ])
})

// Bug: a cut falls inside a character: the entry holds a lone surrogate,
// or the JSON of the entry does not parse.
test("a cut splits a character in two", () => {
  // A start and an end of 0 to 9 bytes move each cut to another place in
  // a character.
  for (let shift = 0; shift < 10; shift += 1) {
    const pad = "a".repeat(shift)
    const emoji = `${pad}${"😀".repeat(20 * KIB)}${pad}`
    const mixed = `${pad}${"é中😀".repeat(7 * KIB)}${pad}`
    const event = {
      type: "tool.input",
      step: 1,
      toolName: "Write",
      toolUseId: "toolu_1",
      input: { emoji, mixed },
    }

    const { event: fitted } = cutEvent(event)

    const parsed = JSON.parse(JSON.stringify(fitted)) as typeof event
    expect(eventBytes(parsed)).toBeLessThanOrEqual(ENTRY_MAX_BYTES)
    expect(cutsOf(parsed)).toHaveLength(2)
    expect(wellFormed(parsed.input.emoji)).toBe(true)
    expect(wellFormed(parsed.input.mixed)).toBe(true)
  }
})

// Bug: no row holds the file of a cut entry, so the sweep removes it after
// 24h; or a delete keeps it for good.
test("the sweep removes the file of a cut entry", async () => {
  const { folder, clock, runner } = runnerWith([
    {
      type: "step.end",
      step: 1,
      kind: "text",
      status: "done",
      durationMs: 1,
      text: longText(100 * KIB),
    },
  ])
  const thread = crypto.randomUUID()
  await runner.ready
  await runner.command(create(thread, "Write it."))
  const entries = await entriesUntil(runner, thread)
  const file = entries.flatMap((entry) => cutsOf(entry.event))[0]?.file
  if (file == null) throw new Error("No cut file.")
  const stored = () => existsSync(join(folder, ATTACHMENTS_FOLDER, file))

  clock.now += 25 * HOUR
  await runner.attachments.sweep(clock.now)
  expect(stored()).toBe(true)

  await runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "thread.delete",
  })
  await runner.attachments.sweep(clock.now)
  expect(stored()).toBe(false)
})

// Bug: a message of the owner over the limit goes into the log, and the
// runner cuts the words of the owner.
test("a long message of the owner is cut", async () => {
  const { runner } = runnerWith([])
  const thread = crypto.randomUUID()
  await runner.ready
  const long = "x".repeat(70 * KIB)
  const refused = {
    state: "refused",
    reason: { code: REFUSAL.messageTooLarge },
  }

  expect(await runner.command(create(thread, long))).toMatchObject(refused)
  expect(runner.threads().some((one) => one.id === thread)).toBe(false)

  await runner.command(create(thread, "Start."))
  await entriesUntil(runner, thread)
  expect(
    await runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "message.send",
      draft: { id: crypto.randomUUID(), text: long },
      how: "auto",
    }),
  ).toMatchObject(refused)
  // A later command writes the next entry: no entry of the refused one is
  // before it.
  await runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "thread.update",
    title: "Later",
  })
  const entries = await entriesUntil(runner, thread, "thread.update")
  expect(
    entries.filter((entry) => entry.event.type === "user.message"),
  ).toHaveLength(1)
})

// The deep-event test ends with a stopped result, so this one guards the
// success case: a success that the store cannot write must not read as a
// success.
test("a stand-in result ends a success as an error, and keeps a stopped or deferred end", () => {
  expect(
    standInResult({ ...done, structuredOutput: nested(10) }),
  ).toMatchObject({
    status: "error",
    subtype: "error_during_execution",
    terminalReason: done.terminalReason,
    structuredOutput: null,
  })
  const deferred: ResultEvent = {
    ...done,
    status: "deferred",
    subtype: "tool_deferred",
    terminalReason: "tool_deferred",
  }
  for (const end of [stoppedResult, deferred]) {
    const { status, subtype, terminalReason } = standInResult(end)
    expect({ status, subtype, terminalReason }).toEqual({
      status: end.status,
      subtype: end.subtype,
      terminalReason: end.terminalReason,
    })
  }
})

// Bug: a Codex question offered `use <token>` and a literal `use
// [redacted]`. The redact made the two labels the same, so each client
// skipped the card, the owner saw nothing, and Codex waited until the turn
// ended (review of PR 688).
test("a question whose labels the redact makes the same is refused", async () => {
  const approval: ApprovalAsk = {
    step: null,
    toolName: "Write",
    toolUseId: "toolu_1",
    input: {},
    reason: null,
    question: "Write the file?",
    effect: "Writes a file.",
    fields: [],
    body: null,
    calls: 1,
  }
  const { runner, sinks } = runnerWith([], { approval })
  const thread = crypto.randomUUID()
  await runner.ready
  await runner.command(create(thread, "Ask me."))
  // The approval of the script holds the turn open while the question comes.
  const asked = (await entriesUntil(runner, thread, "approval")).at(-1)
  const host = sinks.at(-1)
  if (asked?.turn == null || host === undefined) {
    throw new Error("No approval entry.")
  }
  const registry = makeTokenRegistry()
  const token = registry.issue(thread)
  const sink = redactedSink(host, {
    urls: { thread: "", pr: "", chat: "", automations: "" },
    token,
    redact: registry.redact,
  })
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
          { label: `use ${token}`, description: "One." },
          { label: "use [redacted]", description: "Two." },
        ],
      },
    ],
  })
  if (plan === null) throw new Error("No plan.")
  const question = sink.question(asked.turn, {
    step: null,
    toolUseId: plan.itemId,
    questions: plan.shown,
  })
  await expect(question).rejects.toThrow(AskRefused)
  await runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "approval.answer",
    approval: String(asked.event.id),
    answer: "approve",
  })
  const types = (await entriesUntil(runner, thread)).map(
    (entry) => entry.event.type,
  )
  expect(types).not.toContain("question")
})
