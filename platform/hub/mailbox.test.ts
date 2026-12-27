// The mailbox through the line (hub copy spec 5.8, issue 07), end to end: a
// device sends a command through the real routes, and a fake runner takes
// it on the real line, with real credentials and a real Postgres. The bugs:
// a command sent down a line that a newer line replaced never reaches the
// runner, a command taken back reaches it, a client claims another device,
// a runner settles a command of another runner, and a command that the hub
// sent before its restart stays sent for good.

import {
  type Command,
  type HubFrame,
  PROTOCOL_VERSION,
  RUNNER_FEATURES,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { join } from "node:path"

import { openRunner } from "../db/copy"
import { moveMailboxRows, readHeldCommand, readMailbox } from "../db/mailbox"
import { migrate } from "../db/migrate"
import { createDb, run, type Db } from "../db/pool"
import { mailboxCommands, threadCopies } from "../db/schema"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { connectFakeRunner, type FakeLineRunner } from "./fake-runner"
import { createLineServer, LINE_PATH, type LineServer } from "./line"
import { MAILBOX_CAP } from "./mailbox"
import { loadConfig, type Config } from "@/platform/config"
import { loadRegistry, type Registry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { signIn, type SignedIn } from "@/tests/support/sign-in"

let postgres: TestPostgres
let db: Db
let config: Config
let registry: Registry
let executor: Executor
let hub: LineServer
let server: HttpServer
let base: string
let lineUrl: string

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "https://tiller.example.com",
  })
  registry = await loadRegistry(
    join(import.meta.dir, "../../tests/fixtures/agents"),
  )
  executor = createExecutor({
    db,
    registry,
    runner: createFakeRunner({ recordings: "text" }),
    liveRunLimit: config.liveRunLimit,
  })
  hub = createLineServer({ db, log: () => {} })
  server = startServer({
    config,
    deps: {
      db,
      line: hub,
      engine: engineRoutes({ config, registry, db, executor }),
    },
    port: 0,
  })
  base = `http://127.0.0.1:${server.port}`
  lineUrl = `ws://127.0.0.1:${server.port}${LINE_PATH}`
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

function send(
  method: string,
  path: string,
  as: SignedIn,
  body?: unknown,
  at = base,
): Promise<Response> {
  return fetch(new URL(path, at), {
    method,
    headers: {
      origin: at,
      [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
      authorization: as.authorization,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

/** A `thread.create` of a new thread on `runner`. */
function create(runner: string, extra: Record<string, unknown> = {}) {
  const thread = crypto.randomUUID()
  return {
    id: crypto.randomUUID(),
    thread,
    type: "thread.create",
    runner,
    place: {},
    provider: "claude",
    model: "model",
    message: { id: crypto.randomUUID(), text: "Fix the login." },
    ...extra,
  }
}

function post(as: SignedIn, command: { thread: string }): Promise<Response> {
  return send("POST", `/v1/threads/${command.thread}/commands`, as, command)
}

/** A line of `runner`, once the hub welcomed it. */
async function connect(
  credential: SignedIn,
  runner: string,
  features?: string[],
): Promise<FakeLineRunner> {
  const line = await connectFakeRunner(lineUrl, {
    authorization: credential.authorization,
    hello: {
      type: "hello",
      version: PROTOCOL_VERSION,
      runner,
      name: `Mac ${runner}`,
      ...(features === undefined ? {} : { features }),
    },
  })
  await line.next("welcome")
  return line
}

/** The command frames of a line, by command id. */
function commandsOf(line: FakeLineRunner): string[] {
  return line.received
    .filter(
      (frame): frame is Extract<HubFrame, { type: "command" }> =>
        frame.type === "command",
    )
    .map((frame) => frame.command.id)
}

/** The command frame of `id`, or a failure after 2s. */
async function commandOn(line: FakeLineRunner, id: string): Promise<Command> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const frame = await Promise.race([
    line.next("command", (each) => each.command.id === id),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), 2_000)
    }),
  ])
  clearTimeout(timer)
  if (frame === null) throw new Error(`The command ${id} did not come.`)
  return frame.command
}

/** Waits until the hub has handled each frame that `line` sent before. */
async function heard(line: FakeLineRunner): Promise<void> {
  const before = line.received.filter((f) => f.type === "pong").length
  line.send({ type: "ping" })
  for (let i = 0; i < 400; i++) {
    if (line.received.filter((f) => f.type === "pong").length > before) return
    await Bun.sleep(5)
  }
  throw new Error("The hub did not answer the ping.")
}

async function closed(line: FakeLineRunner, runner: string): Promise<void> {
  line.close()
  await line.closed
  for (let i = 0; i < 400 && hub.isOpen(runner); i++) await Bun.sleep(5)
}

// Bug: a line that a newer line replaced closes after the welcome of the
// new line. The command that the old line had sent stayed `sent`, so it
// never reached the runner again.
test("a command sent while the line is closed reaches the runner twice", async () => {
  const runner = `mac-${crypto.randomUUID()}`
  const credential = await signIn(db, { runner })
  const device = await signIn(db)
  const old = await connect(credential, runner)
  const command = create(runner)

  const answer = post(device, command)
  await commandOn(old, command.id)
  // The runner opens a new line before it sends the receipt.
  const line = await connect(credential, runner)
  await commandOn(line, command.id)
  line.send({
    type: "receipt",
    thread: command.thread,
    receipt: { command: command.id, state: "accepted" },
  })

  expect(await (await answer).json()).toEqual({
    command: command.id,
    state: "accepted",
  })
  line.close()
})

// Bug: a command that its sender took back while the Mac was away still
// reached the Mac when its line opened.
test("a command taken back reaches the runner", async () => {
  const runner = `mac-${crypto.randomUUID()}`
  const credential = await signIn(db, { runner })
  const device = await signIn(db)
  await closed(await connect(credential, runner), runner)
  const command = create(runner)

  const stored = await post(device, command)
  expect(await stored.json()).toEqual({
    command: command.id,
    state: "waiting",
  })
  const taken = await send(
    "DELETE",
    `/v1/threads/${command.thread}/mailbox/${command.id}`,
    device,
  )
  expect(await taken.json()).toEqual({
    command: command.id,
    state: "taken_back",
  })
  // The next command reaches the line after any command before it.
  const line = await connect(credential, runner)
  const next = create(runner)
  const answer = post(device, next)
  await commandOn(line, next.id)

  expect(commandsOf(line)).toEqual([next.id])
  line.send({
    type: "receipt",
    thread: next.thread,
    receipt: { command: next.id, state: "accepted" },
  })
  await answer
  line.close()
})

// Bug: the hub passed the `from` of the body on, so a client could put its
// words in the mouth of another device.
test("a client claims another device in from", async () => {
  const runner = `mac-${crypto.randomUUID()}`
  const credential = await signIn(db, { runner })
  const device = await signIn(db)
  const other = await signIn(db)
  const line = await connect(credential, runner)
  const command = create(runner, {
    from: {
      kind: "device",
      device: other.id,
      name: "The owner's Mac",
      client: "mac-app",
    },
  })

  const answer = post(device, command)
  const got = await commandOn(line, command.id)

  expect(got.type === "thread.create" ? got.from : null).toEqual({
    kind: "device",
    device: device.id,
    name: "Test browser",
    client: "browser",
  })
  line.send({
    type: "receipt",
    thread: command.thread,
    receipt: { command: command.id, state: "accepted" },
  })
  await answer
  line.close()
})

// Bug: a receipt settled the command of its id on any line, so one runner
// could end a command of another runner that never ran it.
test("a runner settles a command of another runner", async () => {
  const runner = `mac-${crypto.randomUUID()}`
  const stranger = `mac-${crypto.randomUUID()}`
  const device = await signIn(db)
  const line = await connect(await signIn(db, { runner }), runner)
  const other = await connect(await signIn(db, { runner: stranger }), stranger)
  const command = create(runner)
  let answered = false

  const answer = post(device, command).then((response) => {
    answered = true
    return response
  })
  await commandOn(line, command.id)
  other.send({
    type: "receipt",
    thread: command.thread,
    receipt: { command: command.id, state: "accepted" },
  })
  await heard(other)

  expect((await readHeldCommand(db, command.id))?.state).toBe("sent")
  expect(answered).toBe(false)
  line.send({
    type: "receipt",
    thread: command.thread,
    receipt: { command: command.id, state: "accepted" },
  })
  expect(await (await answer).json()).toEqual({
    command: command.id,
    state: "accepted",
  })
  line.close()
  other.close()
})

/** A runner whose mailbox holds `held` commands in `state` already. */
async function filled(held: number, state: string): Promise<string> {
  const runner = `mac-${crypto.randomUUID()}`
  await openRunner(
    db,
    { id: runner, name: "Mac", version: 1, features: [] },
    new Date(),
  )
  const rows = Array.from({ length: held }, () => {
    const command = create(runner)
    return {
      id: command.id,
      threadId: command.thread,
      runnerId: runner,
      command,
      state,
      ...(state === "refused"
        ? { reason: { code: "thread_unknown", message: "No such thread." } }
        : {}),
      at: 1,
    }
  })
  await run(db.orm.insert(mailboxCommands).values(rows))
  return runner
}

function store(runner: string, device: SignedIn) {
  const command = create(runner) as unknown as Command
  return hub.mailbox.store({ command, runner, device: device.id, at: 2 })
}

// Bug: stores of one runner at once each counted the rows before any of
// them wrote, so a burst of 8 at one under the cap stored 7 past it.
test("a burst of stores passes the mailbox cap", async () => {
  const device = await signIn(db)
  const runner = await filled(MAILBOX_CAP - 1, "waiting")

  const results = await Promise.all(
    Array.from({ length: 8 }, () => store(runner, device)),
  )

  expect(results.filter((result) => result.kind === "moved")).toHaveLength(1)
})

// Bug: a refused command stays in the mailbox until its sender sees it, so
// 1,000 refused commands closed the mailbox of the Mac for good, and the
// refused rows had no bound.
test("refused commands fill the mailbox for good", async () => {
  const device = await signIn(db)
  const runner = await filled(MAILBOX_CAP + 1, "refused")

  expect((await store(runner, device)).kind).toBe("moved")
  // The lower cap of a reminder deletes no refusal of the owner.
  const automation = crypto.randomUUID()
  const line = await hub.mailbox.storeFromService({
    command: {
      id: crypto.randomUUID(),
      thread: crypto.randomUUID(),
      type: "reminder.post",
      text: "Check the deploy",
      dueAt: 1,
      automation: { id: automation, name: "Deploy" },
    },
    runner,
    from: {
      kind: "automation",
      automation,
      name: "Deploy",
      run: crypto.randomUUID(),
    },
    at: 3,
  })
  expect(line.kind).toBe("held")
  const held = await readMailbox(db, runner)
  expect(held.filter((one) => one.state === "refused")).toHaveLength(
    MAILBOX_CAP,
  )
})

// Bug: the app sends a thread.create again with the same ids after it lost
// the answer. Once the copy of the thread was on the hub, the hub refused it
// with thread_exists, though the thread was on the Mac (protocol rule 6).
test("a thread.create sent again after a lost answer gets thread_exists", async () => {
  const runner = `mac-${crypto.randomUUID()}`
  const credential = await signIn(db, { runner })
  const device = await signIn(db)
  const line = await connect(credential, runner)
  const command = create(runner)
  const accepted = {
    type: "receipt",
    thread: command.thread,
    receipt: { command: command.id, state: "accepted" },
  } as const
  const first = post(device, command)
  await commandOn(line, command.id)
  line.send(accepted)
  await first
  // The index of the runner wrote the copy of the new thread.
  await run(
    db.orm.insert(threadCopies).values({
      threadId: command.thread,
      runnerId: runner,
      logId: "log",
      summary: {},
    }),
  )

  const again = post(device, command)
  for (let i = 0; i < 400; i++) {
    if (commandsOf(line).filter((id) => id === command.id).length === 2) break
    await Bun.sleep(5)
  }
  // The runner gives the receipt that it kept.
  line.send(accepted)

  expect(await (await again).json()).toEqual({
    command: command.id,
    state: "accepted",
  })
  line.close()
})

// Bug: a hub that stopped with a command sent and no receipt kept it sent
// after its start, so its sender could never take it back.
test("a command that the hub sent before its restart cannot be taken back", async () => {
  const runner = `mac-${crypto.randomUUID()}`
  const device = await signIn(db)
  const command = create(runner) as unknown as Command
  // The hub of before stored the command and sent it, then stopped.
  await openRunner(
    db,
    { id: runner, name: "Mac", version: 1, features: [] },
    new Date(),
  )
  await moveMailboxRows(db, { type: "store", command, runner, at: 1 })
  await moveMailboxRows(db, { type: "send", command: command.id })

  const restarted = startServer({
    config,
    deps: {
      db,
      line: createLineServer({ db, log: () => {} }),
      engine: engineRoutes({ config, registry, db, executor }),
    },
    port: 0,
  })
  try {
    const at = `http://127.0.0.1:${restarted.port}`
    const taken = await send(
      "DELETE",
      `/v1/threads/${command.thread}/mailbox/${command.id}`,
      device,
      undefined,
      at,
    )

    expect(await taken.json()).toEqual({
      command: command.id,
      state: "taken_back",
    })
  } finally {
    await restarted.stop()
  }
})

/** A message of an automation to a new thread, as the service sends it. */
function automated(runner: string) {
  return {
    command: create(runner) as unknown as Command,
    runner,
    from: {
      kind: "automation" as const,
      automation: crypto.randomUUID(),
      name: "Morning triage",
      run: crypto.randomUUID(),
    },
    at: Date.now(),
  }
}

// Bug: the service stopped after it stored the command of a run, and its
// second try started a second thread, or failed the run as a used id.
test("a run that the service sends again after a restart starts twice", async () => {
  const runner = `mac-${crypto.randomUUID()}`
  const credential = await signIn(db, { runner })
  await closed(await connect(credential, runner), runner)
  const sent = automated(runner)
  const { command, from } = sent

  expect(await hub.mailbox.storeFromService(sent)).toEqual({ kind: "held" })
  expect((await readHeldCommand(db, command.id))?.state).toBe("waiting")
  expect(await hub.mailbox.storeFromService(sent)).toEqual({ kind: "held" })

  const line = await connect(credential, runner)
  const got = await commandOn(line, command.id)
  expect(got.type === "thread.create" ? got.from : null).toEqual(from)
  line.send({
    type: "receipt",
    thread: command.thread,
    receipt: { command: command.id, state: "accepted" },
  })
  await heard(line)

  expect(commandsOf(line)).toEqual([command.id])
  expect(await readHeldCommand(db, command.id)).toBeNull()
  line.close()
})

// Bug: the owner took back the message of an automation while the Mac was
// away. The service read the empty mailbox as "the Mac took it", so the run
// worked for good, and a second try of the service sent the message again.
test("a run that the owner took back still runs", async () => {
  const runner = `mac-${crypto.randomUUID()}`
  await openRunner(
    db,
    { id: runner, name: "Mac", version: 1, features: [] },
    new Date(),
  )
  const device = await signIn(db)
  const sent = automated(runner)
  const { id, thread } = sent.command
  await hub.mailbox.storeFromService(sent)

  const taken = await send(
    "DELETE",
    `/v1/threads/${thread}/mailbox/${id}`,
    device,
  )

  expect(await taken.json()).toEqual({ command: id, state: "taken_back" })
  expect(await hub.mailbox.storeFromService(sent)).toMatchObject({
    kind: "refused",
    reason: { code: "mailbox_taken_back" },
  })
  // The service read it, and removes it.
  await hub.mailbox.takeBack(thread, id, "service")
  expect(await readHeldCommand(db, id)).toBeNull()
})

// Bug: the runner closes its line on a command that fails the schema, and
// the hub sends the command again on each new line, so one bad command of an
// automation kept the Mac off the hub.
test("a bad command of an automation keeps the Mac off the hub", async () => {
  const runner = `mac-${crypto.randomUUID()}`
  await openRunner(
    db,
    { id: runner, name: "Mac", version: 1, features: [] },
    new Date(),
  )
  const sent = automated(runner)

  const answer = await hub.mailbox.storeFromService({
    ...sent,
    command: { ...sent.command, title: " " } as Command,
  })

  expect(answer).toMatchObject({ reason: { code: "command_invalid" } })
  expect(await readMailbox(db, runner)).toEqual([])
})

// Bug: the Mac refused the command of a run, and the phone of the owner said
// "The Mac refused your message", for a message that the owner never sent.
test("a refused run says that the Mac refused the owner's message", async () => {
  const runner = `mac-${crypto.randomUUID()}`
  const credential = await signIn(db, { runner })
  const line = await connect(credential, runner)
  const pushed: string[] = []
  const off = hub.mailbox.onRefused((_, command) => pushed.push(command))
  const reason = { code: "folder_missing", message: "The folder is gone." }
  const sent = automated(runner)
  const { command } = sent

  await hub.mailbox.storeFromService(sent)
  await commandOn(line, command.id)
  line.send({
    type: "receipt",
    thread: command.thread,
    receipt: { command: command.id, state: "refused", reason },
  })
  await heard(line)
  off()

  expect(pushed).toEqual([])
  // The service reads why, and a second try gets the same answer.
  expect(await hub.mailbox.storeFromService(sent)).toEqual({
    kind: "refused",
    reason,
  })
  line.close()
})

// Bug: a runner closes its line on a command type that it does not know, and
// the hub sends the command again on each new line. So one reminder kept an
// older Mac off the hub, and each message of the owner behind it waited.
test("a reminder keeps an older Mac off the hub", async () => {
  const runner = `mac-${crypto.randomUUID()}`
  const credential = await signIn(db, { runner })
  await closed(await connect(credential, runner), runner)
  const device = await signIn(db)
  const reminder: Command = {
    id: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    type: "reminder.post",
    text: "Check the deploy",
    dueAt: Date.now(),
    automation: { id: crypto.randomUUID(), name: "Deploy" },
  }
  const stored = await moveMailboxRows(db, {
    type: "store",
    command: reminder,
    runner,
    at: Date.now(),
  })
  expect(stored.kind).toBe("moved")
  // Only the service sends one: the owner could not take it back.
  const forged = { ...reminder, id: crypto.randomUUID() }
  expect((await post(device, forged)).status).toBe(403)
  const message = create(runner)
  await post(device, message)

  const older = await connect(credential, runner, [RUNNER_FEATURES.turnSetup])
  await commandOn(older, message.id)
  await heard(older)
  expect(commandsOf(older)).toEqual([message.id])
  older.send({
    type: "receipt",
    thread: message.thread,
    receipt: { command: message.id, state: "accepted" },
  })
  await heard(older)
  await closed(older, runner)

  // The Mac got its update.
  const newer = await connect(credential, runner, [
    RUNNER_FEATURES.reminderPost,
  ])
  expect(await commandOn(newer, reminder.id)).toEqual(reminder)
  // The thread is gone on the Mac: no refused command stays behind.
  newer.send({
    type: "receipt",
    thread: reminder.thread,
    receipt: {
      command: reminder.id,
      state: "refused",
      reason: { code: "thread_unknown", message: "No such thread." },
    },
  })
  await heard(newer)
  expect(await readMailbox(db, runner)).toEqual([])
  newer.close()
})
