// The two kinds of device for the tests of the saved copy and the outbox: a
// browser on a fake IndexedDB, and a phone on real SQLite files.
import "fake-indexeddb/auto"
import { Database } from "bun:sqlite"
import { onTestFinished } from "bun:test"
import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { memoryStorage } from "../threads"
import { browserDevice } from "./browser"
import { sqliteDevice, type SqlDatabase } from "./sqlite"

import type { SavedDevice } from "./device"

/** What fails: each open of a database, or each write to one. */
export type Fault = "open" | "write"

/** One device with its storage. */
export type TestDevice = {
  /** A new start of the app, or a new page, on the same storage. */
  start(over?: Partial<SavedDevice>): SavedDevice
  /** The next `times` calls fail, or all calls until the end of the block. */
  fail(what: Fault, times?: number): Disposable
}

/** The tests of one file share the IndexedDB, so each test has its machine. */
export function testBrowser(): TestDevice {
  const beside = memoryStorage()
  return {
    start: (over) => ({ ...browserDevice(), beside, ...over }),
    fail(what, times = Number.POSITIVE_INFINITY) {
      const { open } = indexedDB
      const { transaction } = IDBDatabase.prototype
      let left = times
      const no = () => {
        left -= 1
        throw new DOMException("No.", "QuotaExceededError")
      }
      if (what === "open") {
        indexedDB.open = (...args) =>
          left > 0 ? no() : open.apply(indexedDB, args)
      } else {
        IDBDatabase.prototype.transaction = function (names, mode, options) {
          return mode === "readwrite" && left > 0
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
    },
  }
}

const nothing = () => undefined

// The end of the test removes the folder. bun test sends no exit to a listener
// of the process, so a cleanup there never runs.
const newDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "tiller-saved-"))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

export type TestPhone = TestDevice & {
  /** The folder of the two files. */
  dir: string
  /** How often the device said that its outbox file was damaged. */
  lost: number
  /**
   * After `in(count)`, the app dies before the statement `count`, and no later
   * one runs. `phone` then has the files as they were at that moment.
   */
  death(): { dead: boolean; phone: TestPhone; in(count: number): void }
}

export function testPhone(dir = newDir()): TestPhone {
  /** Runs before each open (null) and each statement. */
  let before: (sql: string | null) => void = nothing

  function open(file: string): SqlDatabase {
    before(null)
    const db = new Database(join(dir, file), { create: true })
    return {
      exec(sql) {
        before(sql)
        db.run(sql)
      },
      run(sql, values) {
        before(sql)
        using statement = db.prepare(sql)
        statement.run(...values)
      },
      all(sql, values) {
        before(sql)
        using statement = db.prepare(sql)
        return statement.all(...values)
      },
      close: () => db.close(true),
    }
  }

  const remove = (file: string) => {
    for (const end of ["", "-wal", "-shm"]) {
      rmSync(join(dir, `${file}${end}`), { force: true })
    }
  }

  const phone: TestPhone = {
    dir,
    lost: 0,
    start: (over) => ({
      ...sqliteDevice({
        openOutbox: () => open("outbox.db"),
        removeOutbox: () => remove("outbox.db"),
        onOutboxLost: () => void (phone.lost += 1),
        // On a phone this one answers later.
        async openSaved() {
          await later()
          const db = open("saved.db")
          return {
            exec: (sql) => later().then(() => db.exec(sql)),
            run: (sql, values) => later().then(() => db.run(sql, values)),
            all: (sql, values) => later().then(() => db.all(sql, values)),
            close: () => later().then(() => db.close()),
          }
        },
        removeSaved: () => remove("saved.db"),
        onHide: () => () => undefined,
      }),
      ...over,
    }),
    fail(what, times = Number.POSITIVE_INFINITY) {
      let left = times
      const old = before
      before = (sql) => {
        old(sql)
        const hit =
          what === "open" ? sql === null : sql?.startsWith("BEGIN IMMEDIATE")
        if (hit !== true || left <= 0) return
        left -= 1
        throw new Error("database or disk is full")
      }
      return { [Symbol.dispose]: () => void (before = old) }
    },
    death() {
      const copy = newDir()
      let left = Number.POSITIVE_INFINITY
      const death = {
        dead: false,
        phone: testPhone(copy),
        in: (count: number) => void (left = count),
      }
      before = () => {
        left -= 1
        if (left > 0) return
        if (!death.dead) cpSync(dir, copy, { recursive: true })
        death.dead = true
        throw new Error("The app is dead.")
      }
      return death
    },
  }
  return phone
}

const later = () => new Promise<void>((resolve) => setImmediate(resolve))

export const testDevices = { browser: testBrowser, phone: testPhone }
