import { expect, test } from "bun:test"

import { COPY_REFUSAL, type EntryBatch, followEntries } from "./copy"

import type { Entry, Log } from "./thread"

const thread = "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b"

const entry = (seq: number, text = "hi"): Entry => ({
  seq,
  at: 1_000 + seq,
  event: { type: "user.message", text },
})

const log = (id: string, ...seqs: number[]): Log => ({
  id,
  entries: seqs.map((seq) => entry(seq)),
})

const batch = (id: string, entries: Entry[]): EntryBatch => ({
  type: "entries",
  thread,
  log: id,
  entries,
})

// Bug: a batch is lost, the next one arrives, and the phone shows
// a thread with entries missing in the middle while the machine is off.
test("a copy that missed a batch holds a log with a hole", () => {
  const copy = log("log-1", 1, 2, 3)
  const move = followEntries(copy, batch("log-1", [entry(6), entry(7)]))

  expect(move).toMatchObject({
    kind: "followed",
    copy,
    added: [],
  })

  // A batch with a gap inside it is refused, and the copy stays.
  const gap = followEntries(copy, batch("log-1", [entry(4), entry(6)]))
  expect(gap).toMatchObject({
    kind: "refused",
    copy,
    reason: { code: COPY_REFUSAL.notInOrder },
  })
})

// Bug: a runner builds a log again under a new id, and the device keeps the
// old entries, so a phone shows the old transcript, or the old one with new
// entries after it.
test("a runner that built its log again leaves an old copy on the device", () => {
  const old = log("log-1", 1, 2, 3, 4, 5)

  // A batch of the new log replaces the old copy.
  const fresh = followEntries(old, batch("log-2", [entry(1), entry(2)]))
  expect(fresh).toMatchObject({
    kind: "followed",
    copy: log("log-2", 1, 2),
    dropped: true,
  })

  // An entry that differs from the copy at the same place, in the same log.
  const differs = followEntries(
    old,
    batch("log-1", [entry(5, "changed"), entry(6)]),
  )
  expect(differs).toMatchObject({
    kind: "followed",
    copy: { id: "log-1", entries: [] },
    dropped: true,
  })
})
