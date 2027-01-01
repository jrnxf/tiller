// The title that the agent writes after the first turn (thread screens spec
// 5.2), on the real core with a fake driver and a fake model.
import { isSessionCommand } from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeFakeDriver, stoppedResult, type FakeDriver } from "../drivers/fake"
import { cleanTitle } from "../thread/title"
import { startRunner, type Runner } from "./core"

import type { Command, ThreadSummary } from "@jrnxf/tiller/chat/protocol"

import type { Ask } from "../drivers/ask"
import type { DriverSink } from "../queue/types"

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

const FIRST = "when i push from the app i get 'unknown error'"

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(2)
  }
}

/** One thread of a runner whose small model is `ask`. */
function setUp(ask: Ask, titleLimitMs = 50) {
  const folder = mkdtempSync(join(tmpdir(), "thread-title-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const thread = crypto.randomUUID()
  let runner: Runner
  let driver: FakeDriver | undefined
  let sink: DriverSink | undefined
  let calls = 0
  let status: "success" | "error" = "success"
  function open() {
    const opened = startRunner({
      folder,
      keepAwake: { setTurns() {}, stop() {} },
      makeDriver(input) {
        sink = input.sink
        driver = makeFakeDriver({
          sink: input.sink,
          script: () => ({
            steps: [{ kind: "hold" }],
            result:
              status === "success"
                ? { ...stoppedResult, status, subtype: "success" }
                : stoppedResult,
          }),
        })
        return driver
      },
      titles: {
        fake(input) {
          calls += 1
          return ask(input)
        },
      },
      titleLimitMs,
    })
    cleanups.push(() => opened.stop())
    runner = opened
  }
  open()
  const summary = (): ThreadSummary => {
    const one = runner.threads().find(({ id }) => id === thread)
    if (one === undefined) throw new Error("The list has no such thread.")
    return one
  }
  const idle = () =>
    waitFor(() => ["idle", "failed"].includes(summary().state), "the turn ends")
  const command = (more: object) =>
    runner.command({ id: crypto.randomUUID(), thread, ...more } as Command)
  return {
    summary,
    calls: () => calls,
    agentTitle: (title: string) => sink?.titled(title),
    rename: (title: string) => command({ type: "thread.update", title }),
    delete: () => command({ type: "thread.delete" }),
    nextTurnEnds(how: "success" | "error") {
      status = how
    },
    async create(text = FIRST) {
      await command({
        type: "thread.create",
        runner: "mac-1",
        place: {},
        provider: "fake",
        model: "m",
        permissionMode: "default",
        message: { id: crypto.randomUUID(), text },
      })
      await driver?.held()
    },
    async send(text: string) {
      await command({
        type: "message.send",
        draft: { id: crypto.randomUUID(), text },
        how: "auto",
      })
      await driver?.held()
    },
    async endTurn() {
      driver?.release()
      await idle()
    },
    async restart() {
      await runner.stop()
      open()
      await waitFor(
        () => runner.threads().some(({ id }) => id === thread),
        "the thread opens",
      )
    },
  }
}

// The bug: the title of the agent makes a thread that I read unread, or moves
// it to the top of the list, or the next turn writes another title.
test("the title comes after the first turn, one time, and it is no news", async () => {
  const gate = Promise.withResolvers<unknown>()
  const t = setUp(() => gate.promise)
  await t.create()
  expect(t.summary().title).toBe(FIRST)
  await t.endTurn()
  await waitFor(() => t.calls() === 1, "the call")
  const { title: _first, ...before } = t.summary()
  gate.resolve({ title: "**Unknown error on push**" })
  await waitFor(() => t.summary().title !== FIRST, "the title")
  const { title, ...after } = t.summary()
  expect(title).toBe("Unknown error on push")
  expect(after).toEqual(before)

  await t.send("And now?")
  await t.endTurn()
  await t.restart()
  expect(t.summary().title).toBe("Unknown error on push")
  expect(t.calls()).toBe(1)
})

// The bug: I rename a thread while the agent writes its title, and the title
// of the agent takes my name away.
test("a name that comes while the agent writes stays", async () => {
  const gate = Promise.withResolvers<unknown>()
  const ended = Promise.withResolvers<void>()
  const t = setUp(async () => {
    const answer = await gate.promise
    setTimeout(ended.resolve, 0)
    return answer
  })
  await t.create()
  await t.endTurn()
  await waitFor(() => t.calls() === 1, "the call")
  await t.rename("My push bug")
  gate.resolve({ title: "Unknown error on push" })
  await ended.promise
  expect(t.summary().title).toBe("My push bug")
  await t.restart()
  expect(t.summary().title).toBe("My push bug")
})

// The bug: a model that never answers, or a restart in the middle of the
// call, asks again after each turn and spends my plan.
test("a call that gives no answer keeps the first message and comes no more", async () => {
  const t = setUp(() => new Promise(() => {}))
  await t.create()
  await t.endTurn()
  await waitFor(() => t.calls() === 1, "the call")
  await t.restart()
  await t.send("Go on.")
  await t.endTurn()
  expect(t.summary().title).toBe(FIRST)
  expect(t.calls()).toBe(1)
})

// The bug: my first message fails (no sign-in, no network) or I stop it, the
// one call is spent on it, and the thread never gets a title.
test("a first turn that failed asks for no title, and the next good one does", async () => {
  const t = setUp(() => Promise.resolve({ title: "Unknown error on push" }))
  t.nextTurnEnds("error")
  await t.create()
  await t.endTurn()
  expect(t.calls()).toBe(0)
  t.nextTurnEnds("success")
  await t.send("Try again.")
  await t.endTurn()
  await waitFor(() => t.calls() === 1, "the call")
  await waitFor(() => t.summary().title !== FIRST, "the title")
  expect(t.summary().title).toBe("Unknown error on push")
})

// The bug: a thread that starts with `/model haiku` has that for its title for
// ever, or the agent writes a title about the change of the model.
test("a session command first gives no title, and the first real message does", async () => {
  const prompts: string[] = []
  const t = setUp((input) => {
    prompts.push(input.prompt)
    return Promise.resolve({ title: "Unknown error on push" })
  })
  await t.create("/model haiku")
  await t.endTurn()
  expect(t.calls()).toBe(0)
  await t.send(FIRST)
  expect(t.summary().title).toBe(FIRST)
  await t.endTurn()
  await waitFor(() => t.summary().title !== FIRST, "the title")
  expect(t.summary().title).toBe("Unknown error on push")
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain(FIRST)
  expect(prompts[0]).not.toContain("/model")
})

// The bug: an own command that says what to do counts as `/clear` does, so the
// thread loses its name.
test("only a command that changes the session names no thread", () => {
  for (const text of ["/clear", " /Model haiku ", "/compact keep the plan"]) {
    expect(isSessionCommand(text)).toBe(true)
  }
  for (const text of [
    "/review the login form",
    "/model-check",
    "/usage/log.txt is empty",
    "/model haiku\nFix the login form",
  ]) {
    expect(isSessionCommand(text)).toBe(false)
  }
})

// The bug: the agent process for a title runs on after I delete the thread,
// and it holds the title of the next thread back.
test("a delete of the thread ends its call", async () => {
  let ended = false
  const t = setUp(
    ({ signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => {
          ended = true
          reject(new Error("ended"))
        })
      }),
    60_000,
  )
  await t.create()
  await t.endTurn()
  await waitFor(() => t.calls() === 1, "the call")
  await t.delete()
  expect(ended).toBe(true)
})

// The bug: an ACP agent sends a title with each turn, and the name of the
// thread changes under me. Or a thread from before the update gets one.
test("the first title of an ACP agent stays, and an older thread takes none", async () => {
  const t = setUp(() => Promise.reject(new Error("no call")))
  await t.create()
  t.agentTitle("New session")
  t.agentTitle("Unknown error on push")
  expect(t.summary().title).toBe(FIRST)
  await t.endTurn()
  expect(t.summary().title).toBe("Unknown error on push")
  t.agentTitle("Another subject")
  expect(t.summary().title).toBe("Unknown error on push")
  expect(t.calls()).toBe(0)

  const old = setUp(() => Promise.reject(new Error("failed")))
  await old.create()
  await old.endTurn()
  await old.restart()
  await old.send("Go on.")
  old.agentTitle("Unknown error on push")
  await old.endTurn()
  expect(old.summary().title).toBe(FIRST)
})

// The bug: marks, quotes or a paragraph of the model show in my list.
test.each([
  ['"Fix the `deploy` script."', "Fix the deploy script"],
  ["\n## **Plan report** --since\nThe rest", "Plan report --since"],
  ["‘Don’t drop stderr’", "Don’t drop stderr"],
  ["‮Fix\tthe build\u0007", "Fix the build"],
  ["Wait for CI...", "Wait for CI..."],
  [' "" ', null],
  ["word ".repeat(40), null],
])("%j as a title gives %j", (text, title) => {
  expect(cleanTitle(text)).toBe(title)
})
