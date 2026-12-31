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
// The text of a thread that is deleted here does not stay in the file.
const CLEAN = "PRAGMA secure_delete = ON"

/** The one device of the app. The machines share its files and its locks. */
export const phoneDevice = sqliteDevice({
  openOutbox() {
    const db = openDatabaseSync(OUTBOX, own, files.folder())
    try {
      db.execSync(CLEAN)
    } catch (error) {
      // A damaged file. It can only go when nothing has it open.
      db.closeSync()
      throw error
    }
    return {
      exec: (sql) => db.execSync(sql),
      run: (sql, values) => void db.runSync(sql, [...values]),
      all: (sql, values) => db.getAllSync(sql, [...values]),
      close: () => db.closeSync(),
    }
  },
  removeOutbox: () => files.remove(OUTBOX),
  async openSaved() {
    const db = await openDatabaseAsync(SAVED, own, files.folder())
    try {
      await db.execAsync(CLEAN)
    } catch (error) {
      await db.closeAsync()
      throw error
    }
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
