// Where this phone keeps the saved copy and the outbox: two files in a folder
// that opens after the first unlock and is in no backup (`modules/tiller-files`).
import { sqliteDevice } from "@jrnxf/tiller/chat/client"
import { openDatabaseAsync, openDatabaseSync } from "expo-sqlite"
import { AppState } from "react-native"

import files from "../../modules/tiller-files"

const OUTBOX = "outbox.db"
const SAVED = "saved.db"

// The connections are ours alone: a delete must know that each one is closed.
const own = { useNewConnection: true }

const lossListeners = new Set<() => void>()
let isLost = false

/**
 * The file of the outbox was damaged, and no one can read what waited in it.
 * The first look at the file comes before the first screen, so this keeps the
 * news until a screen takes it.
 */
export const outboxLoss = {
  /** True one time after each loss. */
  take(): boolean {
    const was = isLost
    isLost = false
    return was
  },
  subscribe(listener: () => void) {
    lossListeners.add(listener)
    return () => lossListeners.delete(listener)
  },
}

/** The one device of the app. The machines share its files and its locks. */
export const phoneDevice = sqliteDevice({
  openOutbox() {
    const db = openDatabaseSync(OUTBOX, own, files.folder())
    return {
      exec: (sql) => db.execSync(sql),
      run: (sql, values) => void db.runSync(sql, [...values]),
      all: (sql, values) => db.getAllSync(sql, [...values]),
      close: () => db.closeSync(),
    }
  },
  removeOutbox: () => files.remove(OUTBOX),
  onOutboxLost() {
    isLost = true
    for (const listener of lossListeners) listener()
  },
  async openSaved() {
    const db = await openDatabaseAsync(SAVED, own, files.folder())
    return {
      exec: (sql) => db.execAsync(sql),
      run: async (sql, values) => void (await db.runAsync(sql, [...values])),
      all: (sql, values) => db.getAllAsync(sql, [...values]),
      close: () => db.closeAsync(),
    }
  },
  removeSaved: () => files.remove(SAVED),
  onHide(work) {
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "background") work()
    })
    return () => listener.remove()
  },
})
