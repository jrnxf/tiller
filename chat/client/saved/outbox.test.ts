import "fake-indexeddb/auto"
import { expect, test } from "bun:test"

import { type Command, type Draft, type SendHow } from "../../protocol"
import { memoryStorage } from "../threads"
import {
  openOutbox,
  type Outbox,
  type OutboxBody,
  type OutboxRow,
} from "./outbox"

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

/** So long, a page with no database waits for one before it sends. */
const UNREAD = 8000

/** A browser that opens no database, or one whose disk is full. */
const databases = { works: null, blocked: "open", full: "write" } as const

function breakDatabase(what: "open" | "write" | null): Disposable {
  const { open } = indexedDB
  const { transaction } = IDBDatabase.prototype
  const no = () => {
    throw new DOMException("No.", "QuotaExceededError")
  }
  if (what === "open") indexedDB.open = no
  if (what === "write") {
    IDBDatabase.prototype.transaction = function (names, mode, options) {
      return mode === "readwrite"
        ? no()
        : transaction.call(this, names, mode, options)
    }
  }
  return {
    [Symbol.dispose]() {
      indexedDB.open = open
      IDBDatabase.prototype.transaction = transaction
    },
  }
}

for (const [name, broken] of Object.entries(databases)) {
  // A "Send now" with no answer, a Retry that also got none, and a reload
  // after each. The next Retry cut the turn of then, under a new id.
  test(`${name}: a failed Retry lost track of my message`, async () => {
    using _ = breakDatabase(broken)
    const mac = machineOf(`retry-${name}`)
    const storage = memoryStorage()
    let time = Date.now()
    const open = async () => {
      const page = openOutbox({ ...mac, storage, now: () => time })
      await page.ready
      time += UNREAD
      return page
    }
    const refused = async (page: Outbox) => {
      time += 11_000
      page.wake()
      await until(() => page.snapshot().rows[0]?.state === "refused")
      return page.snapshot().rows[0]?.id ?? ""
    }
    let page = await open()
    mac.cut = 1
    await page.send(message("only once", "one", "interrupt"), mac.id)
    const id = await refused(page)

    // The Retry, and the send after the next reload: both get cut too.
    for (const cut of [1, 1, 0]) {
      page.close()
      page = await open()
      const [row] = page.snapshot().rows
      expect(row?.id).toBe(id)
      mac.cut = cut
      if (row?.state === "refused") await page.retry(id)
      else page.wake()
      await until(() => mac.cut === 0)
    }
    await until(() => page.snapshot().rows.length === 0)
    expect(mac.turns).toEqual(["only once"])
    expect(mac.hows).toEqual(["auto"])
    page.close()
  })

  // The machine refused it, I reloaded, and my words were gone. One that I
  // removed came back.
  test(`${name}: a reload lost a refused message`, async () => {
    using _ = breakDatabase(broken)
    const mac = machineOf(`refused-${name}`)
    const storage = memoryStorage()
    let time = Date.now()
    const open = async () => {
      const page = openOutbox({ ...mac, storage, now: () => time })
      await page.ready
      time += UNREAD
      return page
    }
    mac.refuses = "No."
    const page = await open()
    for (const text of ["keep me", "drop me"]) {
      const sent = await page.send(message(text, "one"), mac.id)
      expect(sent.state).toBe("refused")
    }
    page.close()

    const next = await open()
    expect(next.snapshot().rows).toHaveLength(2)
    expect(await next.remove(idOf(next.snapshot().rows, "drop me"))).toBe(true)
    next.close()

    const last = await open()
    const { rows } = last.snapshot()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      state: "refused",
      reason: { message: "No." },
    })
    mac.refuses = null
    expect((await last.retry(rows[0]?.id ?? "")).state).toBe("accepted")
    expect(mac.turns).toEqual(["keep me"])
    last.close()
  })
}

test("a message in a full browser went twice, or before an older one", async () => {
  const mac = machineOf("moves")
  const storage = memoryStorage()
  mac.on = false
  const page = openOutbox({ ...mac, storage })
  await page.send(message("first", "one"), mac.id)
  {
    using _ = breakDatabase("write")
    await page.send(message("second", "one"), mac.id)
    // The database still has this one, so its drop must hold too.
    await page.send(message("third", "one"), mac.id)
    expect(await page.takeBack(idOf(page.snapshot().rows, "first"))).toBe(true)
  }
  page.close()

  const pages = [0, 1].map(() => openOutbox({ ...mac, storage }))
  const [next] = pages
  await Promise.all(pages.map((one) => one.ready))
  expect(next?.snapshot().rows).toHaveLength(2)
  mac.on = true
  for (const one of pages) one.wake()
  await until(() => next?.snapshot().rows.length === 0)
  expect(mac.turns).toEqual(["second", "third"])
  for (const one of pages) one.close()
})

/** The request answers only after `when`. */
function answerLate<T extends IDBRequest>(request: T, when: Promise<unknown>) {
  const { addEventListener } = request
  request.addEventListener = (
    type: string,
    listener: EventListenerOrEventListenerObject,
  ) =>
    addEventListener.call(request, type, (event) => {
      const tell = () =>
        typeof listener === "function"
          ? listener(event)
          : listener.handleEvent(event)
      if (type === "success") void when.then(tell)
      else tell()
    })
  return request
}

test("I took a message back in one tab, and the other tab sent it", async () => {
  const mac = machineOf("tabs")
  let time = Date.now()
  const options = { ...mac, storage: memoryStorage(), now: () => time }
  // The connection of one tab.
  const { open } = indexedDB
  let mine: IDBOpenDBRequest | null = null
  indexedDB.open = (...args) => (mine = open.apply(indexedDB, args))
  const stale = openOutbox(options)
  indexedDB.open = open
  const page = openOutbox(options)
  await Promise.all([stale.ready, page.ready])
  mac.refuses = "No."
  await page.send(message("run once", "one"), mac.id)
  mac.refuses = null
  mac.on = false
  // The next send asks first if the machine is there.
  time += UNREAD
  await page.send(message("delete it all", "two"), mac.id)
  await until(() => stale.snapshot().rows.length === 2)
  const { rows } = stale.snapshot()

  // It fails, and the owner acts in the other tab.
  let failed = 0
  const db = (mine as IDBOpenDBRequest | null)?.result
  if (db === undefined) throw new Error("The tab opened no database.")
  db.transaction = () => {
    failed += 1
    throw new DOMException("The connection is gone.", "UnknownError")
  }
  stale.wake()
  await until(() => failed > 1)
  const old = stale.retry(idOf(rows, "run once")).catch(() => "no")
  expect(await old).toBe("no")
  expect(await page.takeBack(idOf(rows, "delete it all"))).toBe(true)
  mac.on = true
  expect((await page.retry(idOf(rows, "run once"))).state).toBe("accepted")
  await until(() => stale.snapshot().rows.length === 0)

  // Long after it, that tab still reads nothing, and a new message goes.
  time += UNREAD
  await stale.send(message("go on", "one"), mac.id)
  expect(mac.turns).toEqual(["run once", "go on"])
  for (const one of [stale, page]) one.close()
})

test("one slow read hid my message, and a newer one went first", async () => {
  const mac = machineOf("slow")
  const storage = memoryStorage()
  mac.on = false
  const before = openOutbox({ ...mac, storage })
  await before.send(message("first", "one"), mac.id)
  before.close()

  const { getAll } = IDBObjectStore.prototype
  IDBObjectStore.prototype.getAll = function (...args) {
    IDBObjectStore.prototype.getAll = getAll
    const late = new Promise((resolve) => setTimeout(resolve, 3300))
    return answerLate(getAll.apply(this, args), late)
  }
  const page = openOutbox({ ...mac, storage })
  await page.ready
  expect(page.snapshot().rows).toHaveLength(0)
  mac.on = true
  await page.send(message("second", "one"), mac.id)
  await until(() => mac.turns.length === 2)
  expect(mac.turns).toEqual(["first", "second"])
  page.close()
}, 15_000)

test("a tab with no locks said that it took back a message that ran", async () => {
  const mac = machineOf("unlocked")
  const options = { ...mac, storage: memoryStorage(), locks: null }
  // One tab opens the database after the other one sent its message.
  let answer = () => {}
  const opened = new Promise<void>((resolve) => (answer = resolve))
  const { open } = indexedDB
  indexedDB.open = (...args) => answerLate(open.apply(indexedDB, args), opened)
  const late = openOutbox(options)
  const sent = late.send(message("ship it", "one"), mac.id)
  indexedDB.open = open

  let letIn = () => {}
  mac.door = new Promise((resolve) => (letIn = resolve))
  const page = openOutbox(options)
  page.wake()
  await until(() => page.snapshot().rows[0]?.starts === 1)
  answer()
  await late.ready
  const { rows } = page.snapshot()
  expect(await late.takeBack(idOf(rows, "ship it"))).toBe(false)
  letIn()
  await sent
  expect(mac.turns).toEqual(["ship it"])
  for (const one of [late, page]) one.close()
})

// With no locks, a tab can still see the edit beside the database after another
// tab moved it and sent the message. A row that an older page saved has no
// `sends`, so the count was NaN, and Take back said yes for a message that ran.
test.each([
  { saver: "this", kept: '"sends":0,' },
  { saver: "an older", kept: "" },
])("a tab took back a message that ran: $saver page saved it", async (row) => {
  const mac = machineOf(`moved-${row.kept.length}`)
  const shared = memoryStorage()
  mac.on = false
  {
    // The database takes no write, so the message goes beside it.
    using _ = breakDatabase("write")
    const saver = openOutbox({ ...mac, storage: shared, locks: null })
    await saver.send(message("ship it", "one"), mac.id)
    saver.close()
  }
  const key = "tiller.outbox.beside.v1"
  const edits = shared.get(key) ?? ""
  expect(edits).toContain('"sends":0,')
  const old = edits.replace('"sends":0,', row.kept)
  shared.set(key, old)

  mac.on = true
  // Its answer gets lost, so the row stays, with one start.
  mac.lost = 1
  const page = openOutbox({ ...mac, storage: shared, locks: null })
  page.wake()
  await until(() => mac.turns.length === 1 && mac.lost === 0)
  const late = openOutbox({
    ...mac,
    storage: { ...shared, get: () => old },
    locks: null,
  })
  await late.ready
  const { rows } = late.snapshot()
  expect(await late.takeBack(idOf(rows, "ship it"))).toBe(false)
  for (const one of [late, page]) one.close()
})

test("the app said that a message was safe, and no storage had it", async () => {
  const mac = machineOf("nowhere")
  const storage = {
    get: () => null,
    set: () => {
      throw new DOMException("No.", "QuotaExceededError")
    },
  }
  mac.on = false
  const page = openOutbox({ ...mac, storage })
  await page.send(message("old", "one"), mac.id)
  {
    using _ = breakDatabase("write")
    await page.send(message("new", "one"), mac.id)
    const { rows } = page.snapshot()
    expect(rows.map((row) => row.unsaved)).toEqual([undefined, true])
    // A reload brings this one back, so it is not true that it never goes.
    const back = page.takeBack(idOf(rows, "old")).catch(() => "no")
    expect(await back).toBe("no")
    expect(page.snapshot().rows).toHaveLength(2)
  }
  mac.on = true
  page.wake()
  await until(() => page.snapshot().rows.length === 0)
  expect(mac.turns).toEqual(["old", "new"])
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

// The machine was closed (503), and the disk refused the next write. The app
// then said that my message was on its way, and I could not take it back.
test("I could not take back a message that a closed machine did not take", async () => {
  const mac = machineOf("closed")
  const page = openOutbox({
    ...mac,
    storage: memoryStorage(),
    fetch: (input, init) =>
      input.endsWith("/v1/info")
        ? mac.fetch(input, init)
        : Promise.resolve(new Response(null, { status: 503 })),
  })
  await page.ready
  {
    // The start of the send is in the database, and each write after it fails.
    const { transaction } = IDBDatabase.prototype
    let writes = 0
    IDBDatabase.prototype.transaction = function (names, mode, options) {
      if (mode === "readwrite" && ++writes > 2) {
        throw new DOMException("No.", "QuotaExceededError")
      }
      return transaction.call(this, names, mode, options)
    }
    using _ = {
      [Symbol.dispose]: () => (IDBDatabase.prototype.transaction = transaction),
    }
    await page.send(message("not yet", "one"), mac.id)
    expect(writes).toBeGreaterThan(2)
    const id = idOf(page.snapshot().rows, "not yet")
    expect(await page.takeBack(id)).toBe(true)
  }
  expect(page.snapshot().rows).toEqual([])
  page.close()
})
