import type { Page } from "@playwright/test"

/** What the page keeps on the device, for a machine that is off. */
type SavedStore = "automations" | "threads"

/**
 * The ids that this browser holds in a store of its saved copy: of machines
 * for the automations, and of threads for the threads. A test that turns a
 * machine off waits here first: the page shows nothing that it did not save.
 */
export const savedIds = (page: Page, store: SavedStore) =>
  page.evaluate(
    (name) =>
      new Promise<string[]>((resolve) => {
        const open = indexedDB.open("tiller-saved")
        // The page makes the database, never this read.
        open.addEventListener("upgradeneeded", () => open.transaction?.abort())
        open.addEventListener("error", () => resolve([]))
        open.addEventListener("success", () => {
          const db = open.result
          const keys = db.transaction(name).objectStore(name).getAllKeys()
          keys.addEventListener("success", () => {
            db.close()
            // The key of a thread is its machine and its own id.
            resolve(
              keys.result.map((key) =>
                String(Array.isArray(key) ? key.at(-1) : key),
              ),
            )
          })
        })
      }),
    store,
  )
