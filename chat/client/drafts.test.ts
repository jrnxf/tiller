import { expect, test } from "bun:test"

import { addDraftNote, draftStore, DRAFTS_KEY, removeDraftNote } from "./drafts"
import { memoryStorage } from "./threads"

import type { NewNote } from "./composer"

// The risk (decision 0013, the test list of the phone): the owner types half
// a message, goes back to the list, opens another thread and comes back, or
// the phone drops the page in the background. The draft must still be there.
test("the draft stays after the owner opens another thread", () => {
  const storage = memoryStorage()
  const drafts = draftStore(storage)
  drafts.write("thread-a", { text: "Check the date header at" })
  drafts.write("thread-b", { text: "Merge it" })
  expect(drafts.read("thread-a").text).toBe("Check the date header at")
  expect(drafts.read("thread-b").text).toBe("Merge it")

  // The page loads again, as after the phone dropped it.
  const later = draftStore(storage)
  expect(later.read("thread-a").text).toBe("Check the date header at")

  // A sent message empties the field, and the draft goes.
  later.write("thread-a", { text: "" })
  expect(draftStore(storage).read("thread-a").text).toBe("")
  expect(draftStore(storage).read("thread-b").text).toBe("Merge it")
})

// The risk: two tabs of the app. A draft that one tab sent must not come
// back when the other tab writes its own draft.
test("a sent draft stays gone when another tab writes", () => {
  const storage = memoryStorage()
  const first = draftStore(storage)
  const second = draftStore(storage)
  first.write("thread-a", { text: "Check the date header at" })
  second.write("thread-b", { text: "Merge it" })
  first.write("thread-a", { text: "" })
  second.write("thread-b", { text: "Merge it now" })
  expect(second.read("thread-a").text).toBe("")
  expect(draftStore(storage).read("thread-a").text).toBe("")
  expect(draftStore(storage).read("thread-b").text).toBe("Merge it now")
})

// The storage was full, and the window hides that. My new words were gone when
// I came back to the thread, and an old draft stood there. They were gone also
// when I made room and then reloaded with no key press.
test("a full storage that says nothing keeps my new words", () => {
  const storage = memoryStorage()
  let full = false
  const drafts = draftStore({
    get: storage.get,
    set: (key, value) => full || storage.set(key, value),
  })
  drafts.write("thread-a", { text: "before" })
  full = true
  drafts.write("thread-a", { text: "before my long new draft" })
  expect(drafts.read("thread-a").text).toBe("before my long new draft")

  full = false
  drafts.flush()
  expect(draftStore(storage).read("thread-a").text).toBe(
    "before my long new draft",
  )
})

const textNote: NewNote = {
  text: "Is this still true after a restart?",
  on: {
    kind: "text",
    seq: 42,
    start: 120,
    end: 163,
    quote: "The queue writes the message from the draft.",
    prefix: "a crash. ",
    suffix: " Then the",
  },
}

const diffNote: NewNote = {
  text: "",
  on: {
    kind: "diff",
    file: "runner/queue/queue.ts",
    side: "new",
    startSide: "old",
    start: 128,
    end: 142,
    source: { seq: 40 },
    lines: "-    const old = 1\n+    const entry = {",
  },
}

// The risk (notes spec 5.7, decision 6 item 5): the owner adds notes, then
// the page loads again. The notes must come back with the same comment and
// the same anchor, each id once, and the text field must hold no marker.
test("a reload drops the notes of a draft", () => {
  const storage = memoryStorage()
  const drafts = draftStore(storage)
  drafts.write("thread-a", { text: "Fix both" })
  // The same id twice from the maker: the draft still gets two ids.
  const ids = ["note-1", "note-1", "note-2"]
  const first = addDraftNote(
    drafts,
    "thread-a",
    textNote,
    () => ids.shift() ?? "",
  )
  const second = addDraftNote(
    drafts,
    "thread-a",
    diffNote,
    () => ids.shift() ?? "",
  )
  expect(first.id).not.toBe(second.id)

  const later = draftStore(storage).read("thread-a")
  expect(later.text).toBe("Fix both")
  expect(later.notes).toEqual([first, second])
  expect(later.notes.map((n) => n.on)).toEqual([textNote.on, diffNote.on])

  // A draft of notes and no text stays too.
  draftStore(storage).write("thread-a", { text: "" })
  expect(draftStore(storage).read("thread-a").notes).toHaveLength(2)
  removeDraftNote(draftStore(storage), "thread-a", first.id)
  removeDraftNote(draftStore(storage), "thread-a", second.id)
  expect(JSON.parse(storage.get(DRAFTS_KEY) ?? "")).toEqual({})
})

// The risk: one stored draft that does not parse (an older build, a hand
// edit) removes the drafts of every other thread at the next write.
test("one bad draft entry drops the drafts of the other threads", () => {
  const storage = memoryStorage()
  storage.set(
    DRAFTS_KEY,
    JSON.stringify({
      "thread-a": { text: "Check the date header at", notes: [] },
      "thread-b": { text: 42 },
    }),
  )
  expect(draftStore(storage).read("thread-a").text).toBe(
    "Check the date header at",
  )
  draftStore(storage).write("thread-c", { text: "Merge it" })
  expect(draftStore(storage).read("thread-a").text).toBe(
    "Check the date header at",
  )
  expect(draftStore(storage).read("thread-c").text).toBe("Merge it")
})
