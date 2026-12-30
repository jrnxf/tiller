import {
  KEEP_PLANNING_DENY,
  OWNER_PLAN_DENY,
} from "@jrnxf/tiller/chat/protocol"
// The tool server on a real runner core with the fake driver (tools for
// threads spec, sections 5.2 to 5.4). Each test speaks HTTP to the server,
// as Claude Code does, and waits on a state, not on time.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import { startRunner, type Runner } from "../core/core"
import { claudeThreadOptions, makeClaudeDriver } from "../drivers/claude/driver"
import { fakeQuery, load } from "../drivers/claude/fake-query"
import {
  makeFakeDriver,
  stoppedResult,
  type FakeDriver,
  type FakeTurn,
} from "../drivers/fake"
import { threadTools } from "../tools"
import { defineTool, ok } from "../tools/tool"
import { makeTokenRegistry, type TokenRegistry } from "./registry"
import { startToolServer, type ToolServer } from "./server"

import type {
  PermissionResult,
  SDKMessage,
} from "@anthropic-ai/claude-agent-sdk"
import type { Command, MessageFrom } from "@jrnxf/tiller/chat/protocol"

import type { Driver, DriverSink, ToolServerAccess } from "../queue/types"
import type { ThreadSettings } from "../thread/host"
import type { ProcessTable } from "../thread/process"

type Setup = {
  runner: Runner
  server: ToolServer
  registry: TokenRegistry
  /** Each line that the server logged. */
  logs: string[]
  /** The token of each thread, from its driver. */
  tokens: Map<string, string>
  /** The tool servers of each thread, as its driver reads them. */
  accesses: Map<string, ToolServerAccess>
  drivers: Map<string, FakeDriver>
  /** The thread of each call that `poke` ran. */
  poked: string[]
}

/** A turn that stands still until a release. */
const holdTurn = (): FakeTurn => ({
  steps: [{ kind: "hold" }],
  result: { ...stoppedResult, status: "success", subtype: "success" },
})

const processes: ProcessTable = {
  startedAt: async () => null,
  bootedAt: async () => 0,
  end: async () => {},
}

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

function setup(
  validate = async () => true,
  onPoke?: (signal: AbortSignal) => Promise<void>,
  /** Another driver than the fake one, for each thread. */
  makeDriver?: (
    sink: DriverSink,
    access: ToolServerAccess,
    folder: string,
    settings: () => ThreadSettings,
  ) => Driver,
): Setup {
  const folder = mkdtempSync(join(tmpdir(), "tool-server-"))
  const logs: string[] = []
  const tokens = new Map<string, string>()
  const accesses = new Map<string, ToolServerAccess>()
  const drivers = new Map<string, FakeDriver>()
  const poked: string[] = []
  // A test tool that changes something, and one that throws.
  const poke = defineTool({
    name: "poke",
    description: "Changes something.",
    input: z.object({}).refine(validate),
    changes: true,
    async handler(_input, { caller, signal }) {
      await onPoke?.(signal)
      poked.push(caller.thread)
      return ok({ poked: true })
    },
  })
  const boom = defineTool({
    name: "boom",
    description: "Fails.",
    input: z.object({}),
    changes: false,
    async handler() {
      throw new Error(`The tool broke. ${[...tokens.values()].join(" ")}`)
    },
  })
  // The wiring of `runner/main.ts`.
  const registry = makeTokenRegistry()
  const server = startToolServer({
    registry,
    tools: {
      thread: [...threadTools.thread, poke, boom],
      pr: [],
      chat: [],
      automations: [],
      // Two tools of a turn of an automation: one needs a quiet one.
      run: [
        { ...poke, name: "any" },
        { ...poke, name: "hush", serves: ({ quiet }) => quiet === true },
      ],
    },
    log: (line) => logs.push(line),
  })
  const runner = startRunner({
    folder,
    processes,
    keepAwake: { setTurns() {}, stop() {} },
    onDeleted: (thread) => registry.revoke(thread),
    makeDriver({ thread, sink, settings, automation }) {
      const access = server.access(thread, automation)
      accesses.set(thread, access)
      tokens.set(thread, access.token)
      if (makeDriver !== undefined) {
        return makeDriver(sink, access, folder, settings)
      }
      const fake = makeFakeDriver({ sink, script: holdTurn })
      drivers.set(thread, fake)
      return fake
    },
  })
  server.bind(runner)
  cleanups.push(async () => {
    await server.stop()
    await runner.stop()
    rmSync(folder, { recursive: true, force: true })
  })
  return { runner, server, registry, logs, tokens, accesses, drivers, poked }
}

/** Makes a thread whose first turn stands still, and gives its token. */
async function threadIn(s: Setup, permissionMode: string) {
  const thread = crypto.randomUUID()
  const command: Command = {
    id: crypto.randomUUID(),
    thread,
    type: "thread.create",
    runner: "mac-1",
    place: {},
    provider: "fake",
    model: "m",
    permissionMode,
    message: { id: crypto.randomUUID(), text: "Go." },
  }
  const receipt = await s.runner.command(command)
  expect(receipt.state).toBe("accepted")
  const driver = s.drivers.get(thread)
  const token = s.tokens.get(thread)
  if (driver === undefined || token === undefined) {
    throw new Error("The core made no driver.")
  }
  await driver.held()
  return { thread, token, driver }
}

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 3_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

/** One `tools/call`, as Claude Code sends it. */
function call(
  s: Setup,
  token: string,
  name: string,
  headers: Record<string, string> = {},
  path = "/mcp/thread",
) {
  return fetch(`${s.server.url}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: {} },
    }),
  })
}

type CallResult = {
  result?: { isError?: boolean; content: { type: string; text: string }[] }
}

async function resultOf(response: Response) {
  expect(response.status).toBe(200)
  const body = (await response.json()) as CallResult
  if (body.result === undefined) throw new Error("No result.")
  return body.result
}

/** A request with a Host header of its own, which `fetch` does not send. */
async function rawPost(s: Setup, host: string, token: string) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
  const lines = [
    "POST /mcp/thread HTTP/1.1",
    `Host: ${host}`,
    "Content-Type: application/json",
    "Accept: application/json, text/event-stream",
    `Authorization: Bearer ${token}`,
    `Content-Length: ${Buffer.byteLength(body)}`,
    "Connection: close",
    "",
    body,
  ]
  let text = ""
  const { promise, resolve } = Promise.withResolvers<string>()
  await Bun.connect({
    hostname: "127.0.0.1",
    port: s.server.port,
    socket: {
      open(socket) {
        socket.write(lines.join("\r\n"))
      },
      data(_socket, data) {
        text += data.toString()
      },
      close() {
        resolve(text)
      },
    },
  })
  const answer = await promise
  return Number(/^HTTP\/1\.1 (\d+)/.exec(answer)?.[1])
}

describe("the tool server", () => {
  // Bug: the gate checks only the token, so a background shell that
  // outlives its turn (or a leaked token) acts as the thread between turns.
  test("a call with a token after its turn ends still acts as the thread", async () => {
    const s = setup()
    const { thread, token, driver } = await threadIn(s, "default")
    const during = await resultOf(await call(s, token, "list"))
    expect(during.isError).toBeUndefined()

    driver.release()
    await waitFor(() => s.runner.caller(thread) === null, "the turn ends")
    const after = await call(s, token, "list")
    expect(after.status).toBe(401)
    expect(await after.text()).toContain("This thread has no turn that runs.")
  })

  // Bug: the tools of an automation stay with the thread, so a turn of the
  // owner can end with no word to them, or write the note of the automation.
  test("a turn of the owner gets the tools of an automation", async () => {
    const s = setup()
    const { thread, token } = await threadIn(s, "default")
    const offered = () => {
      const run = s.accesses.get(thread)?.urls.run
      return run === undefined ? null : new URL(run).searchParams.get("tools")
    }
    const next = async (from?: MessageFrom) => {
      const before = s.runner.caller(thread)?.turn
      const receipt = await s.runner.command({
        id: crypto.randomUUID(),
        thread,
        type: "message.send",
        draft: { id: crypto.randomUUID(), text: "Go." },
        how: "auto",
        ...(from === undefined ? {} : { from }),
      })
      expect(receipt.state).toBe("accepted")
      s.drivers.get(thread)?.release()
      await waitFor(() => {
        const turn = s.runner.caller(thread)?.turn
        return turn !== undefined && turn !== before
      }, "the next turn runs")
      await s.drivers.get(thread)?.held()
    }
    const calls = async (tool: string) =>
      (await resultOf(await call(s, token, tool, {}, "/mcp/run"))).isError !==
      true
    const run = {
      kind: "automation" as const,
      automation: crypto.randomUUID(),
      name: "Check the deploy",
      run: crypto.randomUUID(),
    }

    expect(offered()).toBeNull()
    expect(await calls("any")).toBe(false)
    await next({ ...run, quiet: true })
    expect(offered()).toBe("any,hush")
    expect(await calls("hush")).toBe(true)
    // The next automation in the same thread is not a quiet one.
    await next(run)
    expect(offered()).toBe("any")
    expect(await calls("hush")).toBe(false)
    expect(await calls("any")).toBe(true)
    await next()
    expect(offered()).toBeNull()
    expect(await calls("any")).toBe(false)
  })

  test("a request still acts after its turn ends during input validation", async () => {
    const validating = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<boolean>()
    const s = setup(async () => {
      validating.resolve()
      return resume.promise
    })
    const { thread, token, driver } = await threadIn(s, "default")
    const pending = call(s, token, "poke")
    await validating.promise
    driver.release()
    await waitFor(() => s.runner.caller(thread) === null, "the turn ends")
    s.registry.revoke(thread)
    resume.resolve(true)
    const result = await resultOf(await pending)
    expect(result.isError).toBe(true)
    expect(s.poked).toEqual([])
  })

  test("a long tool keeps waiting after its caller ends the turn", async () => {
    const started = Promise.withResolvers<void>()
    const s = setup(undefined, async (signal) => {
      started.resolve()
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true })
      })
      signal.throwIfAborted()
    })
    const { token, driver } = await threadIn(s, "default")
    const pending = call(s, token, "poke")
    await started.promise
    driver.release()
    expect((await resultOf(await pending)).isError).toBe(true)
    expect(s.poked).toEqual([])
  })

  test("widening the setting lets a running plan query change something", async () => {
    const s = setup()
    const { thread, token } = await threadIn(s, "plan")
    const receipt = await s.runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "option.set",
      option: "permissionMode",
      value: "default",
    })
    expect(receipt.state).toBe("accepted")
    const result = await resultOf(await call(s, token, "poke"))
    expect(result.isError).toBe(true)
    expect(s.poked).toEqual([])
  })

  // Bug: a web page on the Mac posts to 127.0.0.1 (or rebinds a name of its
  // own to it) and reaches a tool. Both checks come before the token.
  test("a request from a browser page reaches a tool", async () => {
    const s = setup()
    const { thread, token } = await threadIn(s, "dontAsk")
    const origin = await call(s, token, "poke", {
      origin: "http://example.com",
    })
    expect(origin.status).toBe(403)
    expect(await rawPost(s, "example.com", token)).toBe(403)
    expect(await rawPost(s, `localhost:${s.server.port}`, token)).toBe(403)
    expect(s.poked).toEqual([])

    // The same call with no Origin runs.
    const plain = await resultOf(await call(s, token, "poke"))
    expect(plain.isError).toBeUndefined()
    expect(s.poked).toEqual([thread])
  })

  // Bug: the rule names `plan` by its string, or ranks by the wrong end, so
  // the narrowest mode of a driver runs a tool that changes something.
  test("a thread in plan mode can call a tool that changes something", async () => {
    const s = setup()
    const planned = await threadIn(s, "plan")
    const refused = await resultOf(await call(s, planned.token, "poke"))
    expect(refused.isError).toBe(true)
    expect(refused.content[0]?.text).toContain('the mode "plan"')
    // A tool that changes nothing runs in plan mode.
    const read = await resultOf(await call(s, planned.token, "list"))
    expect(read.isError).toBeUndefined()

    // The next rank up runs it.
    const wider = await threadIn(s, "dontAsk")
    const ran = await resultOf(await call(s, wider.token, "poke"))
    expect(ran.isError).toBeUndefined()
    expect(s.poked).toEqual([wider.thread])
  })

  // Bug: Claude Code enters plan mode by itself (EnterPlanMode) in a turn
  // that started in the mode default. The runner keeps the mode of the
  // start, so a tool that changes something runs in plan mode. Measured on
  // 2026-12-23 with a real turn: Claude Code reports the new mode in a
  // status message. With EnterPlanMode and the tool in one assistant
  // message, Claude Code can call the tool server before the driver reads
  // that message, so the play holds it back: only the hook before the call
  // tells the mode.
  test("a Claude turn that entered plan mode by itself can call a tool that changes something", async () => {
    const [init, ...rest] = load("text")
    if (init === undefined) throw new Error("The recording is empty.")
    const entered = {
      type: "system",
      subtype: "status",
      status: null,
      permissionMode: "plan",
      uuid: crypto.randomUUID(),
      session_id: init.session_id,
    } as SDKMessage
    // The hook of the call runs, then the turn stands still with the status
    // message still in the queue.
    await expectPlanRefusal(
      [init, entered, ...rest],
      [
        {
          at: 1,
          toolName: "mcp__thread__poke",
          toolUseID: "toolu_poke",
          permissionMode: "plan",
        },
      ],
    )
  })

  // Bug: a subagent runs in its own mode (AgentDefinition.permissionMode),
  // and its hook carries that mode. The tool server cannot tell the agents
  // apart, so a subagent in default that calls between the hook of a main
  // agent in plan and its call opened that call.
  test("a subagent in a wider mode does not open the call of a main agent in plan", async () => {
    await expectPlanRefusal(load("text"), [
      {
        at: 1,
        toolName: "mcp__thread__poke",
        toolUseID: "toolu_main",
        permissionMode: "plan",
      },
      {
        at: 1,
        toolName: "mcp__thread__poke",
        toolUseID: "toolu_sub",
        permissionMode: "default",
        agentId: "agent-1",
      },
    ])
  })

  // Bug: Claude Code enters plan mode by itself (EnterPlanMode), but the
  // mode setting of the thread kept the mode of the owner. The mode pick
  // showed the old mode, and later turns stayed in plan, so the thread tools
  // refused each change. Claude Code reports each mode it takes in a status
  // message, and an approved ExitPlanMode takes it back to the mode before
  // plan (`prePlanMode` of claude 2.1.332).
  test("the mode setting follows the agent into plan and back to the owner's mode", async () => {
    // A turn with no task ends its process, so each turn is a new one.
    const sdk = fakeQuery([
      { messages: turn("acceptEdits", "plan") },
      { messages: turn("plan", "default"), holdAt: 3 },
      { messages: load("text") },
    ])
    const s = claudeSetup(sdk)
    const thread = await claudeThread(s, "acceptEdits")
    await turnsEnd(s, thread, 1)
    expect(s.runner.modeOf(thread)?.setting).toBe("plan")

    // The next turn starts in plan, as the agent left it. Claude Code that
    // starts in plan leaves it for default, and the thread goes back to the
    // mode before plan, with the agent.
    await send(s, thread)
    await sdk.held()
    expect(sdk.calls[1]?.options.permissionMode).toBe("plan")
    expect(s.runner.modeOf(thread)?.running).toBe("plan")
    await waitFor(
      () => (sdk.calls[1]?.changes.length ?? 0) > 0,
      "the agent goes back to the mode before plan",
    )
    expect(sdk.calls[1]?.changes).toEqual([{ mode: "acceptEdits" }])
    expect(s.runner.modeOf(thread)?.setting).toBe("acceptEdits")
    sdk.release()
    await turnsEnd(s, thread, 2)

    await send(s, thread)
    await turnsEnd(s, thread, 3)
    expect(sdk.calls[2]?.options.permissionMode).toBe("acceptEdits")
  })

  // Bug: the setting follows a wider mode that the agent reports, so an
  // approved ExitPlanMode widens a thread that the owner set to plan, and
  // its thread tools change something (rule of PR 653).
  test("an approved ExitPlanMode does not widen a thread that the owner set to plan", async () => {
    const sdk = fakeQuery([{ messages: turn("plan", "default"), holdAt: 3 }])
    const s = claudeSetup(sdk)
    const thread = await claudeThread(s, "plan")
    await sdk.held()
    await waitFor(
      () => (sdk.calls[0]?.changes.length ?? 0) > 0,
      "the agent goes back to plan",
    )
    expect(sdk.calls[0]?.changes).toEqual([{ mode: "plan" }])
    sdk.release()
    await turnsEnd(s, thread, 1)
    expect(s.runner.modeOf(thread)?.setting).toBe("plan")
    const updates = (s.runner.log(thread) ?? []).filter(
      (entry) => entry.event.type === "thread.update",
    )
    expect(updates).toEqual([])
  })

  // Bug: with no mode of the owner (Claude decides, ""), the setting takes
  // the default mode that Claude Code reports after a plan round trip. The
  // next turn then starts in a ranked mode, so its thread tools change
  // something, where "" counts as the narrowest caller.
  test("a plan round trip leaves a Claude decides thread on its unranked mode", async () => {
    const sdk = fakeQuery([
      { messages: turn("default", "plan") },
      { messages: turn("plan", "default") },
      { messages: load("text"), holdAt: 1 },
    ])
    const s = claudeSetup(sdk)
    const thread = await claudeThread(s, "")
    await turnsEnd(s, thread, 1)
    expect(s.runner.modeOf(thread)?.setting).toBe("plan")
    await send(s, thread)
    await turnsEnd(s, thread, 2)
    expect(s.runner.modeOf(thread)?.setting).toBe("")
    expect(sdk.calls[1]?.changes).toEqual([])

    await send(s, thread)
    await sdk.held()
    expect(sdk.calls[2]?.options.permissionMode).toBeUndefined()
    expect(s.runner.caller(thread)?.mode).toBe("")
    const token = s.tokens.get(thread)
    if (token === undefined) throw new Error("The core made no driver.")
    const refused = await resultOf(await call(s, token, "poke"))
    expect(refused.isError).toBe(true)
    expect(s.poked).toEqual([])
    sdk.release()
    await turnsEnd(s, thread, 3)
  })

  // Bug: in a Claude decides thread, a plan round trip in one process left
  // the driver on `default` while the setting went back to "". The next
  // message of the owner then needed a new process, and the live query
  // ended with its background tasks.
  test("a plan round trip in a Claude decides thread keeps its live query and tasks", async () => {
    const live = load("live-query")
    const readBack = live.findIndex(
      (m) => m.type === "user" && "isReplay" in m && m.isReplay === true,
    )
    const end = live.findIndex((m) => m.type === "result")
    const status = (permissionMode: string) =>
      ({
        type: "system",
        subtype: "status",
        status: null,
        permissionMode,
        uuid: crypto.randomUUID(),
        session_id: live[0]?.session_id,
      }) as SDKMessage
    const sdk = fakeQuery([
      {
        messages: [
          ...live.slice(0, readBack + 1),
          status("plan"),
          ...live.slice(readBack + 1, end),
          status("default"),
          ...live.slice(end),
        ],
      },
    ])
    const s = claudeSetup(sdk)
    const thread = await claudeThread(s, "")
    await turnsEnd(s, thread, 1)
    expect(s.runner.modeOf(thread)?.setting).toBe("")

    await send(s, thread)
    await turnsEnd(s, thread, 2)
    // The second message of the owner went into the same process.
    expect(sdk.calls).toHaveLength(1)
    expect(sdk.calls[0]?.prompts).toHaveLength(2)
    expect(sdk.calls[0]?.stoppedTasks).toEqual([])
    expect(sdk.calls[0]?.changes).toEqual([])
  })

  /** Waits for the `result` of turn `count` of the thread. */
  async function turnsEnd(s: Setup, thread: string, count: number) {
    const results = () =>
      (s.runner.log(thread) ?? []).filter(
        (entry) => entry.event.type === "result",
      ).length
    await waitFor(() => results() >= count, `turn ${count} ends`)
  }

  /**
   * One Claude turn in the mode `from`, whose agent takes the mode `to` by
   * itself, as the status message of Claude Code reports it. The read-back
   * of the message comes after the init, so a play can hold more turns.
   */
  function turn(from: string, to: string): SDKMessage[] {
    const [init, ...rest] = load("text")
    if (init === undefined) throw new Error("The recording is empty.")
    const session = init.session_id
    return [
      { ...init, permissionMode: from } as SDKMessage,
      {
        type: "user",
        message: { role: "user", content: "" },
        parent_tool_use_id: null,
        isReplay: true,
        uuid: crypto.randomUUID(),
        session_id: session,
      } as SDKMessage,
      {
        type: "system",
        subtype: "status",
        status: null,
        permissionMode: to,
        uuid: crypto.randomUUID(),
        session_id: session,
      } as SDKMessage,
      ...rest,
    ]
  }

  /** A runner whose Claude driver reads the setting of each thread. */
  function claudeSetup(sdk: ReturnType<typeof fakeQuery>) {
    return setup(undefined, undefined, (sink, access, folder, settings) =>
      makeClaudeDriver({
        sink,
        threadTools: access,
        cwd: tmpdir(),
        projectSettings: () => false,
        dataFolder: folder,
        options: () => claudeThreadOptions(settings()),
        query: sdk.query,
      }),
    )
  }

  async function claudeThread(
    s: Setup,
    permissionMode: string,
    from?: MessageFrom,
  ) {
    const thread = crypto.randomUUID()
    const receipt = await s.runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "thread.create",
      runner: "mac-1",
      place: {},
      provider: "claude",
      model: "claude-haiku-5-5",
      permissionMode,
      message: { id: crypto.randomUUID(), text: "Go." },
      ...(from === undefined ? {} : { from }),
    })
    expect(receipt.state).toBe("accepted")
    return thread
  }

  /** Sends a message of the owner, and gives the id of its command. */
  async function send(s: Setup, thread: string) {
    const id = crypto.randomUUID()
    const receipt = await s.runner.command({
      id,
      thread,
      type: "message.send",
      draft: { id: crypto.randomUUID(), text: "Go on." },
      how: "auto",
    })
    expect(receipt.state).toBe("accepted")
    return id
  }

  /** Runs the hooks in a Claude turn that started in default, then calls a tool that changes something, which must be refused. */
  async function expectPlanRefusal(
    messages: SDKMessage[],
    hooks: NonNullable<Parameters<typeof fakeQuery>[0][number]["hooks"]>,
  ) {
    const sdk = fakeQuery([{ messages, hooks, holdAt: 1 }])
    const s = setup(undefined, undefined, (sink, access, folder) =>
      makeClaudeDriver({
        sink,
        threadTools: access,
        cwd: tmpdir(),
        projectSettings: () => false,
        dataFolder: folder,
        options: () => ({ mode: "default" }),
        query: sdk.query,
      }),
    )
    const thread = crypto.randomUUID()
    const receipt = await s.runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "thread.create",
      runner: "mac-1",
      place: {},
      provider: "claude",
      model: "claude-haiku-5-5",
      permissionMode: "default",
      message: { id: crypto.randomUUID(), text: "Go." },
    })
    expect(receipt.state).toBe("accepted")
    await sdk.held()
    const token = s.tokens.get(thread)
    if (token === undefined) throw new Error("The core made no driver.")

    const refused = await resultOf(await call(s, token, "poke"))
    expect(refused.isError).toBe(true)
    expect(refused.content[0]?.text).toContain('the mode "plan"')
    expect(s.poked).toEqual([])
    sdk.release()
    await waitFor(() => s.runner.caller(thread) === null, "the turn ends")
  }

  // Bug: a delete keeps the hash in the registry, so the token of a gone
  // thread resolves, and a new thread that reuses nothing still fails open.
  test("a token of a deleted thread still resolves", async () => {
    const s = setup()
    const { thread, token, driver } = await threadIn(s, "default")
    expect(s.registry.resolve(token)).toBe(thread)
    driver.release()
    await waitFor(() => s.runner.caller(thread) === null, "the turn ends")

    const receipt = await s.runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "thread.delete",
    })
    expect(receipt.state).toBe("accepted")
    expect(s.registry.resolve(token)).toBeNull()
  })

  // Bug: a refusal or a failure logs the request or its headers, so the
  // token lands in the runner log file, which outlives the token.
  test("the thread token shows in the runner log", async () => {
    const s = setup()
    const { thread, token, driver } = await threadIn(s, "plan")
    const other = await threadIn(s, "default")
    const answers: Response[] = [
      await call(s, token, "list", { origin: "http://example.com" }),
      await call(s, `${token}x`, "list"),
      await call(s, token, "list", {}, `/mcp/${token}`),
      await call(s, token, "boom"),
      await call(s, token, "poke"),
      await call(s, token, "no-such-tool"),
    ]
    expect(await rawPost(s, `${token}.example.com`, token)).toBe(403)
    driver.release()
    await waitFor(() => s.runner.caller(thread) === null, "the turn ends")
    answers.push(await call(s, token, "list"))

    const bodies = await Promise.all(answers.map((one) => one.text()))
    expect(answers.map((one) => one.status)).toEqual([
      403, 401, 404, 200, 200, 200, 401,
    ])
    // Each refusal and the failed tool left a line.
    expect(s.logs.length).toBeGreaterThanOrEqual(6)
    expect(bodies.join(" ")).not.toContain("The tool broke.")
    expect(s.logs.join(" ")).toContain("The tool broke.")
    for (const text of [...s.logs, ...bodies]) {
      expect(text.includes(token) || text.includes(other.token)).toBe(false)
    }
  })

  /**
   * A runner whose agent ends the plan of its first turn. It gives the
   * answers that Claude Code got. With `steers`, the agent reads one more
   * message after the plan. The turn stands still at the message `holdAt`:
   * 1 is before the plan, and 4 is after it.
   */
  function planSetup(
    from: string,
    { steers = false, holdAt }: { steers?: boolean; holdAt?: number } = {},
  ) {
    const messages = turn(from, "plan")
    const readBack = messages[1]
    if (steers && readBack !== undefined) messages.splice(4, 0, readBack)
    const sdk = fakeQuery([
      {
        messages,
        ask: {
          toolName: "ExitPlanMode",
          input: { plan: "Edit a file." },
          at: 3,
          toolUseID: "exit",
        },
        ...(holdAt === undefined ? {} : { holdAt }),
      },
      { messages: load("text") },
    ])
    const answers: (PermissionResult | null)[] = []
    const s = setup(undefined, undefined, (sink, access, folder, settings) =>
      makeClaudeDriver({
        sink,
        threadTools: access,
        cwd: tmpdir(),
        dataFolder: folder,
        options: () => claudeThreadOptions(settings()),
        ownerMode: () => settings().ownerMode ?? "",
        ownerAsks: () => settings().ownerAsks ?? true,
        projectSettings: () => false,
        query: ({ prompt, options }) => {
          const canUseTool = options?.canUseTool
          if (canUseTool === undefined) throw new Error("No canUseTool.")
          return sdk.query({
            prompt,
            options: {
              ...options,
              canUseTool: async (name, input, ask) => {
                const answer = await canUseTool(name, input, ask)
                answers.push(answer)
                return answer
              },
            },
          })
        },
      }),
    )
    const events = (thread: string, type: string) =>
      (s.runner.log(thread) ?? [])
        .map((entry) => entry.event)
        .filter((event) => event.type === type)
    const card = async (thread: string) => {
      await waitFor(() => events(thread, "approval").length > 0, "the card")
      return String(events(thread, "approval")[0]?.id)
    }
    const press = (thread: string, approval: string, option: string) =>
      s.runner.command({
        id: crypto.randomUUID(),
        thread,
        type: "approval.answer",
        approval,
        answer: { option },
      })
    return { s, sdk, answers, events, card, press }
  }

  // Bug: an allow alone builds the plan in `default`, whatever the mode pick
  // of the thread shows, and the press of a second device changes the mode
  // of a build that runs. And a build still counts as plan for the thread
  // tools, because its turn started there.
  test("a plan builds in the mode that the owner picked, and the thread names it", async () => {
    const { s, sdk, answers, card, press } = planSetup("plan", {
      holdAt: 4,
    })
    const thread = await claudeThread(s, "plan")
    const approval = await card(thread)
    expect(s.runner.caller(thread)?.mode).toBe("plan")
    const [first, second] = await Promise.all([
      press(thread, approval, "build-acceptEdits"),
      press(thread, approval, "build-default"),
    ])
    expect([first.state, second.state]).toEqual(["accepted", "refused"])
    await sdk.held()
    expect(s.runner.caller(thread)?.mode).toBe("acceptEdits")
    sdk.release()
    await turnsEnd(s, thread, 1)
    expect(answers).toMatchObject([
      {
        behavior: "allow",
        updatedPermissions: [
          { type: "setMode", mode: "acceptEdits", destination: "session" },
        ],
      },
    ])
    expect(s.runner.modeOf(thread)?.setting).toBe("acceptEdits")
    // No late change puts Claude Code back in plan.
    expect(sdk.calls[0]?.changes).toEqual([])
  })

  // Bug: a typed message waits in the queue behind the card, so the owner
  // gets no answer until they press a button too.
  test("a message of the owner keeps the thread planning and closes the card", async () => {
    const { s, answers, events, card } = planSetup("plan", { steers: true })
    const thread = await claudeThread(s, "plan")
    await card(thread)
    await send(s, thread)
    await turnsEnd(s, thread, 1)
    expect(answers).toMatchObject([
      { behavior: "deny", message: KEEP_PLANNING_DENY },
    ])
    expect(events(thread, "approval.update")).toMatchObject([
      { state: "denied", option: "keep-planning" },
    ])
    // The agent reads the message in this turn.
    expect(events(thread, "steer.read")).toHaveLength(1)
    expect(s.runner.modeOf(thread)?.setting).toBe("plan")
  })

  // Bug: a message that waited in the queue before the card, and that the
  // owner then steers, leaves the card open. The agent does not read it, and
  // "Build it" builds the old plan.
  test("a queued message that the owner steers closes the card", async () => {
    const { s, sdk, answers, events, card } = planSetup("plan", {
      steers: true,
      holdAt: 1,
    })
    const thread = await claudeThread(s, "plan")
    await sdk.held()
    const queued = await send(s, thread)
    sdk.release()
    await card(thread)
    const steered = await s.runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "queue.steer",
      queued,
    })
    expect(steered.state).toBe("accepted")
    await turnsEnd(s, thread, 1)
    expect(answers).toMatchObject([
      { behavior: "deny", message: KEEP_PLANNING_DENY },
    ])
    expect(events(thread, "approval.update")).toMatchObject([
      { state: "denied", option: "keep-planning" },
    ])
    expect(events(thread, "steer.read")).toHaveLength(1)
  })

  // Bug: an automation in plan mode waits for a card that nobody reads, so
  // its run never ends.
  test("a plan of an automation goes back as text, with no card", async () => {
    const { s, answers, events } = planSetup("plan")
    const thread = await claudeThread(s, "plan", {
      kind: "automation",
      automation: crypto.randomUUID(),
      name: "Plan the week",
      run: crypto.randomUUID(),
    })
    await turnsEnd(s, thread, 1)
    expect(events(thread, "approval")).toEqual([])
    expect(answers).toMatchObject([
      { behavior: "deny", message: OWNER_PLAN_DENY },
    ])
  })

  // Bug: an owner who steers the plan turn of an automation gets the plan as
  // text, with no card to press.
  test("an owner who steers a turn of an automation gets the card", async () => {
    const { s, sdk, answers, card, press } = planSetup("plan", {
      steers: true,
      holdAt: 1,
    })
    const automation = {
      kind: "automation" as const,
      automation: crypto.randomUUID(),
      name: "Plan the week",
      run: crypto.randomUUID(),
    }
    const thread = await claudeThread(s, "plan", automation)
    await sdk.held()
    const queued = await send(s, thread)
    const steered = await s.runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "queue.steer",
      queued,
    })
    expect(steered.state).toBe("accepted")
    sdk.release()
    await press(thread, await card(thread), "build-default")
    await turnsEnd(s, thread, 1)
    expect(answers).toMatchObject([{ behavior: "allow" }])
  })

  // Bug: a process that started with no mode took the owner mode
  // acceptEdits, then made a plan round trip. The driver went back to no
  // mode, so the next message of the owner sent acceptEdits to Claude Code
  // again, and its answer reached the sink as a new running mode.
  test("a plan round trip keeps the owner mode that a no-mode process took", async () => {
    const live = load("live-query")
    const readBack = live.findIndex(
      (m) => m.type === "user" && "isReplay" in m && m.isReplay === true,
    )
    const end = live.findIndex((m) => m.type === "result")
    const status = (permissionMode: string) =>
      ({
        type: "system",
        subtype: "status",
        status: null,
        permissionMode,
        uuid: crypto.randomUUID(),
        session_id: live[0]?.session_id,
      }) as SDKMessage
    const sdk = fakeQuery([
      {
        holdAt: readBack + 1,
        messages: [
          ...live.slice(0, readBack + 1),
          status("plan"),
          ...live.slice(readBack + 1, end),
          status("acceptEdits"),
          ...live.slice(end),
        ],
      },
    ])
    const s = claudeSetup(sdk)
    const thread = await claudeThread(s, "")
    await sdk.held()
    const receipt = await s.runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "option.set",
      option: "permissionMode",
      value: "acceptEdits",
    })
    expect(receipt.state).toBe("accepted")
    expect(sdk.calls[0]?.changes).toEqual([{ mode: "acceptEdits" }])
    sdk.release()
    await turnsEnd(s, thread, 1)

    await send(s, thread)
    await turnsEnd(s, thread, 2)
    expect(sdk.calls).toHaveLength(1)
    expect(sdk.calls[0]?.prompts).toHaveLength(2)
    expect(sdk.calls[0]?.changes).toEqual([{ mode: "acceptEdits" }])
  })
})
