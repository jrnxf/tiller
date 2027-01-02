// The tests of the store (runner issue 02). Each test opens a store in a
// folder of its own.
import { entrySchema } from "@jrnxf/tiller/chat/protocol"
import { Database } from "bun:sqlite"
import { afterEach, describe, expect, test } from "bun:test"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { migrate, SCHEMA_VERSION, sqliteFloorProblem, STEPS } from "./migrate"
import {
  dropLastStop,
  dropSectionColumns,
  dropSettleSettings,
} from "./older-store"
import { openStore, STORE_FILE, StoreLocked } from "./store"

import type { Command, Receipt } from "@jrnxf/tiller/chat/protocol"

import type { Store } from "./store"

const THREAD = "0b6c1f0e-7a52-4f1e-9d3a-5c8e2b1f4a60"
const OTHER = "5d2e8a41-3c7b-4e90-8f16-a2b9c4d7e381"
const LOG = "log-1"

const folders: string[] = []
const open: Store[] = []

function folder() {
  const made = mkdtempSync(join(tmpdir(), "runner-store-"))
  folders.push(made)
  return made
}

function store(at: string) {
  let clock = 1000
  const made = openStore({ folder: at, now: () => clock++ })
  open.push(made)
  return made
}

afterEach(() => {
  for (const made of open.splice(0)) made.close()
  for (const made of folders.splice(0)) rmSync(made, { recursive: true })
})

function create(s: Store, thread = THREAD) {
  const lane = s.lane(thread)
  lane.append(undefined, {
    type: "thread.start",
    runner: "mac-1",
    place: {},
    provider: "claude",
    model: "claude-sonnet-5-5",
    permissionMode: "default",
  })
  lane.commit({
    create: { logId: LOG, provider: "claude", place: {} },
  })
}

function send(id: string, text: string): Command {
  return {
    id,
    thread: THREAD,
    type: "message.send",
    draft: { id: `draft-${id}`, text },
    how: "auto",
  }
}

const COMMAND = "3c8e1f52-5a47-4b0e-8d36-7a1c9e2b4f60"

describe("the store", () => {
  test("a crash in the middle of a command keeps its entries and loses its receipt", () => {
    const at = folder()
    const made = store(at)
    create(made)
    made.close()
    // The driver write is the last write of the commit, so a failure there
    // proves that each earlier write of the step rolls back with it. The
    // store holds its file locked, so the trigger goes in while it is closed.
    const side = new Database(join(at, STORE_FILE))
    side.exec(
      "CREATE TRIGGER crash BEFORE INSERT ON driver BEGIN SELECT RAISE(ABORT, 'crash'); END",
    )
    side.close()
    const first = store(at)
    const command = send(COMMAND, "Run the tests.")
    const lane = first.lane(THREAD)
    const entry = lane.append("t1", {
      type: "user.message",
      text: "Run the tests.",
      command: COMMAND,
    })
    const receipt: Receipt = {
      command: COMMAND,
      state: "accepted",
      seq: entry.seq,
    }
    expect(() =>
      lane.commit({
        receipt: { command, receipt },
        queue: { turn: "t1", queued: [] },
        driver: {
          data: { sessionId: "sess-1" },
          process: { group: 4242, startedAt: 1_700_000_000_000 },
        },
      }),
    ).toThrow("crash")
    expect(() => lane.append("t1", { type: "step.start" })).toThrow()
    first.close()
    const cleanup = new Database(join(at, STORE_FILE))
    cleanup.exec("DROP TRIGGER crash")
    cleanup.close()

    const again = store(at)
    expect(again.log(THREAD)?.entries.map((e) => e.event.type)).toEqual([
      "thread.start",
    ])
    expect(again.receipts(THREAD)).toEqual([])
    expect(again.queue(THREAD)).toEqual({ turn: null, queued: [] })
    expect(again.driver(THREAD)).toBeNull()

    // A retry of the command runs one time.
    const retry = again.lane(THREAD)
    const retried = retry.append("t2", {
      type: "user.message",
      text: "Run the tests.",
      command: COMMAND,
    })
    retry.commit({
      receipt: { command, receipt: { ...receipt, seq: retried.seq } },
      queue: { turn: "t2", queued: [] },
    })
    expect(again.log(THREAD)?.entries.map((e) => e.seq)).toEqual([1, 2])
    expect(again.receipts(THREAD)).toEqual([
      { command, receipt: { ...receipt, seq: 2 } },
    ])
    expect(again.queue(THREAD)).toEqual({ turn: "t2", queued: [] })
  })

  test("two commands of one thread give the same seq", () => {
    const at = folder()
    const first = store(at)
    create(first)
    // The queue stages the entry of one command while a driver event of the
    // turn is staged and not committed yet, through a second call of `lane`.
    const queue = first.lane(THREAD)
    const events = first.lane(THREAD)
    const a = queue.append("t1", { type: "user.message", text: "a" })
    const b = events.append("t1", { type: "step.start" })
    expect([a.seq, b.seq]).toEqual([2, 3])
    queue.commit()
    expect(events.append("t1", { type: "steer", text: "c" }).seq).toBe(4)
    events.commit()
    first.close()

    const again = store(at)
    expect(again.lane(THREAD).append("t1", { type: "result" }).seq).toBe(5)
    expect(again.log(THREAD)?.entries.map((e) => e.seq)).toEqual([1, 2, 3, 4])
  })

  // Two runners on one store give the same seq to two entries of a thread.
  // The holder is a second process, as a second runner is, and a kill of it
  // must let the lock go: a crash leaves no stale lock.
  test("a second runner opens the store and both write", async () => {
    const at = folder()
    const holder = Bun.spawn(
      [
        "bun",
        "-e",
        `const { openStore } = await import(${JSON.stringify(join(import.meta.dir, "store.ts"))})
        openStore({ folder: ${JSON.stringify(at)} })
        console.log("held")
        setInterval(() => {}, 1000)`,
      ],
      { stdout: "pipe", stderr: "inherit" },
    )
    try {
      const { value } = await holder.stdout.getReader().read()
      expect(new TextDecoder().decode(value)).toContain("held")
      let second: Store | undefined
      try {
        second = openStore({ folder: at })
      } catch (error) {
        expect(error).toBeInstanceOf(StoreLocked)
      }
      second?.close()
      expect(second).toBeUndefined()
    } finally {
      holder.kill("SIGKILL")
      await holder.exited
    }
    const after = store(at)
    create(after)
    expect(after.threads().map((t) => t.id)).toEqual([THREAD])
  })

  // Bug: the app and a terminal start the first runner at the same moment. Each
  // reads the new store before it locks it, and each refused the other.
  test("an open waits for another open of a new store that lets go", async () => {
    const at = folder()
    const other = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { Database } = require("bun:sqlite")
        const store = new Database(process.argv[1], { create: true })
        store.exec("BEGIN")
        store.query("SELECT * FROM sqlite_master").all()
        console.log("reads")
        Bun.sleepSync(100)
        store.close()`,
        join(at, STORE_FILE),
      ],
      { stdout: "pipe" },
    )
    await other.stdout.getReader().read()
    const store = openStore({ folder: at })
    store.close()
    await other.exited
  })

  test("a read after a cursor of another log gives entries in place of a reset", () => {
    const s = store(folder())
    create(s)
    const lane = s.lane(THREAD)
    lane.append("t1", { type: "user.message", text: "a" })
    lane.commit()
    expect(s.readAfter(THREAD, { log: LOG, seq: 1 })?.kind).toBe("entries")
    expect(s.readAfter(THREAD, { log: "log-0", seq: 1 })).toEqual({
      kind: "reset",
    })
    // A cursor past the end of the log is from another log too.
    expect(s.readAfter(THREAD, { log: LOG, seq: 3 })).toEqual({
      kind: "reset",
    })
  })

  test("a deleted thread leaves its receipts behind", () => {
    const at = folder()
    const s = store(at)
    create(s)
    create(s, OTHER)
    const command = send(COMMAND, "a")
    for (const thread of [THREAD, OTHER]) {
      const lane = s.lane(thread)
      const entry = lane.append("t1", { type: "user.message", text: "a" })
      lane.commit({
        receipt: {
          command: { ...command, thread },
          receipt: { command: COMMAND, state: "accepted", seq: entry.seq },
        },
        queue: {
          turn: "t1",
          queued: [{ id: "q1", text: "b", draftId: "d-b" }],
        },
        driver: {
          data: { sessionId: "sess-1" },
          process: { group: 4242, startedAt: 1_700_000_000_000 },
        },
      })
    }

    // The receipt of the delete stays, so a retry gets it.
    const deletion: Command = {
      id: "c-delete",
      thread: THREAD,
      type: "thread.delete",
    }
    const deleted = {
      command: deletion,
      receipt: { command: "c-delete", state: "accepted" as const },
    }
    s.deleteThread(THREAD, deleted)
    s.close()

    const side = new Database(join(at, STORE_FILE), { readonly: true })
    for (const table of [
      "threads",
      "entries",
      "receipts",
      "queued",
      "driver",
    ]) {
      const column = table === "threads" ? "id" : "thread"
      const rows = side
        .query(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`)
        .get(THREAD) as { n: number }
      const kept = table === "receipts" ? 1 : 0
      expect({ table, n: rows.n }).toEqual({ table, n: kept })
    }
    side.close()
    const again = store(at)
    expect(again.threads().map((t) => t.id)).toEqual([OTHER])
    expect(again.receipts(THREAD)).toEqual([deleted])
    expect(again.receipts(OTHER)).toHaveLength(1)
    expect(again.driver(OTHER)?.process).toEqual({
      group: 4242,
      startedAt: 1_700_000_000_000,
    })
  })

  test("the runner id stays the same after the store opens again", () => {
    const at = folder()
    const id = store(at).runnerId()
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    open.pop()?.close()
    expect(store(at).runnerId()).toBe(id)
  })

  // On macOS the runner gets the SQLite of the system. Under 3.37.0 a step
  // fails with a syntax error, so the open names the floor instead.
  test("a SQLite under 3.37.0 cannot hold the store, and 3.4.0 counts as older", () => {
    for (const version of ["3.37.0", "3.39.5", "3.100.0", "4.0.0"]) {
      expect(sqliteFloorProblem(version)).toBeNull()
    }
    expect(sqliteFloorProblem("3.36.0")).toBe(
      "The store needs SQLite 3.37.0 or later, and this runner loaded SQLite 3.36.0.",
    )
    expect(sqliteFloorProblem("3.4.0")).not.toBeNull()
  })

  // A store of schema version 1, from a runner of before the runner table,
  // keeps its threads and gets an id at its next open.
  test("a store of version 1 keeps its threads and gets a runner id", () => {
    const at = folder()
    create(store(at))
    open.pop()?.close()
    const side = new Database(join(at, STORE_FILE))
    // The tables and the column that came after version 1.
    side.exec("DROP TABLE runner")
    side.exec("DROP TABLE pull_requests")
    side.exec("DROP TABLE repositories")
    side.exec("ALTER TABLE threads DROP COLUMN seen_seq")
    side.exec("ALTER TABLE threads DROP COLUMN state_name")
    side.exec("ALTER TABLE threads DROP COLUMN state_since")
    side.exec("DROP TABLE attachments")
    side.exec("DROP TABLE attachment_refs")
    side.exec("DROP TABLE settings")
    side.exec("DROP TABLE search_index")
    side.exec("DROP TABLE search_rows")
    side.exec("DROP TABLE search_trash")
    side.exec("DROP TABLE search_threads")
    side.exec("DROP TABLE repository_settings")
    side.exec("DROP TABLE acp_agents")
    side.exec("DROP TABLE runner_receipts")
    side.exec("DROP TABLE approved_commands")
    side.exec("DROP INDEX entries_turn")
    side.exec("DROP TABLE automation_runs")
    dropSectionColumns(side)
    side.exec("PRAGMA user_version = 1")
    side.close()

    const again = store(at)
    expect(again.threads().map((t) => t.id)).toEqual([THREAD])
    expect(again.seenSeq(THREAD)).toBe(0)
    expect(again.stateMark(THREAD)).toBeNull()
    expect(again.log(THREAD)?.entries.map((e) => e.event.type)).toEqual([
      "thread.start",
    ])
    const id = again.runnerId()
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    open.pop()?.close()
    const last = store(at)
    expect(last.runnerId()).toBe(id)
    expect(last.approvedCommands.list()).toEqual([])
  })

  // A step that the version does not count: the update of the runner skips it,
  // and each read of its tables throws.
  test("a store of the version before gets the newest step", () => {
    const at = folder()
    const before = new Database(join(at, STORE_FILE))
    migrate(before, drizzle({ client: before }), Date.now, STEPS.slice(0, -1))
    before.close()
    const fresh = folder()
    const shapes = [at, fresh].map((where) => {
      store(where)
      open.pop()?.close()
      const side = new Database(join(where, STORE_FILE), { readonly: true })
      const version = side.query("PRAGMA user_version").get()
      const shape = side
        .query("SELECT name, sql FROM sqlite_master ORDER BY name")
        .all()
      side.close()
      return { version, shape }
    })
    expect(shapes[0]).toEqual(shapes[1])
    expect(shapes[0]?.version).toEqual({ user_version: STEPS.length })
  })

  // The bug: after the update, every old thread sat in my active list.
  test("the update settles the threads with no entry for 7 days", () => {
    const at = folder()
    const s = store(at)
    const [old, fresh, waits, archived] = [THREAD, OTHER, "waits", "archived"]
    for (const thread of [old, fresh, waits, archived]) create(s, thread)
    open.pop()?.close()

    const side = new Database(join(at, STORE_FILE))
    dropSectionColumns(side)
    dropSettleSettings(side)
    dropLastStop(side)
    side.exec(
      `UPDATE entries SET body = json_set(body, '$.at', ${Date.now()}) WHERE thread = '${fresh}'`,
    )
    side.exec("UPDATE threads SET state_name = 'waiting' WHERE id = 'waits'")
    side.exec("UPDATE threads SET archived = 1 WHERE id = 'archived'")
    side.exec("PRAGMA user_version = 25")
    side.close()

    const again = openStore({ folder: at, now: Date.now })
    open.push(again)
    const last = again.log(old)?.entries.at(-1)
    expect(again.sectionMarks(old).settled).toMatchObject({
      at: last?.at,
      seq: last?.seq,
    })
    for (const thread of [fresh, waits, archived]) {
      expect([thread, again.sectionMarks(thread).settled]).toEqual([
        thread,
        null,
      ])
    }
  })

  // The bug: the step that drops the holds of the hub deletes a file that a
  // thread shows, or a thread, an automation or a device with it.
  test("the end of the hub loses a file of a thread, or another row", () => {
    const at = folder()
    const s = store(at)
    create(s)
    const file = (id: string) => {
      const none = { mediaType: null, width: null, height: null }
      s.attachments.add({ id, kind: "file", bytes: 1, name: id, ...none }, 1)
    }
    file("both")
    file("hub-only")
    const lane = s.lane(THREAD)
    lane.append(undefined, { type: "thread.update", title: "Fix the build" })
    lane.commit({ holds: ["both"] })
    s.access.addPairing({ digest: "code", expiresAt: 10 }, 1)
    const device = { id: OTHER, name: "Safari", client: "browser" }
    expect(
      s.access.usePairing("code", { ...device, digest: "key", madeAt: 2 }),
    ).toBe(true)
    s.automations.add({
      id: OTHER,
      kind: "reminder",
      name: "Standup",
      prompt: "Write the notes.",
      trigger: {
        kind: "time",
        rule: { type: "cron", cron: "0 9 * * *", timeZone: "UTC" },
      },
      state: "active",
      nextAt: new Date(9),
      thread: THREAD,
      madeBy: { kind: "page" },
      createdAt: new Date(1),
      updatedAt: new Date(1),
      place: null,
      result: null,
      provider: null,
      model: null,
      effort: null,
      permissionMode: null,
      quiet: null,
      dailyCap: null,
      note: null,
      noteAt: null,
      deletedAt: null,
      eventsSince: null,
    })
    open.pop()?.close()

    const side = new Database(join(at, STORE_FILE))
    side.exec(
      "INSERT INTO attachment_refs (owner, hash) VALUES ('hub', 'both'), ('hub', 'hub-only')",
    )
    side.exec("PRAGMA user_version = 24")
    const rows = () =>
      side
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
        )
        .all()
        .map(({ name }) => ({
          name,
          rows: side.query(`SELECT * FROM "${name}"`).all(),
        }))
    const before = rows()
    migrate(side, drizzle({ client: side }), Date.now, STEPS.slice(0, 25))
    const after = rows()
    side.close()

    const kept = (name: string) => after.find((t) => t.name === name)?.rows
    expect(kept("attachment_refs")).toEqual([{ owner: THREAD, hash: "both" }])
    for (const name of ["threads", "entries", "automations", "devices"]) {
      expect([name, kept(name)?.length]).not.toEqual([name, 0])
    }
    const others = (all: typeof after) =>
      all.filter(({ name }) => name !== "attachment_refs")
    expect(others(after)).toEqual(others(before))
  })

  // An older runner must leave a newer store as it is: the schema version is
  // the one-way door of each new step.
  test("a store of a newer version stays as it is and the open throws", () => {
    const at = folder()
    create(store(at))
    open.pop()?.close()
    const side = new Database(join(at, STORE_FILE))
    side.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`)
    side.close()

    expect(() => store(at)).toThrow(/schema version/)
    const after = new Database(join(at, STORE_FILE), { readonly: true })
    const row = after.query("PRAGMA user_version").get() as {
      user_version: number
    }
    after.close()
    expect(row.user_version).toBe(SCHEMA_VERSION + 1)
  })

  // Bun 1.4.3 does not throw when a statement before the last one of an
  // `exec` fails at run time, so a step that failed part way could commit.
  // The text of the entry is not JSON, so a statement in the middle of the
  // log search step fails.
  test("a step that fails in the middle leaves the version and the tables as they were", () => {
    const at = folder()
    create(store(at))
    open.pop()?.close()
    const side = new Database(join(at, STORE_FILE))
    side.exec(
      `INSERT INTO entries (thread, seq, body) VALUES ('${THREAD}', 99, 'not json')`,
    )
    // The store as a runner of version 9 left it.
    for (const table of [
      "search_index",
      "search_rows",
      "search_trash",
      "search_threads",
    ]) {
      side.exec(`DROP TABLE ${table}`)
    }
    side.exec("DROP TABLE automation_runs")
    side.exec("PRAGMA user_version = 9")
    side.close()

    expect(() => store(at)).toThrow()
    const after = new Database(join(at, STORE_FILE), { readonly: true })
    expect(after.query("PRAGMA user_version").get()).toEqual({
      user_version: 9,
    })
    expect(
      after
        .query("SELECT name FROM sqlite_master WHERE name LIKE 'search_%'")
        .all(),
    ).toEqual([])
    after.close()
  })

  test("a log of 5,000 entries reads the same after each cursor as the whole log cut there", () => {
    const s = store(folder())
    create(s)
    const events = readFileSync(
      join(import.meta.dir, "../../tests/fixtures/protocol/events.valid.jsonl"),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string })
    const lane = s.lane(THREAD)
    for (let i = 1; i < 5000; i++) {
      lane.append(
        `t${Math.ceil(i / 50)}`,
        events[i % events.length] ?? {
          type: "x",
        },
      )
      if (i % 50 === 0) lane.commit()
    }
    lane.commit()

    const whole = s.log(THREAD)?.entries ?? []
    expect(whole).toHaveLength(5000)
    for (const entry of whole) entrySchema.parse(entry)
    // Each cursor reads a page, as the line does. Every 250th cursor reads
    // the whole rest of the log. A read of all 5,001 cursors took about 4s
    // on a quiet machine and timed out under load, so the test checks the
    // edges that can break (the start, the end, each commit batch of 50 and
    // its neighbours, the page size of 100) and a fixed-seed sample.
    const cursors = new Set<number>()
    for (let seq = 0; seq <= 5; seq++) cursors.add(seq)
    for (let seq = 4895; seq <= 5000; seq++) cursors.add(seq)
    for (let batch = 0; batch <= 5000; batch += 50) {
      for (const seq of [batch - 1, batch, batch + 1]) {
        if (seq >= 0 && seq <= 5000) cursors.add(seq)
      }
    }
    for (const seq of [99, 100, 101, 4899, 4900, 4901]) cursors.add(seq)
    let state = 20261222
    for (let i = 0; i < 100; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      cursors.add(state % 5001)
    }
    for (const seq of [...cursors].toSorted((a, b) => a - b)) {
      const page = s.readAfter(THREAD, { log: LOG, seq }, 100)
      expect(page).toEqual({
        kind: "entries",
        entries: whole.slice(seq, seq + 100),
      })
      if (seq % 250 !== 0) continue
      const rest = s.readAfter(THREAD, { log: LOG, seq })
      expect(rest).toEqual({ kind: "entries", entries: whole.slice(seq) })
    }
  })

  // Thread protocol 5.14: a page holds whole turns. The byte stop falls at a
  // turn start, and a late entry of a stopped turn stays in its range.
  test("a page cuts a turn in half", () => {
    const s = store(folder())
    create(s)
    const lane = s.lane(THREAD)
    const big = "x".repeat(50_000)
    // 5 turns of about 400 KB: a message and 8 results of 50 KB each.
    for (let turn = 1; turn <= 5; turn++) {
      lane.append(`t${turn}`, { type: "user.message", text: `turn ${turn}` })
      // Turn 4 stopped: its result comes after the start of turn 5.
      if (turn === 5) lane.append("t4", { type: "result", subtype: "stopped" })
      for (let i = 0; i < 8; i++) {
        lane.append(`t${turn}`, { type: "tool.result", output: big })
      }
    }
    lane.commit()
    const whole = s.log(THREAD)?.entries ?? []
    const starts = whole
      .filter((entry) => entry.event.type === "user.message")
      .map((entry) => entry.seq)
    expect(starts).toEqual([2, 11, 20, 29, 38])
    const last = whole.at(-1)?.seq ?? 0

    // The last 2 turn starts, and the 3 before them.
    expect(s.turnStarts(THREAD, last + 1, 2)).toEqual({
      starts: [29, 38],
      earlier: 3,
    })
    // `before` leaves out its own entry.
    expect(s.turnStarts(THREAD, 29, 10)).toEqual({
      starts: [2, 11, 20],
      earlier: 0,
    })

    // Turn 5 and turn 4 fit in 1,000,000 bytes. Turn 3 passes it, so the
    // page stops after it: it holds the third turn back, whole.
    const page = s.page(THREAD, last, 5)
    expect(page.entries[0]?.seq).toBe(20)
    expect(page.entries.map((entry) => entry.seq)).toEqual(
      whole.slice(19).map((entry) => entry.seq),
    )
    expect(page.entries.find((entry) => entry.seq === 39)?.turn).toBe("t4")
    expect(page.earlier).toBe(2)
    // One turn back gives the last turn, whole.
    expect(s.page(THREAD, last, 1)).toEqual({
      entries: whole.slice(37),
      earlier: 4,
    })
    // Small turns come in whole, with no stop.
    expect(s.page(THREAD, 12, 5)).toEqual({
      entries: whole.slice(0, 12),
      earlier: 0,
    })
    // The stop at the oldest turn keeps `thread.start` at `seq` 1 on its
    // page, so no page holds it alone.
    expect(s.page(THREAD, 28, 5)).toEqual({
      entries: whole.slice(0, 28),
      earlier: 0,
    })
  })

  // A child that opens a pull request and its parent that links it by the
  // same number would both fix one failure in one folder (build plan, gap
  // 22).
  test("two threads fix one pull request", () => {
    const s = store(folder())
    s.changeSettings({ autoFix: true })
    const link = (thread: string) => {
      create(s, thread)
      s.lane(thread).commit({
        pullRequest: {
          repository: "acme/widgets",
          number: 7,
          by: "link",
          read: {},
        },
      })
    }
    link(THREAD)
    link(OTHER)
    const fixers = () =>
      s
        .pullRequests()
        .filter((row) => row.autoFix)
        .map((row) => row.thread)
    expect(fixers()).toEqual([THREAD])
    const key = { repository: "acme/widgets", number: 7 }
    expect(s.setAutoFix({ ...key, thread: OTHER }, true, true)).toBe(true)
    expect(fixers()).toEqual([OTHER])
  })

  describe("the log search", () => {
    function say(s: Store, thread: string, text: string): number {
      const lane = s.lane(thread)
      const entry = lane.append("t1", { type: "user.message", text })
      lane.commit()
      return entry.seq
    }

    function archive(s: Store, thread: string) {
      const lane = s.lane(thread)
      lane.append(undefined, { type: "thread.update", archived: true })
      lane.commit({ archived: true })
    }

    function threadId(n: number): string {
      return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
    }

    test("a search finds part of a word in one of three threads, with its seq and the text around the match", () => {
      const made = store(folder())
      for (const thread of [THREAD, OTHER, threadId(3)]) create(made, thread)
      say(made, THREAD, "Run the tests.")
      const seq = say(
        made,
        OTHER,
        `${"Some words first. ".repeat(20)}Rebase on feat/protocol-log-search, then push.${" More words after.".repeat(20)}`,
      )
      say(made, threadId(3), "Open the pull request.")
      const tool = made.lane(threadId(3))
      tool.append("t1", {
        type: "step.end",
        step: "s1",
        kind: "tool",
        status: "done",
        text: "log-search in tool output",
      })
      tool.append("t1", {
        type: "step.end",
        step: "s2",
        kind: "thinking",
        status: "done",
        text: "log-search in a thought",
      })
      tool.commit()

      const { hits, more } = made.search({ q: "LOG-SEA", archived: "exclude" })
      expect(more).toBe(false)
      expect(hits.map((hit) => [hit.thread, hit.seq])).toEqual([[OTHER, seq]])
      const snippet = hits[0]?.snippet ?? ""
      expect(snippet).toContain("feat/protocol-log-search")
      expect(snippet.length).toBeLessThanOrEqual(240)
      expect(snippet.startsWith("…")).toBe(true)
      expect(snippet.endsWith("…")).toBe(true)
    })

    test("a renamed thread shows under its new title and not under its old one", () => {
      const made = store(folder())
      create(made)
      const lane = made.lane(THREAD)
      lane.append(undefined, {
        type: "thread.update",
        title: "Fix the flaky upload",
      })
      lane.commit()
      const renamed = made.lane(THREAD)
      const entry = renamed.append(undefined, {
        type: "thread.update",
        title: "Speed up the sandbox",
      })
      renamed.commit()

      expect(made.search({ q: "flaky", titles: true }).hits).toEqual([])
      expect(made.search({ q: "sandbox", titles: true }).hits).toMatchObject([
        { thread: THREAD, seq: entry.seq, snippet: "Speed up the sandbox" },
      ])
      // The palette finds the title by the summaries.
      expect(made.search({ q: "sandbox" }).hits).toEqual([])
    })

    test("a message that a turn gave back to the queue shows two times", () => {
      const made = store(folder())
      create(made)
      const lane = made.lane(THREAD)
      lane.append("t1", { type: "steer", id: "d1", text: "Read the logs" })
      lane.commit()
      const next = made.lane(THREAD)
      next.append("t1", { type: "steer.drop", id: "d1" })
      const { seq } = next.append("t2", {
        type: "user.message",
        text: "Read the logs",
      })
      next.commit()

      const { hits } = made.search({ q: "the logs", archived: "exclude" })
      expect(hits.map((hit) => hit.seq)).toEqual([seq])
    })

    test("a deleted thread leaves the search at once, and all its rows leave the index after the delete, also across a reopen", async () => {
      const at = folder()
      const made = store(at)
      create(made)
      create(made, OTHER)
      // More rows than one batch of the removal.
      for (let n = 0; n < 250; n++) say(made, THREAD, `Deploy the hub ${n}.`)
      say(made, OTHER, "Deploy the hub too.")
      made.deleteThread(THREAD)

      const { hits } = made.search({ q: "Deploy", archived: "exclude" })
      expect(hits.map((hit) => hit.thread)).toEqual([OTHER])
      // The search joins the threads that exist, so it hides a row that the
      // delete left. Read the tables, and the FTS5 index by a MATCH.
      function left() {
        const side = new Database(join(at, STORE_FILE))
        const count = (from: string) =>
          (
            side.query(`SELECT count(*) AS n FROM ${from}`).get() as {
              n: number
            }
          ).n
        const found = {
          rows: count("search_rows"),
          matched: count(`search_index('"Deploy"')`),
          trash: count("search_trash"),
          keys: side.query("SELECT thread FROM search_threads").all(),
        }
        // Throws when the index and `search_rows` differ.
        side.exec(
          "INSERT INTO search_index (search_index, rank) VALUES ('integrity-check', 1)",
        )
        side.close()
        return found
      }
      // A close before the removal runs: the next open goes on with it.
      open.pop()?.close()
      expect(left()).toEqual({
        rows: 251,
        matched: 251,
        trash: 1,
        keys: [{ thread: OTHER }],
      })
      // The store holds its file alone, so read the tables between opens.
      // Each open goes on with the removal, one batch for each 0ms timer.
      // Timers of the same delay fire in the order they were set, so ten
      // turns of a 0ms timer give the removal ten batches at any load. Poll
      // until the trash is empty, with a deadline.
      const deadline = Date.now() + 15_000
      let opens = 0
      let after = left()
      while (after.trash > 0 && Date.now() < deadline) {
        store(at)
        opens += 1
        for (let turn = 0; turn < 10; turn++) {
          await new Promise((done) => setTimeout(done, 0))
        }
        open.pop()?.close()
        after = left()
      }
      expect(after).toEqual({
        rows: 1,
        matched: 1,
        trash: 0,
        keys: [{ thread: OTHER }],
      })
      // A removal that stops after one batch needs three opens.
      expect(opens).toBe(1)
    }, 20_000)

    test("a thread with two matches gives one hit, at its newest entry", () => {
      const made = store(folder())
      create(made)
      say(made, THREAD, "Fix the flaky test, the flaky one.")
      const newest = say(made, THREAD, "One flaky run.")

      expect(
        made.search({ q: "flaky" }).hits.map((hit) => [hit.thread, hit.seq]),
      ).toEqual([[THREAD, newest]])
    })

    // The bug: two words that do not stand side by side found nothing.
    test("a message holds each word in any order, and a sign of the query is text", () => {
      const made = store(folder())
      create(made)
      create(made, OTHER)
      say(made, THREAD, 'Set the "width" to 100% of a_b.')
      say(made, OTHER, "Set the width to 1000 of acb.")
      const found = (q: string) =>
        made
          .search({ q })
          .hits.map((hit) => hit.thread)
          .toSorted()
      const both = [THREAD, OTHER].toSorted()
      expect(found("width set")).toEqual(both)
      expect(found("width gone")).toEqual([])
      // The short words filter with LIKE, and the long ones with MATCH.
      expect(found("width 0%")).toEqual([THREAD])
      expect(found("width _b")).toEqual([THREAD])
      expect(found("a_b")).toEqual([THREAD])
      expect(found('"width" OR')).toEqual([])
    })

    // The bug: the search stops at 50,000 entries of a common word, and said
    // "No match." for an older message that the owner knows of.
    test("a common word does not hide an old message, and a search that stopped early says so", () => {
      const at = folder()
      const made = store(at)
      create(made)
      const seq = say(made, THREAD, "Change the qz setting.")
      create(made, OTHER)
      say(made, OTHER, "Start.")
      open.pop()?.close()
      // Newer entries, more than one search reads. Only the index needs them.
      const side = new Database(join(at, STORE_FILE))
      side
        .query(
          `WITH RECURSIVE n(i) AS (SELECT 1000 UNION ALL SELECT i + 1 FROM n WHERE i < 52000)
           INSERT INTO search_rows (id, text)
           SELECT (search_threads.id << 32) | i, 'the' FROM n, search_threads
           WHERE thread = ?`,
        )
        .run(OTHER)
      side.close()

      const again = store(at)
      expect(again.search({ q: "the qz" })).toMatchObject({
        hits: [{ thread: THREAD, seq }],
      })
      // Not side by side: not found, and the answer says that it stopped.
      expect(again.search({ q: "qz the" })).toEqual({ hits: [], more: true })
    })

    test("a search leaves out archived threads unless it asks for only them, and gives at most 50 threads", () => {
      const made = store(folder())
      let first = 0
      for (let n = 1; n <= 61; n++) {
        create(made, threadId(n))
        const seq = say(made, threadId(n), `Bump the version to 0.${n}.`)
        if (n === 1) first = seq
      }
      archive(made, threadId(1))

      const live = made.search({ q: "Bump", archived: "exclude" })
      expect(live.hits).toHaveLength(50)
      expect(live.more).toBe(true)
      expect(live.hits.map((hit) => hit.thread)).not.toContain(threadId(1))
      expect(made.search({ q: "Bump", archived: "only" })).toMatchObject({
        hits: [
          {
            thread: threadId(1),
            seq: first,
            snippet: "Bump the version to 0.1.",
          },
        ],
        more: false,
      })
    })

    test("a search finds a message that the runner wrote before the index existed", () => {
      const at = folder()
      const made = store(at)
      create(made)
      const lane = made.lane(THREAD)
      const titled = lane.append(undefined, {
        type: "thread.update",
        title: "Migrate the store",
      })
      const said = lane.append("t1", {
        type: "user.message",
        text: "Add the trigram index.",
      })
      lane.append("t1", {
        type: "step.end",
        step: "s1",
        kind: "thinking",
        status: "done",
        text: "A thought of the agent.",
      })
      const asked = lane.append("t1", {
        type: "question",
        tool: "q1",
        questions: [
          {
            question: "Keep the old column?",
            header: "Column",
            options: [],
            multiSelect: false,
          },
          {
            question: "Drop the old index?",
            header: "Index",
            options: [],
            multiSelect: false,
          },
        ],
      })
      lane.commit()
      open.pop()?.close()
      // The store as a runner of version 9 left it: no search tables, and
      // no table of a later step.
      const side = new Database(join(at, STORE_FILE))
      side.exec("DROP TABLE repositories")
      side.exec("ALTER TABLE settings DROP COLUMN paused")
      side.exec("DROP TABLE search_index")
      side.exec("DROP TABLE search_rows")
      side.exec("DROP TABLE search_trash")
      side.exec("DROP TABLE search_threads")
      side.exec("DROP TABLE acp_agents")
      side.exec("DROP TABLE runner_receipts")
      side.exec("DROP TABLE automation_runs")
      dropSectionColumns(side)
      dropSettleSettings(side)
      dropLastStop(side)
      side.exec("PRAGMA user_version = 9")
      side.close()

      const again = store(at)
      function seqs(q: string) {
        return again
          .search({ q, titles: true })
          .hits.map((hit) => [hit.thread, hit.seq])
      }
      expect(seqs("trigram")).toEqual([[THREAD, said.seq]])
      expect(seqs("old column")).toEqual([[THREAD, asked.seq]])
      // The step joins the questions in order, as the store does.
      expect(
        again.search({ q: "old index", archived: "exclude" }).hits[0]?.snippet,
      ).toBe("Keep the old column? Drop the old index?")
      expect(seqs("Migrate")).toEqual([[THREAD, titled.seq]])
      // The first index held the thoughts, and a later step takes them out.
      expect(seqs("thought")).toEqual([])
    })
  })
})
