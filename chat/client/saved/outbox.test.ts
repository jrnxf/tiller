import { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"

import { type Command, type Draft, type SendHow } from "../../protocol"
import { memoryStorage, type StoragePort } from "../threads"
import { noLocks, type OutboxDatabase } from "./device"
import { testBrowser, testDevices, testPhone } from "./devices.fixtures"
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
    /** It removed this device. */
    removed: false,
    /** Why it refuses each new command, or null. */
    refuses: null as string | null,
    /** Holds each command at the door until it resolves. */
    door: Promise.resolve(),
    async fetch(input: string, init?: RequestInit): Promise<Response> {
      if (!machine.on) throw new TypeError("Failed to fetch")
      if (machine.removed) {
        const refusal = { code: "signin_required", message: "Pair again." }
        return Response.json(refusal, { status: 401 })
      }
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

/** So long, a page with no database waits for one before it sends. */
const UNREAD = 8000

/** A device that opens no database, or one whose disk is full. */
const databases = { works: null, blocked: "open", full: "write" } as const

describe.each(Object.entries(testDevices))("on a %s", (_kind, disk) => {
  test("my message arrived two times", async () => {
    const mac = machineOf("twice")
    const device = disk().start()
    const pages = [0, 1].map(() => openOutbox({ ...mac, device }))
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
    const mine = disk()
    mac.on = false
    const page = openOutbox({ ...mac, device: mine.start() })
    for (const text of ["first", "second", "third"]) {
      expect(await page.send(message(text, "one"), "order")).toEqual({
        state: "waiting",
      })
    }
    page.close()

    // A new page, and the machine is back. The first answer gets lost.
    mac.on = true
    mac.lost = 1
    const next = openOutbox({ ...mac, device: mine.start() })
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
    const page = openOutbox({ ...mac, device: disk().start() })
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
      const page = openOutbox({
        ...mac,
        device: disk().start(),
        now: () => time,
      })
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
    const page = openOutbox({ ...mac, device: disk().start() })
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
    const mine = disk()
    mac.on = false
    const old = openOutbox({ ...mac, device: mine.start() })
    await old.send(message("still here", "one"), "unread")
    old.close()

    const device = mine.start()
    const failing = mine.fail("open")
    const page = openOutbox({ ...mac, device })
    await page.ready
    failing[Symbol.dispose]()
    expect(page.snapshot().rows).toHaveLength(0)
    mac.on = true
    page.wake()
    await until(() => mac.turns.length > 0)
    expect(mac.turns).toEqual(["still here"])
    page.close()
  })

  test("four dropped connections and one error gave up my message", async () => {
    const mac = machineOf("drops")
    const page = openOutbox({ ...mac, device: disk().start() })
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
    const mine = disk()
    // The page ends before its database answers, and it reaches no machine.
    const never = () => new Promise<never>(() => {})
    const silent = () => ({ read: never, write: never, close: () => {} })
    const dying = () => mine.start({ openOutbox: silent })
    const page = openOutbox({ ...mac, fetch: never, device: dying() })
    void page.send(message("keep me", "one"), "reload")

    const next = openOutbox({ ...mac, device: mine.start() })
    next.wake()
    await until(() => mac.turns.length > 0)
    await until(() => next.snapshot().rows.length === 0)
    next.close()

    // The page after it finds nothing to send again.
    const last = openOutbox({ ...mac, device: mine.start() })
    await last.ready
    expect(last.snapshot().rows).toEqual([])
    expect(mac.turns).toEqual(["keep me"])
    last.close()

    // No page has its words any more, so a refusal stays on its row too.
    const gone = openOutbox({ ...mac, fetch: never, device: dying() })
    void gone.send(message("not now", "one"), "reload")
    mac.refuses = "No."
    const after = openOutbox({ ...mac, device: mine.start() })
    after.wake()
    await until(() => after.snapshot().rows[0]?.state === "refused")
    expect(after.snapshot().rows[0]?.reason?.message).toBe("No.")
    after.close()
  })

  for (const [name, broken] of Object.entries(databases)) {
    // A "Send now" with no answer, a Retry that also got none, and a reload
    // after each. The next Retry cut the turn of then, under a new id.
    test(`${name}: a failed Retry lost track of my message`, async () => {
      const mac = machineOf(`retry-${name}`)
      const mine = disk()
      await mine.start().openOutbox().read()
      using _ = broken === null ? null : mine.fail(broken)
      const beside = memoryStorage()
      let time = Date.now()
      const open = async () => {
        const device = mine.start({ beside })
        const page = openOutbox({ ...mac, device, now: () => time })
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
      const mac = machineOf(`refused-${name}`)
      const mine = disk()
      await mine.start().openOutbox().read()
      using _ = broken === null ? null : mine.fail(broken)
      const beside = memoryStorage()
      let time = Date.now()
      const open = async () => {
        const device = mine.start({ beside })
        const page = openOutbox({ ...mac, device, now: () => time })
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
      expect(await next.remove(idOf(next.snapshot().rows, "drop me"))).toBe(
        true,
      )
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
    const mine = disk()
    const device = mine.start({ beside: memoryStorage() })
    mac.on = false
    const page = openOutbox({ ...mac, device })
    await page.send(message("first", "one"), mac.id)
    {
      using _ = mine.fail("write")
      await page.send(message("second", "one"), mac.id)
      // The database still has this one, so its drop must hold too.
      await page.send(message("third", "one"), mac.id)
      expect(await page.takeBack(idOf(page.snapshot().rows, "first"))).toBe(
        true,
      )
    }
    page.close()

    const pages = [0, 1].map(() => openOutbox({ ...mac, device }))
    const [next] = pages
    await Promise.all(pages.map((one) => one.ready))
    expect(next?.snapshot().rows).toHaveLength(2)
    mac.on = true
    for (const one of pages) one.wake()
    await until(() => next?.snapshot().rows.length === 0)
    expect(mac.turns).toEqual(["second", "third"])
    for (const one of pages) one.close()
  })

  test("I took a message back in one tab, and the other tab sent it", async () => {
    const mac = machineOf("tabs")
    let time = Date.now()
    const device = disk().start()
    const options = { ...mac, device, now: () => time }
    // The database of one tab, which fails later.
    let gone = false
    let failed = 0
    const answer = <T>(work: () => Promise<T>) => {
      if (!gone) return work()
      failed += 1
      return Promise.reject(new Error("The connection is gone."))
    }
    const failing = (): OutboxDatabase => {
      const db = device.openOutbox()
      return {
        read: () => answer(() => db.read()),
        write: (work) => answer(() => db.write(work)),
        close: () => db.close(),
      }
    }
    const stale = openOutbox({
      ...options,
      device: { ...device, openOutbox: failing },
    })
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
    gone = true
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

  test("a tab with no locks said that it took back a message that ran", async () => {
    const mac = machineOf("unlocked")
    const device = disk().start({ locks: noLocks })
    // One tab opens the database after the other one sent its message.
    let answer = () => {}
    const opened = new Promise<void>((resolve) => (answer = resolve))
    const slow = (): OutboxDatabase => {
      const db = device.openOutbox()
      return {
        read: () => opened.then(() => db.read()),
        write: (work) => opened.then(() => db.write(work)),
        close: () => db.close(),
      }
    }
    const late = openOutbox({ ...mac, device: { ...device, openOutbox: slow } })
    const sent = late.send(message("ship it", "one"), mac.id)

    let letIn = () => {}
    mac.door = new Promise((resolve) => (letIn = resolve))
    const page = openOutbox({ ...mac, device })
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

  test("the app said that a message was safe, and no storage had it", async () => {
    const mac = machineOf("nowhere")
    const mine = disk()
    const beside = {
      get: () => null,
      set: () => {
        throw new DOMException("No.", "QuotaExceededError")
      },
    }
    mac.on = false
    const page = openOutbox({ ...mac, device: mine.start({ beside }) })
    await page.send(message("old", "one"), mac.id)
    {
      using _ = mine.fail("write")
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

  // With no locks, a tab can still see the edit beside the database after
  // another tab moved it and sent the message. A row that an older page saved
  // has no `sends`, so the count was NaN, and Take back said yes for a message
  // that ran.
  test.each([
    { saver: "this", kept: '"sends":0,' },
    { saver: "an older", kept: "" },
  ])(
    "a tab took back a message that ran: $saver page saved it",
    async (row) => {
      const mac = machineOf(`moved-${row.kept.length}`)
      const mine = disk()
      const beside = memoryStorage()
      const device = mine.start({ beside, locks: noLocks })
      mac.on = false
      {
        // The database takes no write, so the message goes beside it.
        using _ = mine.fail("write")
        const saver = openOutbox({ ...mac, device })
        await saver.send(message("ship it", "one"), mac.id)
        saver.close()
      }
      const key = "tiller.outbox.beside.v1"
      const edits = beside.get(key) ?? ""
      expect(edits).toContain('"sends":0,')
      const old = edits.replace('"sends":0,', row.kept)
      beside.set(key, old)

      mac.on = true
      // Its answer gets lost, so the row stays, with one start.
      mac.lost = 1
      const page = openOutbox({ ...mac, device })
      page.wake()
      await until(() => mac.turns.length === 1 && mac.lost === 0)
      const late = openOutbox({
        ...mac,
        device: { ...device, beside: { ...beside, get: () => old } },
      })
      await late.ready
      const { rows } = late.snapshot()
      expect(await late.takeBack(idOf(rows, "ship it"))).toBe(false)
      for (const one of [late, page]) one.close()
    },
  )

  // The machine was closed (503), and the disk refused the next write. The app
  // then said that my message was on its way, and I could not take it back.
  test("I could not take back a message that a closed machine did not take", async () => {
    const mac = machineOf("closed")
    const device = disk().start({ beside: memoryStorage() })
    // The start of the send is in the database, and each write after it fails.
    let writes = 0
    const openFull = (): OutboxDatabase => {
      const database = device.openOutbox()
      return {
        ...database,
        write: (work) =>
          ++writes > 2
            ? Promise.reject(new Error("database or disk is full"))
            : database.write(work),
      }
    }
    const page = openOutbox({
      ...mac,
      device: { ...device, openOutbox: openFull },
      fetch: (input, init) =>
        input.endsWith("/v1/info")
          ? mac.fetch(input, init)
          : Promise.resolve(new Response(null, { status: 503 })),
    })
    await page.ready
    await page.send(message("not yet", "one"), mac.id)
    expect(writes).toBeGreaterThan(2)
    const id = idOf(page.snapshot().rows, "not yet")
    expect(await page.takeBack(id)).toBe(true)
    expect(page.snapshot().rows).toEqual([])
    page.close()
  })

  test("a machine that removed my phone took the messages for another one", async () => {
    const [gone, stays] = [machineOf("gone"), machineOf("stays")]
    const mine = disk()
    const device = mine.start()
    const pages = [gone, stays].map((mac) => openOutbox({ ...mac, device }))
    const [page, other] = pages
    if (page === undefined || other === undefined) return
    for (const mac of [gone, stays]) mac.on = false
    await page.send(message("for gone", "one"), gone.id)
    await other.send(message("for stays", "one"), stays.id)
    gone.on = true
    gone.removed = true
    page.wake()
    await until(() => page.snapshot().rows.length === 0)
    await page.clear()
    for (const one of pages) one.close()

    gone.removed = false
    stays.on = true
    const again = mine.start()
    const next = [gone, stays].map((mac) =>
      openOutbox({ ...mac, device: again }),
    )
    for (const one of next) one.wake()
    await until(() => stays.turns.length > 0)
    await Promise.all(next.map((one) => one.ready))
    expect(next[0]?.snapshot().rows).toEqual([])
    expect(gone.turns).toEqual([])
    expect(stays.turns).toEqual(["for stays"])
    for (const one of next) one.close()
  })

  // I pressed Retry on a new thread that waited. The machine refused it again,
  // and my words were gone.
  test("a retry that is refused again deleted my message", async () => {
    const mac = machineOf("again")
    const page = openOutbox({ ...mac, device: disk().start() })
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
    expect(kept?.body).toMatchObject({
      command: { message: { text: "fix it" } },
    })
    page.close()
  })
})

// Only IndexedDB can answer late. SQLite answers in the call.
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

test("one slow read hid my message, and a newer one went first", async () => {
  const mac = machineOf("slow")
  const device = testBrowser().start()
  mac.on = false
  const before = openOutbox({ ...mac, device })
  await before.send(message("first", "one"), mac.id)
  before.close()

  const { getAll } = IDBObjectStore.prototype
  IDBObjectStore.prototype.getAll = function (...args) {
    IDBObjectStore.prototype.getAll = getAll
    const late = new Promise((resolve) => setTimeout(resolve, 3300))
    return answerLate(getAll.apply(this, args), late)
  }
  const page = openOutbox({ ...mac, device })
  await page.ready
  expect(page.snapshot().rows).toHaveLength(0)
  mac.on = true
  await page.send(message("second", "one"), mac.id)
  await until(() => mac.turns.length === 2)
  expect(mac.turns).toEqual(["first", "second"])
  page.close()
}, 15_000)

test("the app died in the middle of a send, and my message was lost or ran twice", async () => {
  // It dies before each statement in turn, until a run comes to its end. The
  // second time, the answer to the first message gets lost too.
  for (const lost of [0, 1]) {
    let ended = false
    for (let count = 1; !ended; count += 1) {
      const mac = machineOf(`death-${lost}-${count}`)
      mac.lost = lost
      const phone = testPhone()
      const device = phone.start()
      const death = phone.death()
      const fetch = (input: string, init?: RequestInit) =>
        death.dead
          ? Promise.reject(new TypeError("Failed to fetch"))
          : mac.fetch(input, init)
      const page = openOutbox({ ...mac, fetch, device })
      await page.ready
      death.in(count)
      /** The app told me that it has these. */
      const mine: string[] = []
      const answers = ["first", "second"].map((text) => {
        const answer = page.send(message(text, "one"), mac.id)
        if (!death.dead) mine.push(text)
        return answer
      })
      void Promise.all(answers).then(() => (ended = !death.dead))
      await until(() => ended || death.dead)
      page.close()
      if (ended) break

      const next = openOutbox({ ...mac, device: death.phone.start() })
      await next.ready
      while (next.snapshot().rows.length > 0) {
        next.wake()
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      const both = ["first", "second"]
      expect(mac.turns).toEqual(both.filter((one) => mac.turns.includes(one)))
      expect(mac.turns).toEqual(expect.arrayContaining(mine))
      next.close()
    }
  }
}, 30_000)

// A Retry gives the message a new place, so its old row goes first.
test("the app died as I pressed Retry, and my message was gone", async () => {
  for (let count = 1, ended = false; !ended; count += 1) {
    const mac = machineOf(`death-retry-${count}`)
    const phone = testPhone()
    const death = phone.death()
    const page = openOutbox({
      ...mac,
      fetch: (input, init) =>
        death.dead
          ? Promise.reject(new TypeError("Failed to fetch"))
          : mac.fetch(input, init),
      device: phone.start(),
    })
    mac.refuses = "No."
    await page.send(message("ship it", "one"), mac.id)
    mac.refuses = null
    const [row] = page.snapshot().rows
    death.in(count)
    void page.retry(row?.id ?? "").then(
      () => (ended = !death.dead),
      () => undefined,
    )
    await until(() => ended || death.dead)
    page.close()
    if (ended) break

    const next = openOutbox({ ...mac, device: death.phone.start() })
    await next.ready
    const [left] = next.snapshot().rows
    if (left?.state === "refused") await next.retry(left.id)
    next.wake()
    await until(() => next.snapshot().rows.length === 0)
    expect(mac.turns).toEqual(["ship it"])
    next.close()
  }
})

test("two screens of the app sent one message at the same time", async () => {
  const mac = machineOf("screens")
  const device = testPhone().start()
  let open = () => {}
  mac.door = new Promise((resolve) => (open = resolve))
  let requests = 0
  const fetch = (input: string, init?: RequestInit) => {
    if (init?.method === "POST") requests += 1
    return mac.fetch(input, init)
  }
  const pages = [0, 1].map(() => openOutbox({ ...mac, fetch, device }))
  await Promise.all(pages.map((one) => one.ready))
  const [page, other] = pages
  const sent = page?.send(message("ship it", "one"), mac.id)
  await until(() => other?.snapshot().rows[0]?.starts === 1)
  for (const one of pages) one.wake()
  // Time for a second request. A slow machine can only hide the fault.
  await new Promise((resolve) => setTimeout(resolve, 50))
  open()
  await sent
  await until(() => pages.every((one) => one.snapshot().rows.length === 0))
  expect(requests).toBe(1)
  for (const one of pages) one.close()
})

test("an older version of the app deleted the messages of a newer one", async () => {
  const mac = machineOf("older")
  mac.on = false
  const phone = testPhone()
  const page = openOutbox({ ...mac, device: phone.start() })
  await page.send(message("keep me", "one"), mac.id)
  page.close()
  const file = new Database(join(phone.dir, "outbox.db"))
  const rows = () => file.query("SELECT * FROM commands").all()
  const before = rows()
  file.run("PRAGMA user_version = 99")

  // It cannot read them, and its own message still goes.
  mac.on = true
  let time = Date.now()
  const old = openOutbox({ ...mac, device: phone.start(), now: () => time })
  await old.ready
  time += UNREAD
  await old.send(message("go on", "one"), mac.id)
  await until(() => mac.turns.length > 0)
  old.close()
  expect(before).toHaveLength(1)
  expect(rows()).toEqual(before)
  file.close()
})

/** A store beside the database whose next calls fail. */
function failing(beside: StoragePort | null) {
  const fails = { get: 0, set: 0 }
  const call = <T>(kind: "get" | "set", work: () => T) => {
    if (fails[kind] <= 0) return work()
    fails[kind] -= 1
    throw new Error("disk I/O error")
  }
  return {
    fails,
    get: (key: string) => call("get", () => beside?.get(key) ?? null),
    set: (key: string, value: string) =>
      call("set", () => beside?.set(key, value)),
  }
}

/** Each message is only in the store beside: the database never answers. */
const never = () => new Promise<never>(() => {})
const silent = () => ({ read: never, write: never, close: () => {} })

test("one failed read of the phone deleted a message for another machine", async () => {
  const [one, two] = [machineOf("beside-one"), machineOf("beside-two")]
  const phone = testPhone()
  const device = phone.start({ openOutbox: silent })
  const beside = failing(device.beside)
  const pages = [one, two].map((mac) =>
    openOutbox({ ...mac, fetch: never, device: { ...device, beside } }),
  )
  void pages[0]?.send(message("for one", "one"), one.id)
  beside.fails.get = 4
  void pages[1]?.send(message("for two", "one"), two.id)
  expect(beside.fails.get).toBe(0)
  for (const page of pages) page.close()

  const next = openOutbox({ ...one, device: phone.start() })
  next.wake()
  await until(() => one.turns.length > 0)
  expect(one.turns).toEqual(["for one"])
  next.close()
})

test("an old message went out after I removed the machine and paired again", async () => {
  const mac = machineOf("paired-again")
  const phone = testPhone()
  const dying = phone.start({ openOutbox: silent })
  const before = openOutbox({ ...mac, fetch: never, device: dying })
  void before.send(message("delete it all", "one"), mac.id)
  before.close()

  // The disk is full for one moment, as the phone deletes what waits.
  const device = phone.start()
  const beside = failing(device.beside)
  beside.fails.set = 1
  const removed = openOutbox({
    ...mac,
    fetch: never,
    device: {
      ...device,
      beside,
      openOutbox: () => refusesOnce(device.openOutbox()),
    },
  })
  await removed.clear()

  const next = openOutbox({ ...mac, device: phone.start() })
  await next.ready
  expect(next.snapshot().rows).toEqual([])
  next.close()
})

/** Refuses its first write, so the message stays beside it until the clear. */
const refusesOnce = (database: OutboxDatabase): OutboxDatabase => {
  let first = true
  return {
    ...database,
    write(work) {
      if (!first) return database.write(work)
      first = false
      return Promise.reject(new Error("disk I/O error"))
    },
  }
}

test("a late clear of the old pairing ended the new one and its message", async () => {
  const mac = machineOf("late-clear")
  mac.on = false
  const phone = testPhone()
  const device = phone.start()
  const old = openOutbox({ ...mac, device })
  await old.ready
  let clearing: Promise<void>
  {
    using _ = phone.fail("write")
    clearing = old.clear()
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  let signedOut = false
  const page = openOutbox({
    ...mac,
    device,
    onSignedOut: () => (signedOut = true),
  })
  void page.send(message("keep me", "one"), mac.id)
  await clearing
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(signedOut).toBe(false)
  mac.on = true
  page.wake()
  await until(() => mac.turns.length > 0)
  expect(mac.turns).toEqual(["keep me"])
  page.close()
})

test("a damaged file kept each later message from the disk", async () => {
  const mac = machineOf("damaged")
  mac.on = false
  const phone = testPhone()
  writeFileSync(join(phone.dir, "outbox.db"), "x".repeat(9000))
  const page = openOutbox({ ...mac, device: phone.start() })
  void page.send(message("keep me", "one"), mac.id)
  await page.ready
  page.close()

  const next = openOutbox({ ...mac, device: phone.start() })
  await next.ready
  expect(idOf(next.snapshot().rows, "keep me")).not.toBe("")
  next.close()
  // The owner hears one time that older messages can be lost.
  expect(phone.lost).toBe(1)
})
