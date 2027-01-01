import { describe, expect, test } from "bun:test"
import { deleteDB, openDB } from "idb"
import { writeFileSync } from "node:fs"
import { join } from "node:path"

import {
  entryFrame,
  formatCursor,
  parseCursor,
  type Entry,
  type SessionEvent,
  type SessionInfo,
  type SessionSource,
} from "../../protocol"
import { primeThreadLog, type ThreadLog } from "../thread-log"
import { summary } from "../threads/summaries.fixtures"
import { testBrowser, testDevices, testPhone } from "./devices.fixtures"
import { openSavedThreads, type SavedThreads } from "./store"

const idle: SessionInfo = {
  state: "idle",
  can: {
    send: { whileBusy: "queue", interrupt: true },
    cancel: true,
    approvals: true,
    attachments: false,
  },
  options: [],
  queued: [],
}

/**
 * A machine with one thread, which answers a stream as the runner does: each
 * entry after the cursor, or the last `tail` entries with a gap before them.
 */
function machineOf(name: string) {
  const row = summary({ id: crypto.randomUUID() })
  const log = `log-${name}`
  const entries: Entry[] = []
  const source = (tail = Number.POSITIVE_INFINITY): SessionSource => ({
    async *subscribe(cursor) {
      const from = cursor === null ? null : (parseCursor(cursor)?.seq ?? 0)
      const after = from ?? Math.max(0, entries.length - tail)
      if (from === null && after > 0) {
        const before = formatCursor({ log, seq: after })
        yield { type: "gap", before, turns: 1 }
      }
      yield { type: "session", ...idle }
      for (const entry of entries.slice(after)) {
        const event = entryFrame(entry) as SessionEvent
        yield {
          type: "event",
          cursor: formatCursor({ log, seq: entry.seq }),
          event,
        }
      }
      yield { type: "live" }
    },
  })
  return {
    base: `https://${name}.example.com`,
    info: {
      kind: "runner" as const,
      id: name,
      name,
      versions: { min: 1, max: 1 },
    },
    row,
    source,
    /** One turn: the message of the owner and the answer. */
    turn(message: string, answer: string) {
      const turn = crypto.randomUUID()
      const events = [
        { type: "user.message", id: crypto.randomUUID(), text: message },
        { type: "note", text: answer },
      ]
      for (const event of events) {
        const seq = entries.length + 1
        entries.push({ seq, at: seq, turn, event } as Entry)
      }
    },
  }
}

const textsOf = (log: ThreadLog | null | undefined) =>
  log?.entries.map((entry) => (entry.event as { text?: string }).text)

async function read(source: SessionSource, from?: ThreadLog) {
  const log = await primeThreadLog(source, 5_000, from)
  if (log === null) throw new Error("The machine gave no log.")
  return log
}

const keep = (saved: SavedThreads, thread: string, log: ThreadLog) =>
  saved.save(thread, log, { at: Date.now(), usedAt: 1 })

/** Ends when each write before it ended. The time 0 moves nothing. */
const written = (...pages: SavedThreads[]) =>
  Promise.all(pages.map((page) => page.touchList(0)))

describe.each(Object.entries(testDevices))("on a %s", (_kind, disk) => {
  test("a message shows two times after my phone was offline", async () => {
    const mac = machineOf("repeat")
    const mine = { ...mac, device: disk().start() }
    const id = mac.row.id
    mac.turn("one", "answer one")
    const [first, second] = [openSavedThreads(mine), openSavedThreads(mine)]
    await first.saveList(mac.info, [mac.row], Date.now())
    const early = await read(mac.source())
    mac.turn("two", "answer two")
    // Two tabs write the same thread, and the late write holds the old part.
    const late = await read(mac.source())
    await Promise.all([keep(first, id, late), keep(second, id, early)])

    // The phone is offline, the machine goes on, and the page opens again.
    mac.turn("three", "answer three")
    const page = openSavedThreads(mine)
    const copy = await page.read(id)
    expect(textsOf(copy?.log)).toEqual([
      "one",
      "answer one",
      "two",
      "answer two",
    ])
    const log = await read(mac.source(), copy?.log)
    await keep(page, id, log)

    const all = ["one", "answer one", "two", "answer two", "three"]
    expect(textsOf(log)).toEqual([...all, "answer three"])
    expect(textsOf((await page.read(id))?.log)).toEqual([
      ...all,
      "answer three",
    ])
  })

  test("an answer is missing after my phone was offline", async () => {
    const mac = machineOf("gap")
    const mine = { ...mac, device: disk().start() }
    const id = mac.row.id
    mac.turn("one", "answer one")
    const page = openSavedThreads(mine)
    await page.saveList(mac.info, [mac.row], Date.now())
    await keep(page, id, await read(mac.source()))

    // While the phone was away, more came than one tail holds. A tab with no
    // copy then reads only the tail, and writes it over the old copy.
    mac.turn("two", "answer two")
    mac.turn("three", "answer three")
    await keep(page, id, await read(mac.source(2)))
    const tail = await page.read(id)
    expect(textsOf(tail?.log)).toEqual(["three", "answer three"])
    // The page can still load the turns before the tail.
    expect(tail?.log.before).toBe(formatCursor({ log: "log-gap", seq: 4 }))

    mac.turn("four", "answer four")
    const log = await read(mac.source(), tail?.log)
    expect(textsOf(log)).toEqual([
      "three",
      "answer three",
      "four",
      "answer four",
    ])
    // The owner loaded the turns before: the copy takes them too.
    await keep(page, id, await read(mac.source()))
    const seqs = (await page.read(id))?.log.entries.map((entry) => entry.seq)
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  test("a phone that I removed still shows my threads", async () => {
    const mac = machineOf("removed")
    const mine = { ...mac, device: disk().start() }
    const id = mac.row.id
    mac.turn("one", "answer one")
    const told = Promise.withResolvers<void>()
    const tab = openSavedThreads({ ...mine, onCleared: told.resolve })
    const page = openSavedThreads(mine)
    await page.saveList(mac.info, [mac.row], Date.now())
    const log = await read(mac.source())
    await keep(tab, id, log)
    expect(await page.read(id)).not.toBeNull()

    // The machine refused one tab. The other tab writes what it still holds.
    await page.clear()
    await tab.saveList(mac.info, [mac.row], Date.now())
    await keep(tab, id, log)
    await told.promise

    const next = openSavedThreads(mine)
    expect(await next.readList()).toBeNull()
    // Not even a new pairing brings the old text back.
    await next.saveList(mac.info, [mac.row], Date.now())
    expect(await next.read(id)).toBeNull()
  })

  test("a removed phone keeps my threads when its storage fails one time", async () => {
    const mac = machineOf("refused")
    const phone = disk()
    const mine = { ...mac, device: phone.start() }
    mac.turn("one", "answer one")
    for (const failures of [1, 2]) {
      const page = openSavedThreads(mine)
      await page.saveList(mac.info, [mac.row], Date.now())
      await keep(page, mac.row.id, await read(mac.source()))
      expect(await page.read(mac.row.id)).not.toBeNull()

      {
        using _ = phone.fail("write", failures)
        await page.clear()
      }

      const next = openSavedThreads(mine)
      expect(await next.readList()).toBeNull()
      await next.saveList(mac.info, [mac.row], Date.now())
      expect(await next.read(mac.row.id)).toBeNull()
    }
  })

  test("a machine that I paired again had no copy after a clear of another one", async () => {
    const [mac, other] = [machineOf("again"), machineOf("other")]
    const phone = disk()
    const device = phone.start()
    await openSavedThreads({ ...mac, device }).clear()
    const page = openSavedThreads({ ...mac, device })
    await page.saveList(mac.info, [mac.row], Date.now())
    expect((await page.readList())?.rows).toHaveLength(1)
    {
      // The third try deletes the whole file, with the count of each clear.
      using _ = phone.fail("write", 2)
      expect(await openSavedThreads({ ...other, device }).clear()).toBe(true)
    }
    expect(await page.readList()).toBeNull()
    await page.saveList(mac.info, [mac.row], Date.now())
    expect((await page.readList())?.rows).toHaveLength(1)
  })

  test("a thread that I archived or deleted stays on my phone", async () => {
    const mac = machineOf("left")
    const mine = { ...mac, device: disk().start() }
    const id = mac.row.id
    mac.turn("one", "answer one")
    const log = await read(mac.source())
    const [page, tab] = [openSavedThreads(mine), openSavedThreads(mine)]
    const open = page.follow(id)
    const other = tab.follow(id)
    for (const follow of [open, other]) follow.keep(log, Date.now())

    // A new thread is open before the list names it, and is then kept.
    await page.saveList(mac.info, [], Date.now())
    await written(page, tab)
    expect(await page.read(id)).toBeNull()
    await page.saveList(mac.info, [mac.row], Date.now())
    await written(page, tab)
    expect(await page.read(id)).not.toBeNull()

    // Archived: it leaves the list while two tabs still show it.
    await page.saveList(mac.info, [], Date.now())
    open.keep(log, Date.now())
    open.flush()
    other.flush()
    await written(page, tab)
    expect(await page.read(id)).toBeNull()

    // Deleted: one tab knows it before the list does.
    await page.saveList(mac.info, [mac.row], Date.now())
    await written(page, tab)
    expect(await page.read(id)).not.toBeNull()
    await page.forget(id)
    open.stop()
    other.stop()
    await written(page, tab)
    expect(await tab.read(id)).toBeNull()
    await page.saveList(mac.info, [mac.row], Date.now())
    await written(page, tab)
    expect(await page.read(id)).toBeNull()
  })

  test("a machine that removed my phone took the threads of another one", async () => {
    const [gone, stays] = [machineOf("gone"), machineOf("stays")]
    const device = disk().start()
    for (const mac of [gone, stays]) {
      mac.turn("one", "answer one")
      const page = openSavedThreads({ ...mac, device })
      await page.saveList(mac.info, [mac.row], Date.now())
      await keep(page, mac.row.id, await read(mac.source()))
    }
    await openSavedThreads({ ...gone, device }).clear()
    const [cleared, kept] = [gone, stays].map((mac) =>
      openSavedThreads({ ...mac, device }),
    )
    expect(await cleared?.readList()).toBeNull()
    expect(await cleared?.read(gone.row.id)).toBeNull()
    expect((await kept?.readList())?.rows).toHaveLength(1)
    expect(textsOf((await kept?.read(stays.row.id))?.log)).toEqual([
      "one",
      "answer one",
    ])
  })

  test("an old copy says that it is up to date", async () => {
    const mac = machineOf("time")
    const mine = { ...mac, device: disk().start() }
    const id = mac.row.id
    mac.turn("one", "answer one")
    const page = openSavedThreads(mine)
    await page.saveList(mac.info, [mac.row], 100)
    const open = page.follow(id)
    const log = await read(mac.source())
    // The stream never reached the end of the log.
    open.keep(log, null)
    open.flush()
    await written(page)
    expect(await page.read(id)).toBeNull()
    open.keep(log, 200)
    open.flush()
    await written(page)
    expect((await page.read(id))?.inStepAt).toBe(200)
    // It comes back and does not reach the end again.
    open.keep(log, null)
    open.flush()
    await written(page)
    expect((await page.read(id))?.inStepAt).toBe(200)
  })
})

test("an old tab deletes the messages that wait in a newer one", async () => {
  const mac = machineOf("versions")
  const old = openSavedThreads({ ...mac, device: testBrowser().start() })
  await old.saveList(mac.info, [mac.row], Date.now())
  const newer = await openDB("tiller-saved", 3, {
    upgrade: (db) => void db.createObjectStore("commands"),
  })
  await newer.put("commands", "hello", "one")
  newer.close()

  // The first call finds a closed connection, and the next one the version.
  for (let call = 0; call < 3; call += 1) {
    await old.saveList(mac.info, [mac.row], Date.now())
    expect(await old.readList()).toBeNull()
  }

  const again = await openDB("tiller-saved", 3)
  expect(await again.get("commands", "one")).toBe("hello")
  again.close()
  await deleteDB("tiller-saved")
})

test("the app died as it kept a thread, and half of an answer was gone", async () => {
  // It dies before each statement in turn, until a run comes to its end.
  for (let count = 1, ended = false; !ended; count += 1) {
    const mac = machineOf(`death-${count}`)
    const id = mac.row.id
    const phone = testPhone()
    const death = phone.death()
    const page = openSavedThreads({ ...mac, device: phone.start() })
    mac.turn("one", "answer one")
    await page.saveList(mac.info, [mac.row], Date.now())
    await keep(page, id, await read(mac.source()))
    mac.turn("two", "answer two")
    const longer = await read(mac.source())
    death.in(count)
    await keep(page, id, longer)
    ended = !death.dead
    if (ended) break

    const next = openSavedThreads({ ...mac, device: death.phone.start() })
    const texts = textsOf((await next.read(id))?.log)
    const old = ["one", "answer one"]
    const all = [...old, "two", "answer two"]
    expect(texts).toEqual(texts?.length === old.length ? old : all)
  }
})

test("a damaged file ended the saved copy for good", async () => {
  const mac = machineOf("damaged")
  const phone = testPhone()
  writeFileSync(join(phone.dir, "saved.db"), "x".repeat(9000))
  const page = openSavedThreads({ ...mac, device: phone.start() })
  // The first call finds the damage.
  for (let call = 0; call < 2; call += 1) {
    await page.saveList(mac.info, [mac.row], Date.now())
  }
  expect((await page.readList())?.rows).toHaveLength(1)
})
