// The automation tools of a thread, end to end (automations spec 5.12, issue
// 10): the runner core with a fake driver, its tool server, and the API of
// the hub with Postgres. Each call speaks HTTP to the tool server, as the
// agent does.
import {
  type Automation,
  type AutomationLinkEvent,
  type AutomationList,
  type Command,
  type Draft,
  isAutomationFrom,
  type MessageFrom,
  PROTOCOL_VERSION,
  type ThreadPlace,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loadConfig } from "@/platform/config"
import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { engineRoutes } from "@/platform/http/engine-routes"
import { startServer, type HttpServer } from "@/platform/http/server"
import { loadRegistry } from "@/platform/registry"
import { createExecutor, type Executor } from "@/platform/runs/executor"
import { createFakeRunner } from "@/platform/runtime/fake-runner"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { startRunner, type Runner } from "@/runner/core/core"
import {
  makeFakeDriver,
  stoppedResult,
  type FakeDriver,
} from "@/runner/drivers/fake"
import { makeAutomationApi } from "@/runner/hub/automations"
import { makeTokenRegistry } from "@/runner/mcp/registry"
import { startToolServer, type ToolServer } from "@/runner/mcp/server"
import { threadTools } from "@/runner/tools"
import { servedTools } from "@/runner/tools/tool"
import { signIn } from "@/tests/support/sign-in"

const NEW_YORK = "America/New_York"

let postgres: TestPostgres
let db: Db
let executor: Executor
let hub: HttpServer

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  await runMigrations({ connectionString: postgres.url })
  db = createDb(postgres.url)
  const config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "https://tiller.example.com",
  })
  const registry = await loadRegistry(join(import.meta.dir, "fixtures/agents"))
  executor = createExecutor({
    db,
    registry,
    runner: createFakeRunner({ recordings: "text" }),
    liveRunLimit: config.liveRunLimit,
  })
  hub = startServer({
    config,
    deps: { db, engine: engineRoutes({ config, registry, db, executor }) },
    port: 0,
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await hub?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

type Setup = {
  runner: Runner
  server: ToolServer
  tokens: Map<string, string>
  drivers: Map<string, FakeDriver>
  /** Holds each write, or each read, of the tools until it resolves. */
  gate: { wait: Promise<void> | null; reads: boolean; reached: () => void }
  /** The automations of the hub, as the runner may read them. */
  automations(): Promise<Automation[]>
}

/** A runner that is paired with the hub, and its tool server. */
async function setup(): Promise<Setup> {
  const folder = mkdtempSync(join(tmpdir(), "automation-tools-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const registry = makeTokenRegistry()
  const server = startToolServer({
    registry,
    tools: threadTools,
    paired: () => true,
    log() {},
  })
  const tokens = new Map<string, string>()
  const drivers = new Map<string, FakeDriver>()
  const gate: Setup["gate"] = { wait: null, reads: false, reached() {} }
  const url = `http://127.0.0.1:${hub.port}`
  let credential = ""
  const runner = startRunner({
    folder,
    keepAwake: { setTurns() {}, stop() {} },
    automations: makeAutomationApi({
      hub: () => ({ url, credential }),
      async fetch(input, init) {
        const response = await fetch(input, init)
        if (gate.wait !== null && (init?.method === "GET") === gate.reads) {
          gate.reached()
          await gate.wait
        }
        return response
      },
    }),
    makeDriver({ thread, sink }) {
      tokens.set(thread, server.access(thread).token)
      const fake = makeFakeDriver({
        sink,
        script: () => ({
          steps: [{ kind: "hold" }],
          result: { ...stoppedResult, status: "success", subtype: "success" },
        }),
      })
      drivers.set(thread, fake)
      return fake
    },
  })
  server.bind(runner)
  cleanups.push(async () => {
    await server.stop()
    await runner.stop()
  })
  await db.query(
    "INSERT INTO hub_runners (id, name, version) VALUES ($1, 'Mac', $2)",
    [runner.id, PROTOCOL_VERSION],
  )
  credential = (await signIn(db, { runner: runner.id })).secret
  return {
    runner,
    server,
    tokens,
    drivers,
    gate,
    async automations() {
      const response = await fetch(`${url}/v1/automations`, {
        headers: { authorization: `Bearer ${credential}` },
      })
      return ((await response.json()) as AutomationList).automations
    },
  }
}

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

const draft = (timeZone?: string): Draft => ({
  id: crypto.randomUUID(),
  text: "Remind me to check the deploy every weekday at 9.",
  ...(timeZone === undefined ? {} : { timeZone }),
})

/** A thread whose first turn stands still, so its agent can call tools. */
async function startThread(
  s: Setup,
  {
    timeZone = NEW_YORK,
    mode = "acceptEdits",
    place = {},
  }: {
    timeZone?: string | null
    mode?: string
    place?: ThreadPlace
  } = {},
): Promise<string> {
  const thread = crypto.randomUUID()
  const command: Command = {
    id: crypto.randomUUID(),
    thread,
    type: "thread.create",
    runner: s.runner.id,
    place,
    provider: "claude",
    model: "claude-haiku-5-5",
    permissionMode: mode,
    message: draft(timeZone ?? undefined),
  }
  expect((await s.runner.command(command)).state).toBe("accepted")
  await waitFor(() => s.runner.caller(thread) !== null, "the turn runs")
  return thread
}

/** Sends a message that waits for the turn, then ends that turn. */
async function nextTurn(
  s: Setup,
  thread: string,
  { timeZone, from }: { timeZone?: string; from?: MessageFrom },
) {
  const before = s.runner.caller(thread)?.turn
  const receipt = await s.runner.command({
    // The hub sends a run with its own id.
    id:
      from !== undefined && isAutomationFrom(from)
        ? from.run
        : crypto.randomUUID(),
    thread,
    type: "message.send",
    draft: draft(timeZone),
    how: "auto",
    ...(from === undefined ? {} : { from }),
  })
  expect(receipt.state).toBe("accepted")
  await s.drivers.get(thread)?.held()
  s.drivers.get(thread)?.release()
  await waitFor(() => {
    const turn = s.runner.caller(thread)?.turn
    return turn !== undefined && turn !== before
  }, "the next turn runs")
}

type Answer = { error: string | null; value: Record<string, unknown> }

async function call(
  s: Setup,
  thread: string,
  name: string,
  args: Record<string, unknown> = {},
  server = "automations",
): Promise<Answer> {
  const response = await fetch(`${s.server.url}/mcp/${server}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${s.tokens.get(thread)}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: { "claudecode/toolUseId": `toolu_${crypto.randomUUID()}` },
      },
    }),
  })
  expect(response.status).toBe(200)
  const { result } = (await response.json()) as {
    result: { isError?: boolean; content: { text: string }[] }
  }
  const text = result.content[0]?.text ?? ""
  return result.isError === true
    ? { error: text, value: {} }
    : { error: null, value: JSON.parse(text) as Record<string, unknown> }
}

function receipts(s: Setup, thread: string): AutomationLinkEvent[] {
  return (s.runner.log(thread) ?? []).flatMap(({ event }) =>
    event.type === "automation.link" ? [event as AutomationLinkEvent] : [],
  )
}

const weekdays = {
  name: "Check the deploy",
  text: "Check the deploy.",
  cron: "0 9 * * 1-5",
}

/** The hours of the due times of an automation in New York. */
function hoursInNewYork(times: readonly number[]): number[] {
  const hour = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    hourCycle: "h23",
    timeZone: NEW_YORK,
  })
  return times.map((at) => Number(hour.format(at)))
}

test("a sentence in a thread on a UTC machine makes a UTC reminder", async () => {
  const machine = process.env.TZ
  process.env.TZ = "UTC"
  cleanups.push(() => {
    if (machine === undefined) delete process.env.TZ
    else process.env.TZ = machine
  })
  const s = await setup()

  // An app that names no zone gets a question, not a guess.
  const thread = await startThread(s, { timeZone: null })
  expect((await call(s, thread, "remind", weekdays)).error).toBe(
    "No time zone came with the message. Ask the owner for their time zone.",
  )
  expect(await s.automations()).toEqual([])

  // This message waits in the queue, and keeps the zone it was sent with.
  await nextTurn(s, thread, { timeZone: NEW_YORK })
  expect((await call(s, thread, "remind", weekdays)).error).toBeNull()
  const [made] = await s.automations()
  expect(made?.trigger).toMatchObject({ rule: { timeZone: NEW_YORK } })
  expect(hoursInNewYork(made?.next ?? [])).toEqual([9, 9, 9])
  expect(made?.thread).toBe(thread)
})

test("a later sentence makes a twin", async () => {
  const s = await setup()
  const thread = await startThread(s)
  const first = await call(s, thread, "remind", weekdays)
  expect(first.error).toBeNull()

  // The refusal names the first one, so the agent can change it.
  const evening = { ...weekdays, cron: "0 18 * * 1-5" }
  const second = await call(s, thread, "remind", evening)
  expect(second.error).toContain(String(first.value.id))

  const changed = await call(s, thread, "change", {
    id: first.value.id,
    cron: evening.cron,
  })
  expect(changed.error).toBeNull()
  const all = await s.automations()
  expect(all.map(({ id }) => id)).toEqual([String(first.value.id)])
  expect(hoursInNewYork(all[0]?.next ?? [])).toEqual([18, 18, 18])

  // The receipt of the change holds both times, for the card.
  const [made, change] = receipts(s, thread)
  expect(made).toMatchObject({ act: "made", automation: first.value.id })
  expect(made?.before).toBeUndefined()
  expect(change?.act).toBe("changed")
  expect(hoursInNewYork(change?.before?.next ?? [])).toEqual([9, 9, 9])
  expect(hoursInNewYork(change?.after.next ?? [])).toEqual([18, 18, 18])
})

test("a thread in a narrow mode makes an automation in a wider mode", async () => {
  const s = await setup()
  const thread = await startThread(s, { mode: "acceptEdits" })
  const work = {
    name: "Fix the build",
    prompt: "Fix the build.",
    cron: "0 9 * * *",
  }
  // The default of the owner is `auto`, so only the thread refuses this.
  const wide = await call(s, thread, "automate", { ...work, mode: "auto" })
  expect(wide.error).toContain('wider than the mode "acceptEdits"')
  expect(await s.automations()).toEqual([])

  const made = await call(s, thread, "automate", work)
  expect(made.error).toBeNull()
  const [automation] = await s.automations()
  expect(automation).toMatchObject({
    permissionMode: "acceptEdits",
    result: "fresh_session",
    thread,
  })

  // The owner narrows the thread. Its agent gives the wide automation no
  // new work, until the change narrows the automation too.
  await s.runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "option.set",
    option: "permissionMode",
    value: "default",
  })
  const text = { id: made.value.id, prompt: "Delete the build." }
  expect((await call(s, thread, "change", text)).error).toContain(
    'wider than the mode "default"',
  )
  expect(
    (await call(s, thread, "change", { ...text, mode: "default" })).error,
  ).toBeNull()
  expect((await s.automations())[0]).toMatchObject({
    prompt: "Delete the build.",
    permissionMode: "default",
  })
})

test("a thread with no hub offers the automation tools", async () => {
  let paired = false
  const registry = makeTokenRegistry()
  const server = startToolServer({
    registry,
    tools: threadTools,
    paired: () => paired,
    log() {},
  })
  cleanups.push(() => server.stop())
  const access = server.access(crypto.randomUUID())
  const names = () => servedTools(access).map(({ name }) => name)
  expect(names()).toEqual(["thread", "pr", "chat"])
  const answer = await fetch(`${server.url}/mcp/automations`, {
    method: "POST",
    headers: { authorization: `Bearer ${access.token}` },
  })
  expect(answer.status).toBe(404)
  // A pairing while the runner runs counts for the next start of an agent.
  paired = true
  expect(names()).toContain("automations")
})

test("a run of an automation makes more automations", async () => {
  const s = await setup()
  const thread = await startThread(s)
  const { value } = await call(s, thread, "remind", weekdays)
  await nextTurn(s, thread, {
    from: {
      kind: "automation",
      automation: crypto.randomUUID(),
      name: "Fix the build",
      run: crypto.randomUUID(),
    },
  })
  const more = { ...weekdays, name: "One more", timeZone: NEW_YORK }
  expect((await call(s, thread, "remind", more)).error).toContain(
    "No message of the owner started this turn",
  )
  expect(await s.automations()).toHaveLength(1)
  // It can end its own work.
  expect((await call(s, thread, "pause", { id: value.id })).error).toBeNull()
  expect((await s.automations())[0]?.state).toBe("paused")
})

test("a thread changes the reminder of another thread", async () => {
  const s = await setup()
  const maker = await startThread(s)
  const { value } = await call(s, maker, "remind", weekdays)
  const other = await startThread(s)
  for (const tool of ["change", "pause", "delete"]) {
    const args = tool === "change" ? { name: "Mine" } : {}
    const answer = await call(s, other, tool, { id: value.id, ...args })
    expect(answer.error).toContain("This thread did not make that automation")
  }
  expect((await call(s, other, "list")).value.automations).toEqual([])
  expect((await s.automations())[0]).toMatchObject({
    name: weekdays.name,
    state: "active",
  })
})

test("a new hour moves a reminder in Paris time to New York", async () => {
  const s = await setup()
  const thread = await startThread(s)
  const paris = { ...weekdays, timeZone: "Europe/Paris" }
  const { value } = await call(s, thread, "remind", paris)
  const later = { id: value.id, cron: "0 10 * * 1-5" }
  expect((await call(s, thread, "change", later)).error).toContain(
    "in the time zone Europe/Paris, and the device of the owner is in America/New_York",
  )
  const named = { ...later, timeZone: "Europe/Paris" }
  expect((await call(s, thread, "change", named)).error).toBeNull()
  expect((await s.automations())[0]?.trigger.rule).toEqual({
    type: "cron",
    cron: "0 10 * * 1-5",
    timeZone: "Europe/Paris",
  })
})

test("a change drops a field that it does not know, and says it is done", async () => {
  const s = await setup()
  const thread = await startThread(s)
  const { value } = await call(s, thread, "remind", weekdays)
  const answer = await call(s, thread, "change", {
    id: value.id,
    cron: "0 7 * * 1-5",
    message: "Check the deploy and the docs.",
  })
  expect(answer.error).toContain("message")
  expect((await s.automations())[0]).toMatchObject({
    prompt: weekdays.text,
    trigger: { rule: { cron: weekdays.cron } },
  })
})

test("a turn that the owner stopped still makes an automation", async () => {
  const s = await setup()
  const thread = await startThread(s)
  const turn = s.runner.caller(thread)?.turn ?? ""
  const hold = Promise.withResolvers<void>()
  const reached = Promise.withResolvers<void>()
  Object.assign(s.gate, {
    wait: hold.promise,
    reads: true,
    reached: reached.resolve,
  })
  const answer = call(s, thread, "automate", {
    name: "Fix the build",
    prompt: "Fix the build.",
    cron: "0 9 * * *",
  }).catch(() => null)
  // The tool reads the settings of the hub while the owner presses Stop.
  await reached.promise
  await s.runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "turn.cancel",
    turn,
  })
  await waitFor(() => s.runner.caller(thread) === null, "the turn ended")
  hold.resolve()
  await answer
  expect(await s.automations()).toEqual([])
})

test("a reminder that a stopped turn made has no receipt", async () => {
  const s = await setup()
  const thread = await startThread(s)
  const turn = s.runner.caller(thread)?.turn ?? ""
  const hold = Promise.withResolvers<void>()
  const reached = Promise.withResolvers<void>()
  s.gate.wait = hold.promise
  s.gate.reached = reached.resolve
  const answer = call(s, thread, "remind", weekdays).catch(() => null)
  await reached.promise
  await s.runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "turn.cancel",
    turn,
  })
  hold.resolve()
  await answer
  await waitFor(() => receipts(s, thread).length === 1, "the receipt")
  expect(await s.automations()).toHaveLength(1)
})

// The bug: "tell me when main goes red" watches nothing, or a repository that
// the owner did not mean.
test("an event with no repository watches one that is not of the thread", async () => {
  const s = await setup()
  const red = {
    name: "Main is red",
    text: "Main is red.",
    event: "check.failed",
  }
  const bare = await startThread(s)
  expect((await call(s, bare, "remind", red)).error).toContain(
    "Ask the owner for one, as owner/name.",
  )

  const thread = await startThread(s, { place: { repository: "Octo/Shop" } })
  const both = await call(s, thread, "remind", { ...red, cron: "0 9 * * *" })
  expect(both.error).toContain("Give a time or an event, not both.")
  expect(await s.automations()).toEqual([])
  const made = await call(s, thread, "remind", red)
  expect(made.error).toBeNull()
  expect((await s.automations())[0]?.trigger).toMatchObject({
    event: "check.failed",
    filter: { repository: "octo/shop" },
  })

  // A change of the event keeps a repository that the owner named.
  const id = made.value.id
  const change = (input: Record<string, unknown>) =>
    call(s, thread, "change", { id, ...input })
  const event = "issue.opened"
  await change({ event, filter: { repository: "octo/blog" } })
  expect((await change({ event: "pull_request.opened" })).error).toBeNull()
  expect((await s.automations())[0]?.trigger).toMatchObject({
    event: "pull_request.opened",
    filter: { repository: "octo/blog" },
  })
})

// Bug: the tool cuts a long note and says that it saved it, so the next run
// reads half a list as the whole one. The limit counts bytes: a note of 2,500
// characters can have 5,000.
test("a note of 5,000 bytes is cut with no error", async () => {
  const s = await setup()
  const thread = await startThread(s)
  const from = {
    kind: "automation" as const,
    automation: crypto.randomUUID(),
    name: "Read the new issues",
    run: crypto.randomUUID(),
  }
  const notes = () =>
    (s.runner.log(thread) ?? []).flatMap(({ turn, event }) =>
      event.type === "automation.note" ? [{ turn, event }] : [],
    )
  await nextTurn(s, thread, { from })
  const long = await call(s, thread, "note", { text: "é".repeat(2500) }, "run")
  expect(long.error).toContain("5,000 bytes, and the limit is 4,096 bytes")
  expect(notes()).toEqual([])

  const text = "é".repeat(2048)
  expect((await call(s, thread, "note", { text }, "run")).error).toBeNull()
  expect(notes()).toEqual([
    {
      turn: s.runner.caller(thread)?.turn,
      event: { type: "automation.note", automation: from.automation, text },
    },
  ])
})

// Bug: the hub reads a note only up to the end of the run. The tool saves one
// in a turn that a background task or a retry of the owner starts later, and
// tells the agent that the next run gets it.
test("a note from after the end of its run is lost with no error", async () => {
  const s = await setup()
  const thread = await startThread(s)
  const driver = s.drivers.get(thread)
  const note = (text: string) => call(s, thread, "note", { text }, "run")
  const end = async () => {
    await driver?.held()
    driver?.release()
    await waitFor(() => s.runner.caller(thread) === null, "the turn ends")
  }
  await nextTurn(s, thread, {
    from: {
      kind: "automation",
      automation: crypto.randomUUID(),
      name: "Read the new issues",
      run: crypto.randomUUID(),
    },
  })
  expect((await note("PR 12 waits.")).error).toBeNull()
  await end()

  expect(await driver?.task()).toBeString()
  expect((await note("PR 12 is merged.")).error).toContain("The run ended")
  await end()

  const retry = await s.runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "turn.retry",
  })
  expect(retry.state).toBe("accepted")
  await waitFor(() => s.runner.caller(thread) !== null, "the retry runs")
  expect((await note("PR 12 is merged.")).error).toContain("The run ended")
})
