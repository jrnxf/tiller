import "fake-indexeddb/auto"
import { expect, test } from "bun:test"

import { type Command, type Draft, type SendHow } from "../../protocol"
import { memoryStorage } from "../threads"
import { openOutbox, type OutboxBody, type OutboxRow } from "./outbox"

import type { ThreadCreate } from "../new-thread"

const until = async (what: () => boolean) => {
  while (!what()) await new Promise((resolve) => setTimeout(resolve, 5))
}

/**
 * A machine that keeps its answers by the id of the command, as the runner
 * does. `turns` holds the text of each message that had an effect.
 */
function machineOf(name: string) {
  const answers = new Map<string, { body: string; receipt: unknown }>()
  const machine = {
    base: `https://${name}.example.com`,
    /** The machine that answers at the address. */
    id: name,
    turns: [] as string[],
    /** The `how` of each of them. */
    hows: [] as SendHow[],
    on: true,
    /** The next answers that get lost on the way back. */
    lost: 0,
    /** The next commands that get lost on the way there. */
    cut: 0,
    /** The next commands that the machine fails on. */
    broken: 0,
    /** Why it refuses each new command, or null. */
    refuses: null as string | null,
    /** Holds each command at the door until it resolves. */
    door: Promise.resolve(),
    async fetch(input: string, init?: RequestInit): Promise<Response> {
      if (!machine.on) throw new TypeError("Failed to fetch")
      if (input.endsWith("/v1/info")) {
        const versions = { min: 1, max: 1 }
        return Response.json({ kind: "runner", id: machine.id, name, versions })
      }
      const command = JSON.parse(String(init?.body)) as Command & {
        draft: Draft
        how: SendHow
      }
      await machine.door
      if (machine.cut > 0) {
        machine.cut -= 1
        throw new TypeError("Failed to fetch")
      }
      if (machine.broken > 0) {
        machine.broken -= 1
        const error = { code: "internal", message: "It failed." }
        return Response.json({ error }, { status: 500 })
      }
      const body = String(init?.body)
      const first = answers.get(command.id)
      if (first !== undefined && first.body !== body) {
        const reason = { code: "id_reused", message: "Another body." }
        return Response.json({ command: command.id, state: "refused", reason })
      }
      if (first === undefined && machine.refuses !== null) {
        const reason = { code: "place_moved", message: machine.refuses }
        const receipt = { command: command.id, state: "refused", reason }
        answers.set(command.id, { body, receipt })
      } else if (first === undefined) {
        machine.turns.push(command.draft.text)
        machine.hows.push(command.how)
        const receipt = { command: command.id, state: "accepted" }
        answers.set(command.id, { body, receipt })
      }
      if (machine.lost > 0) {
        machine.lost -= 1
        throw new TypeError("Failed to fetch")
      }
      return Response.json(answers.get(command.id)?.receipt)
    },
  }
  return machine
}

const message = (
  text: string,
  thread: string,
  how: SendHow = "auto",
): OutboxBody => ({
  kind: "command",
  command: {
    type: "message.send",
    id: crypto.randomUUID(),
    thread,
    draft: { id: crypto.randomUUID(), text },
    how,
  },
})

const idOf = (rows: readonly OutboxRow[], text: string) =>
  rows.find(
    ({ body }) =>
      body.kind === "command" &&
      body.command.type === "message.send" &&
      body.command.draft.text === text,
  )?.id ?? ""

test("my message arrived two times", async () => {
  const mac = machineOf("twice")
  const pages = [openOutbox(mac), openOutbox(mac)]
  const [page] = pages
  if (page === undefined) return

  // The machine takes it, and its answer gets lost. Then both pages send it.
  mac.lost = 2
  await page.send(message("ship it", "one"), "twice")
  await until(() => mac.turns.length > 0)
  for (const one of pages) one.wake()
  await until(() => mac.lost === 0)
  for (const one of pages) one.wake()
  await until(() => page.snapshot().rows.length === 0)
  expect(mac.turns).toEqual(["ship it"])
  for (const one of pages) one.close()
})

test("my second message arrived before the first", async () => {
  const mac = machineOf("order")
  mac.on = false
  const page = openOutbox(mac)
  for (const text of ["first", "second", "third"]) {
    expect(await page.send(message(text, "one"), "order")).toEqual({
      state: "waiting",
    })
  }
  page.close()

  // A new page, and the machine is back. The first answer gets lost.
  mac.on = true
  mac.lost = 1
  const next = openOutbox(mac)
  await next.ready
  expect(next.snapshot().rows).toHaveLength(3)
  next.wake()
  await until(() => mac.turns.length > 0)
  await next.send(message("fourth", "one"), "order")
  next.wake()
  await until(() => next.snapshot().rows.length === 0)
  expect(mac.turns).toEqual(["first", "second", "third", "fourth"])
  next.close()
})

test("a message that I took back still started a turn", async () => {
  const mac = machineOf("back")
  mac.on = false
  const page = openOutbox(mac)
  await page.send(message("delete it all", "one"), "back")
  await page.send(message("wait for me", "one"), "back")
  const { rows } = page.snapshot()
  expect(await page.takeBack(idOf(rows, "delete it all"))).toBe(true)

  // The other one is on its way, so the app must not say that it is not.
  let open = () => {}
  mac.door = new Promise((resolve) => (open = resolve))
  mac.on = true
  page.wake()
  await until(() => page.snapshot().rows[0]?.starts === 1)
  expect(await page.takeBack(idOf(rows, "wait for me"))).toBe(false)
  open()
  await until(() => page.snapshot().rows.length === 0)
  expect(mac.turns).toEqual(["wait for me"])
  page.close()
})

test("a Send now of the evening stopped the turn of the morning", async () => {
  // The first one never arrives. The answer to the second one gets lost.
  for (const arrives of [false, true]) {
    const mac = machineOf(`late-${arrives}`)
    let time = Date.now()
    const page = openOutbox({ ...mac, fetch: mac.fetch, now: () => time })
    mac[arrives ? "lost" : "cut"] = 1
    const sent = await page.send(message("stop it", "one", "interrupt"), null)
    expect(sent.state).toBe("waiting")

    time += 5 * 60 * 60 * 1000
    page.wake()
    await until(() => page.snapshot().rows[0]?.state === "refused")
    expect(mac.turns).toHaveLength(arrives ? 1 : 0)
    expect(page.snapshot().rows[0]?.reason?.code).toBe("outbox_failed")

    // The owner sends it again: one effect, and no cut of the turn of now.
    const [row] = page.snapshot().rows
    expect((await page.retry(row?.id ?? "")).state).toBe("accepted")
    expect(mac.turns).toEqual(["stop it"])
    expect(mac.hows).toEqual([arrives ? "interrupt" : "auto"])
    page.close()
  }
})

test("a retry ran my message a second time after another machine answered", async () => {
  const mac = machineOf("first")
  const page = openOutbox(mac)
  mac.lost = 1
  await page.send(message("ship it", "one"), "first")
  mac.id = "second"
  page.wake()
  await until(() => page.snapshot().rows[0]?.state === "refused")
  const [row] = page.snapshot().rows
  expect(row?.reason?.message).toContain("may have got this")

  mac.id = "first"
  expect((await page.retry(row?.id ?? "")).state).toBe("accepted")
  expect(mac.turns).toEqual(["ship it"])
  page.close()
})

test("one failed read of the device hid my messages until a new page", async () => {
  const mac = machineOf("unread")
  mac.on = false
  const old = openOutbox(mac)
  await old.send(message("still here", "one"), "unread")
  old.close()

  const { open } = indexedDB
  indexedDB.open = () => {
    indexedDB.open = open
    throw new DOMException("It failed.", "UnknownError")
  }
  const page = openOutbox(mac)
  await page.ready
  expect(page.snapshot().rows).toHaveLength(0)
  mac.on = true
  page.wake()
  await until(() => mac.turns.length > 0)
  expect(mac.turns).toEqual(["still here"])
  page.close()
})

test("four dropped connections and one error gave up my message", async () => {
  const mac = machineOf("drops")
  const page = openOutbox(mac)
  mac.cut = 4
  await page.send(message("keep on", "one"), "drops")
  while (mac.cut > 0) {
    const { cut } = mac
    page.wake()
    await until(() => mac.cut < cut)
  }
  mac.broken = 1
  page.wake()
  await until(() => mac.broken === 0)
  page.wake()
  await until(() => mac.turns.length > 0)
  expect(mac.turns).toEqual(["keep on"])
  page.close()
})

test("I reloaded right after Send, and my message was gone", async () => {
  const mac = machineOf("reload")
  const storage = memoryStorage()
  // The page ends before its database opens, and it reaches no machine.
  const { open } = indexedDB
  indexedDB.open = () => new EventTarget() as IDBOpenDBRequest
  const never = () => new Promise<Response>(() => {})
  const page = openOutbox({ ...mac, fetch: never, storage })
  void page.send(message("keep me", "one"), "reload")
  indexedDB.open = open

  const next = openOutbox({ ...mac, fetch: mac.fetch, storage })
  next.wake()
  await until(() => mac.turns.length > 0)
  await until(() => next.snapshot().rows.length === 0)
  next.close()

  // The page after it finds nothing to send again.
  const last = openOutbox({ ...mac, fetch: mac.fetch, storage })
  await last.ready
  expect(last.snapshot().rows).toEqual([])
  expect(mac.turns).toEqual(["keep me"])
  last.close()

  // No page has its words any more, so a refusal stays on its row too.
  indexedDB.open = () => new EventTarget() as IDBOpenDBRequest
  const gone = openOutbox({ ...mac, fetch: never, storage })
  void gone.send(message("not now", "one"), "reload")
  indexedDB.open = open
  mac.refuses = "No."
  const after = openOutbox({ ...mac, fetch: mac.fetch, storage })
  after.wake()
  await until(() => after.snapshot().rows[0]?.state === "refused")
  expect(after.snapshot().rows[0]?.reason?.message).toBe("No.")
  after.close()
})

// The same reload, in a browser that gives no database at all.
test("with no database, a reload during the send lost my message", async () => {
  const mac = machineOf("bare")
  const storage = memoryStorage()
  const { open } = indexedDB
  indexedDB.open = () => {
    throw new DOMException("No.", "InvalidStateError")
  }
  // The reload cuts the request.
  const cut: typeof mac.fetch = async (input, init) => {
    if (input.endsWith("/v1/info")) return mac.fetch(input, init)
    throw new DOMException("The page went.", "AbortError")
  }
  const sendAndGo = async (text: string) => {
    const page = openOutbox({ ...mac, fetch: cut, storage })
    await page.send(message(text, "one"), "bare").catch(() => undefined)
    page.close()
  }
  const held = () => storage.get("tiller.outbox.handover.v1")

  await sendAndGo("keep me")
  const next = openOutbox({ ...mac, fetch: mac.fetch, storage })
  await until(() => held() === "{}")
  expect(mac.turns).toEqual(["keep me"])
  next.close()

  // No page has the words of a refused one, so its row stays until Remove.
  await sendAndGo("not now")
  mac.refuses = "No."
  const last = openOutbox({ ...mac, fetch: mac.fetch, storage })
  await until(() => last.snapshot().rows[0]?.reason?.message === "No.")
  await last.remove(last.snapshot().rows[0]?.id ?? "")
  expect(last.snapshot().rows).toEqual([])
  expect(held()).toBe("{}")
  last.close()
  indexedDB.open = open
})

/** What a page with no database left when a reload cut its send. */
async function leave(
  mac: ReturnType<typeof machineOf>,
  storage: ReturnType<typeof memoryStorage>,
  body: OutboxBody,
  at?: number,
) {
  // The machine answers the probe, and the request does not arrive.
  mac.cut = 1
  const page = openOutbox({
    ...mac,
    storage,
    ...(at !== undefined && { now: () => at }),
  })
  await page.send(body, mac.id).catch(() => undefined)
  page.close()
}

function noDatabase(): Disposable {
  const { open } = indexedDB
  indexedDB.open = () => {
    throw new DOMException("No.", "InvalidStateError")
  }
  return { [Symbol.dispose]: () => (indexedDB.open = open) }
}

// With no database, a "Send now" of this morning cut the turn that ran in the
// afternoon.
test("with no database, an old Send now cut another turn", async () => {
  using _ = noDatabase()
  const mac = machineOf("bare-late")
  const storage = memoryStorage()
  const old = Date.now() - 5 * 60 * 60_000
  // It can have arrived, so it does not go again by itself.
  await leave(mac, storage, message("cut it", "one", "interrupt"), old)
  const page = openOutbox({ ...mac, storage })
  await until(() => page.snapshot().rows.length === 1)
  expect(mac.turns).toEqual([])
  const [row] = page.snapshot().rows
  expect(row).toMatchObject({ state: "refused", starts: 1 })

  // Retry keeps the id, as the machine can have it, and waits for its turn.
  expect((await page.retry(row?.id ?? "")).state).toBe("accepted")
  expect(mac.hows).toEqual(["auto"])
  expect(page.snapshot().rows).toEqual([])
  page.close()
})

// I removed a message while the one before it was on its way, and it went out.
test("with no database, a removed message went out", async () => {
  using _ = noDatabase()
  const mac = machineOf("bare-remove")
  const storage = memoryStorage()
  const [first, second] = [message("first", "one"), message("second", "one")]
  await leave(mac, storage, first)
  await leave(mac, storage, second)
  const id = (body: OutboxBody) =>
    body.kind === "command" ? body.command.id : ""

  // Both leave while the first is at the door, and the machine refuses it.
  const door = Promise.withResolvers<void>()
  let atDoor = 0
  mac.refuses = "No."
  const page = openOutbox({
    ...mac,
    storage,
    fetch: async (input, init) => {
      if (input.endsWith("/v1/info")) return mac.fetch(input, init)
      atDoor += 1
      await door.promise
      return mac.fetch(input, init)
    },
  })
  await until(() => atDoor === 1)
  await page.remove(id(second))
  await page.remove(id(first))
  door.resolve()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(atDoor).toBe(1)
  expect(page.snapshot().rows).toEqual([])
  page.close()
})

// I pressed Retry on a new thread that waited. The machine refused it again,
// and my words were gone.
test("a retry that is refused again deleted my message", async () => {
  const mac = machineOf("again")
  const page = openOutbox(mac)
  const create = {
    type: "thread.create",
    id: crypto.randomUUID(),
    thread: "one",
    message: { id: crypto.randomUUID(), text: "fix it" },
  } as unknown as ThreadCreate
  const send = () => page.send({ kind: "command", command: create }, "again")

  // The page that sends has the words in its field, so no row stays.
  mac.refuses = "First."
  expect((await send()).state).toBe("refused")
  await until(() => page.snapshot().rows.length === 0)

  // It waits, and the machine refuses it when no page has the words.
  mac.on = false
  create.id = crypto.randomUUID()
  expect((await send()).state).toBe("waiting")
  mac.on = true
  page.wake()
  await until(() => page.snapshot().rows[0]?.state === "refused")

  for (const why of ["Second.", "Third."]) {
    mac.refuses = why
    const [row] = page.snapshot().rows
    expect((await page.retry(row?.id ?? "")).state).toBe("refused")
    await until(() => page.snapshot().rows[0]?.reason?.message === why)
  }
  const [kept] = page.snapshot().rows
  expect(kept?.body).toMatchObject({ command: { message: { text: "fix it" } } })
  page.close()
})
