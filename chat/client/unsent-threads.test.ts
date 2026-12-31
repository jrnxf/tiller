import "fake-indexeddb/auto"
import { expect, test } from "bun:test"

import { memoryStorage, type StoragePort } from "./threads"
import {
  openUnsentStore,
  UNSENT_KEY,
  unsentBytes,
  type UnsentBytes,
  type UnsentFields,
} from "./unsent-threads"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

const fields = (text: string, files: UnsentFields["files"] = []) => ({
  text,
  files,
  machine: "home",
  folder: { folder: "/home/user/shop", label: "shop" },
  branch: { worktree: true as const },
  provider: "claude",
  model: "opus",
  effort: "high",
  mode: "plan",
})

const photo = { key: "photo", name: "photo.png", type: "image/png", bytes: 3 }
const photoFile = () =>
  new File([new Uint8Array([1, 2, 3])], photo.name, { type: photo.type })

/** A device: each `open` is a start of one more window on it. */
function device(storage: StoragePort = memoryStorage()) {
  const clock = { now: 1_000_000_000_000 }
  const followers = new Set<() => void>()
  /** The `storage` event, in each window. */
  const tell = () => {
    for (const changed of followers) changed()
  }
  const open = async () => {
    const kept = unsentBytes()
    let swept: Promise<void> = Promise.resolve()
    const bytes: UnsentBytes = {
      ...kept,
      drop: (gone) => (swept = kept.drop(gone)),
    }
    const store = openUnsentStore({
      storage,
      bytes,
      follow: (changed) => followers.add(changed),
      now: () => clock.now,
    })
    await swept
    return store
  }
  return { clock, open, storage, tell }
}

test("a second window keeps its drafts", async () => {
  const { open } = device()
  const [first, second] = [await open(), await open()]
  second.write("two", fields("Fix the header"))
  // Each window has read the storage before the other one writes.
  for (const store of [first, second]) expect(store.list()).toHaveLength(1)
  first.write("one", fields("Add a test"))
  second.write("two", fields("Fix the footer"))

  const later = await open()
  expect(later.read("one")?.text).toBe("Add a test")
  expect(later.read("two")?.text).toBe("Fix the footer")
})

test("a bad entry drops alone", async () => {
  const { open, storage } = device()
  const first = await open()
  first.write("good", fields("Add a test"))
  first.write("bad", fields("Fix the header"))
  const values = JSON.parse(storage.get(UNSENT_KEY) ?? "") as Record<
    string,
    object
  >
  values.bad = { ...values.bad, text: 7 }
  storage.set(UNSENT_KEY, JSON.stringify(values))

  const later = await open()
  expect(later.list().map(({ id }) => id)).toEqual(["good"])
})

test("a discard survives a crash", async () => {
  const { clock, open } = device()
  const first = await open()
  for (const id of ["undone", "gone"]) {
    await first.putFile(id, photo.key, photoFile())
    first.write(id, fields("", [photo]))
  }
  const undo = first.discard("undone")
  first.discard("gone")

  // Another window starts while the toast still shows "Undo".
  clock.now += 5000
  const second = await open()
  expect(second.list()).toEqual([])
  undo()
  expect(second.list().map(({ id }) => id)).toEqual(["undone"])

  // The page of the other discard never came back.
  clock.now += 2 * MINUTE
  const later = await open()
  expect(later.list().map(({ id }) => id)).toEqual(["undone"])
  const kept = await later.file("undone", photo.key)
  expect(kept?.name).toBe(photo.name)
  expect(new Uint8Array((await kept?.arrayBuffer()) ?? [])).toEqual(
    new Uint8Array([1, 2, 3]),
  )
  expect(await later.file("gone", photo.key)).toBeNull()
})

test("a sweep keeps new bytes", async () => {
  const { clock, open } = device()
  const first = await open()
  first.write("other", fields("Add a test"))
  await first.putFile("left", photo.key, photoFile())
  clock.now += DAY + MINUTE
  await first.putFile("draft", photo.key, photoFile())

  // Another window starts between the bytes and the draft that names them.
  const second = await open()
  first.write("draft", fields("", [photo]))
  expect(await second.file("draft", photo.key)).not.toBeNull()
  // The bytes that a page left a day ago are gone.
  expect(await second.file("left", photo.key)).toBeNull()
})

// The storage of the window swallows a refusal, so the store must find it.
test("a full storage takes the words out of the open page", async () => {
  const kept = memoryStorage()
  const full: StoragePort = {
    get: kept.get,
    set: (key, value) => {
      if (value.length < 1000) kept.set(key, value)
    },
  }
  const { open } = device(full)
  const store = await open()
  store.write("long", fields("word ".repeat(1000)))
  store.write("short", fields("Add a test"))
  expect(store.read("long")?.text).toBe("word ".repeat(1000))
  expect((await open()).list().map(({ id }) => id)).toEqual(["short"])
})

// The page of the draft writes once more as it closes.
test("a removed device gets its drafts back", async () => {
  const { open } = device()
  const store = await open()
  await store.putFile("one", photo.key, photoFile())
  store.write("one", fields("Add a test", [photo]))
  await store.clear()
  store.write("one", fields("Add a test now", [photo]))

  const later = await open()
  expect(later.list()).toEqual([])
  expect(await later.file("one", photo.key)).toBeNull()
})

test("a sent draft stays gone when a second window closes", async () => {
  const { clock, open } = device()
  const [first, second] = [await open(), await open()]
  await first.putFile("one", photo.key, photoFile())
  first.write("one", fields("Add a test", [photo]))
  const undo = second.discard("one")
  undo()
  first.remove("one")
  // The page of the second window writes what it shows when it closes.
  second.write("one", fields("Add a test", [photo]))
  second.write("one", fields("Add a test and more", [photo]))
  undo()
  expect(second.list()).toEqual([])
  expect((await open()).read("one")).toBeNull()

  clock.now += DAY + MINUTE
  expect((await open()).list()).toEqual([])
})

// The mark of a sent draft went on words that no message held.
test("new words in a draft that was empty at the send stay", async () => {
  const { clock, open, storage, tell } = device()
  const [first, second] = [await open(), await open()]
  first.write("one", fields("Add a test"))
  const sent = storage.get(UNSENT_KEY) ?? ""
  first.remove("one")
  // A write that did not see the mark yet: the draft stays gone.
  storage.set(UNSENT_KEY, sent)
  tell()
  expect(second.read("one")).toBeNull()

  first.write("two", fields("Fix the header"))
  second.write("two", fields(""))
  first.remove("two")
  clock.now += 1000
  second.write("two", fields("Fix the footer"))
  tell()
  expect(second.read("two")?.text).toBe("Fix the footer")
})

test("refused words go to storage later, but not over newer ones", async () => {
  const kept = memoryStorage()
  let full = false
  const { open } = device({
    get: kept.get,
    set: (key, value) => {
      if (!full) kept.set(key, value)
    },
  })
  const [first, second] = [await open(), await open()]
  for (const id of ["again", "newer"]) first.write(id, fields("Old words"))
  full = true
  for (const id of ["again", "newer"]) first.write(id, fields("Refused words"))
  full = false
  second.write("newer", fields("Newest words"))
  // The page closes: it writes the same words again.
  first.write("again", fields("Refused words"))

  const later = await open()
  expect(later.read("again")?.text).toBe("Refused words")
  expect(later.read("newer")?.text).toBe("Newest words")
})
