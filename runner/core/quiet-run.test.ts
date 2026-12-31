// A quiet run on the runner (automations spec 5.7): the real core and tool
// server, with a fake driver. The calls speak HTTP, as the agent does.
import {
  type AutomationFrom,
  type Command,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  makeFakeDriver,
  stoppedResult,
  type FakeDriver,
  type FakeTurn,
} from "../drivers/fake"
import { makeTokenRegistry } from "../mcp/registry"
import { startToolServer } from "../mcp/server"
import { threadTools } from "../tools"
import { startRunner } from "./core"

import type { ApprovalAsk, ToolServerAccess } from "../queue/types"

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

const automation: AutomationFrom = {
  kind: "automation",
  automation: crypto.randomUUID(),
  name: "Watch the deploy",
  run: crypto.randomUUID(),
  quiet: true,
}

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(2)
  }
}

/** The card of a sub-agent. */
const cardAsk: ApprovalAsk = {
  step: null,
  toolName: "Bash",
  toolUseId: "toolu_card",
  input: { command: "ls" },
  reason: null,
  question: "Run ls?",
  effect: "It lists the folder.",
  fields: [],
  body: null,
  calls: 1,
}

/** One thread of a runner. Each turn stands still until `finish`. */
function setUp() {
  const folder = mkdtempSync(join(tmpdir(), "quiet-run-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const server = startToolServer({
    registry: makeTokenRegistry(),
    tools: threadTools,
    log() {},
  })
  let driver: FakeDriver | undefined
  let access: ToolServerAccess | undefined
  const success = {
    ...stoppedResult,
    status: "success",
    subtype: "success",
  } as const
  let work: FakeTurn = { steps: [{ kind: "hold" }], result: success }
  let withdrawal = new AbortController()
  const open = () => {
    const core = startRunner({
      folder,
      keepAwake: { setTurns() {}, stop() {} },
      makeDriver({ thread: name, sink, automation: startedBy }) {
        access = server.access(name, startedBy)
        driver = makeFakeDriver({
          sink,
          script: ({ kind }) =>
            kind === "task"
              ? {
                  steps: [
                    {
                      kind: "approval",
                      request: cardAsk,
                      withdrawn: withdrawal.signal,
                    },
                  ],
                  result: success,
                }
              : work,
        })
        return driver
      },
    })
    server.bind(core)
    return core
  }
  let runner = open()
  cleanups.push(async () => {
    await server.stop()
    await runner.stop()
  })
  const thread = crypto.randomUUID()
  let made = false

  async function turnOf(command: Command) {
    expect((await runner.command(command)).state).toBe("accepted")
    await waitFor(() => runner.caller(thread) !== null, "the turn runs")
    await driver?.held()
  }

  async function ended(): Promise<ThreadSummary> {
    await waitFor(() => runner.caller(thread) === null, "the turn ends")
    const summary = runner.thread(thread)
    if (summary === null) throw new Error("The thread is gone.")
    return summary
  }

  return {
    /** Starts a turn of the automation, or of the owner with null. */
    async start(from: AutomationFrom | null) {
      const message = { id: crypto.randomUUID(), text: "Watch the deploy." }
      const own = {
        id: crypto.randomUUID(),
        thread,
        ...(from === null ? {} : { from }),
      }
      const command: Command = made
        ? { ...own, type: "message.send", draft: message, how: "auto" }
        : {
            ...own,
            type: "thread.create",
            runner: runner.id,
            place: {},
            provider: "claude",
            model: "claude-haiku-5-5",
            permissionMode: "default",
            message,
          }
      made = true
      await turnOf(command)
    },
    /** The owner starts the last message again. */
    retry: () =>
      turnOf({ id: crypto.randomUUID(), thread, type: "turn.retry" }),
    /**
     * A sub-agent needs the owner, and no turn runs. The owner answers, or
     * the agent takes the card back.
     */
    async card(
      close: "approve" | "deny" | "taken back",
    ): Promise<ThreadSummary> {
      withdrawal = new AbortController()
      expect(await driver?.task("approval")).toBeString()
      await waitFor(
        () => runner.thread(thread)?.state === "waiting",
        "the card waits",
      )
      expect(runner.thread(thread)?.needsYou).toBe(true)
      if (close === "taken back") withdrawal.abort()
      else {
        const ask = runner
          .log(thread)
          ?.findLast(({ event }) => event.type === "approval")
        await runner.command({
          id: crypto.randomUUID(),
          thread,
          type: "approval.answer",
          approval: String((ask?.event as { id?: string } | undefined)?.id),
          answer: close,
        })
      }
      return ended()
    },
    /** What the next turns of the owner play. */
    plays(turn: FakeTurn) {
      work = turn
    },
    success,
    stop: () =>
      runner.command({
        id: crypto.randomUUID(),
        thread,
        type: "turn.cancel",
        turn: runner.caller(thread)?.turn ?? "",
      }),
    async restart(): Promise<ThreadSummary> {
      await runner.stop()
      runner = open()
      await runner.ready
      return ended()
    },
    /** The messages that the driver got since the start of the runner. */
    asked: () =>
      driver?.requests.flatMap((one) =>
        one.kind === "start" ? one.message.text : [],
      ),
    summary: () => runner.thread(thread),
    /** The owner sees the end of the thread. */
    see: () => runner.markSeen(thread, runner.thread(thread)?.seq ?? 0),
    archive: (archived: boolean) =>
      runner.command({
        id: crypto.randomUUID(),
        thread,
        type: "thread.update",
        archived,
      }),
    settle: () =>
      runner.command({
        id: crypto.randomUUID(),
        thread,
        type: "thread.settle",
        settled: true,
      }),
    snooze: (until: number) =>
      runner.command({
        id: crypto.randomUUID(),
        thread,
        type: "thread.snooze",
        until,
      }),
    /** The URL of the server of the automation tools, when the turn has it. */
    tools: () => access?.urls.run,
    /** The agent says that it has nothing to report. */
    async quiet(reason: string) {
      const url = access?.urls.run
      if (url === undefined) throw new Error("The turn has no quiet tool.")
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${access?.token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "quiet", arguments: { reason } },
        }),
      })
      const { result } = (await response.json()) as {
        result: { isError?: boolean }
      }
      expect(result.isError ?? false).toBe(false)
    },
    /** Ends the turn, and gives the summary after it. */
    finish(): Promise<ThreadSummary> {
      driver?.release()
      return ended()
    },
  }
}

const unread = ({ seq, seenSeq = 0 }: ThreadSummary) => seq > seenSeq

test("a quiet run marks its thread unread", async () => {
  const s = setUp()
  await s.start(automation)
  await s.quiet("No deploy since the last run.")
  const summary = await s.finish()
  expect(unread(summary)).toBe(false)
  expect(summary.lastResult?.quiet).toBe(true)

  // The next run found something, and says so.
  await s.start(automation)
  const loud = await s.finish()
  expect(unread(loud)).toBe(true)
  expect(loud.lastResult?.quiet).toBeUndefined()

  // Bug: a quiet run hides the report of the run before it.
  await s.start(automation)
  await s.quiet("Nothing new.")
  expect(unread(await s.finish())).toBe(true)
})

test("a thread of the owner gets the quiet tool", async () => {
  const s = setUp()
  await s.start(automation)
  expect(s.tools()).toEndWith("?tools=note,quiet")
  await s.finish()
  // Each automation may leave a note. Another list is another set of tools,
  // so the driver changes the ones that the session has.
  await s.start({ ...automation, quiet: false })
  expect(s.tools()).toEndWith("?tools=note")
  await s.finish()
  await s.start(null)
  expect(s.tools()).toBeUndefined()
})

// Bug: the owner retries a quiet run and never hears that it is done.
test("a retry of the owner stays quiet", async () => {
  const s = setUp()
  await s.start(automation)
  await s.quiet("No deploy since the last run.")
  await s.finish()
  await s.retry()
  // The turn has no tool that ends it with no word to the owner.
  expect(s.tools()).toEndWith("?tools=note")
  const summary = await s.finish()
  expect(unread(summary)).toBe(true)
  expect(summary.lastResult?.quiet).toBeUndefined()
})

// Bug: a watch that runs each hour sits at the top of the list all day, with
// nothing to say.
test("a quiet run moves its thread to the top of the list", async () => {
  const s = setUp()
  await s.start(automation)
  const { lastAt } = await s.finish()

  await s.start(automation)
  expect(s.summary()?.lastAt).toBe(lastAt)
  await s.quiet("Nothing new.")
  expect((await s.finish()).lastAt).toBe(lastAt)

  // The automation takes its thread out of the archive before a run.
  // Two devices can both archive it.
  await s.archive(true)
  await s.archive(true)
  await s.archive(false)
  expect(s.summary()?.lastAt).toBe(lastAt)

  // The end of a run with news moves it.
  await s.start(automation)
  const loud = await s.finish()
  expect(loud.lastAt).toBe(loud.lastResult?.at ?? null)
})

test("a thread of an automation looks like a thread of the owner", async () => {
  const { automation: id, name } = automation
  const s = setUp()
  await s.start(automation)
  await s.finish()
  await s.start(null)
  expect((await s.finish()).startedBy).toEqual({ id, name })

  // The owner started this one, and the automation went on with it.
  const own = setUp()
  await own.start(null)
  await own.finish()
  await own.start(automation)
  expect((await own.finish()).startedBy).toBeUndefined()
})

// Bugs: a settle made the thread unread, a quiet run of an automation pulled
// a settled thread back, and the answer to my next message left it there.
test("a settle holds until the thread has news", async () => {
  const s = setUp()
  await s.start(null)
  const before = await s.finish()
  await s.settle()
  const settled = s.summary()
  expect(settled?.settled).toMatchObject({ seq: before.newsSeq })
  expect(settled).toMatchObject({ seq: before.seq, lastAt: before.lastAt })

  await s.start(automation)
  await s.quiet("Nothing new.")
  expect((await s.finish()).settled).toEqual(settled?.settled)

  await s.start(null)
  expect((await s.finish()).settled).toBeUndefined()
})

// Bug: I sent a message to a snoozed thread, and its answer stayed hidden.
test("a message of the owner ends a snooze, and one of an automation does not", async () => {
  const s = setUp()
  await s.start(null)
  await s.finish()
  await s.snooze(Date.now() + 60_000)
  const { snooze } = s.summary() ?? {}
  expect(snooze).toBeDefined()

  await s.start(automation)
  expect((await s.finish()).snooze).toEqual(snooze)

  await s.start(null)
  expect((await s.finish()).snooze).toBeUndefined()
})

// Bug: each card of a sub-agent of Codex that outlived its turn made the
// thread unread and "Done", while the sub-agent still worked. It must not hide
// the answer that the owner did not read yet.
test("the turn of a card of a sub-agent is news at its end", async () => {
  const s = setUp()
  await s.start(null)
  const first = await s.finish()
  const missed = await s.card("approve")
  expect(missed.lastResult).toEqual(first.lastResult)
  expect(unread(missed)).toBe(true)
  // The card is the last news, not the end of its turn.
  expect(missed.newsSeq).toBeLessThan(missed.seq)

  await s.see()
  expect(unread(await s.card("deny"))).toBe(false)
})

/** What a thread says about its last work. */
const endOf = (summary: ThreadSummary | null) => ({
  state: summary?.state,
  needsYou: summary?.needsYou,
  lastResult: summary?.lastResult,
  limit: summary?.limit,
  lastCardAnswer: summary?.lastCardAnswer,
  latestEvent: summary?.latestEvent,
})

// Bug: a turn failed, hit a limit or was stopped while its sub-agent worked.
// The card of the sub-agent then made the thread "Done", with no Retry. Codex
// can take the card back by itself, so the owner never heard of the failure.
test("the card of a sub-agent hides how the last turn ended", async () => {
  const error = { ...stoppedResult, terminalReason: null, subtype: "broken" }
  const limit = {
    type: "rate_limit.sample",
    provider: "claude",
    window: "five_hour",
    status: "rejected",
    utilization: 100,
    resetsAt: Math.floor(Date.now() / 1000) + 3600,
  } as const
  const hold = { kind: "hold" } as const
  const ends: [string, FakeTurn, Partial<ThreadSummary>][] = [
    ["failed", { steps: [hold], result: error }, { state: "failed" }],
    [
      "limit",
      { steps: [{ kind: "event", event: limit }, hold], result: error },
      {
        state: "idle",
        limit: { window: "five_hour", resetsAt: limit.resetsAt },
      },
    ],
    ["stopped", { steps: [hold], result: error }, { state: "idle" }],
  ]
  for (const [name, turn, expected] of ends) {
    const s = setUp()
    s.plays(turn)
    await s.start(null)
    if (name === "stopped") await s.stop()
    await s.finish()
    await waitFor(() => Boolean(s.summary()?.lastResult), "the end is stored")
    const before = endOf(s.summary())
    expect(before).toMatchObject(expected)
    for (const close of ["approve", "deny", "taken back"] as const) {
      expect([name, close, endOf(await s.card(close))]).toEqual([
        name,
        close,
        before,
      ])
    }
    expect([name, endOf(await s.restart())]).toEqual([name, before])
    if (name !== "failed") continue

    // Retry sends the message of the turn that failed, not an empty one.
    s.plays({ steps: [hold], result: s.success })
    await s.retry()
    expect(s.asked()).toEqual(["Watch the deploy."])
    expect((await s.finish()).state).toBe("idle")
  }
})
