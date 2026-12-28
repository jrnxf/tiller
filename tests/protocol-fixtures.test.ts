// The fixtures of the protocol (thread protocol spec 5.10 and 9): each line
// of each file under `tests/fixtures/protocol` passes or fails as the name
// of its file says. The same files serve a client in another language.

import {
  checkEvent,
  commandSchema,
  entrySchema,
  fileAnswerSchema,
  followEntries,
  historyPageSchema,
  lastSeq,
  receiptSchema,
  runnerSettingsPatchSchema,
  runnerSettingsSchema,
  searchAnswerSchema,
  sourceInfoSchema,
  threadSummarySchema,
} from "@jrnxf/tiller/chat/protocol"
import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import type { z } from "zod"

const dir = join(import.meta.dir, "fixtures", "protocol")

const schemas: Record<string, z.ZodType> = {
  entries: entrySchema,
  commands: commandSchema,
  receipts: receiptSchema,
  summaries: threadSummarySchema,
  info: sourceInfoSchema,
  settings: runnerSettingsSchema,
  "settings-patch": runnerSettingsPatchSchema,
  history: historyPageSchema,
  search: searchAnswerSchema,
  "file-list": fileAnswerSchema,
}

function lines(file: string): unknown[] {
  return readFileSync(join(dir, file), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as unknown)
}

const files = readdirSync(dir)
  .filter((file) => file.endsWith(".jsonl"))
  .toSorted()

// Bug: the schema accepts a message that it must refuse, or refuses one that
// it must take, so a client that tests against these files proves nothing.
describe("a message that the schema must refuse passes", () => {
  for (const file of files) {
    const kind = file.split(".")[0] ?? ""
    const outcome = file.slice(0, -".jsonl".length).split(".").at(-1)
    test(file, () => {
      const messages = lines(file)
      expect(messages.length).toBeGreaterThan(0)
      const results: string[] = messages.map((message) => {
        if (kind === "events") {
          const status = checkEvent(message).status
          return status === "known" ? "valid" : status
        }
        const schema = schemas[kind]
        if (schema === undefined) throw new Error(`No schema for ${file}`)
        return schema.safeParse(message).success ? "valid" : "invalid"
      })
      expect(results).toEqual(results.map(() => outcome ?? ""))
    })
  }

  // Bug: a reader drops or changes a field of a message that it passes, so
  // a reader that stores the parsed message loses a newer field (rule 7).
  test("parsing a valid fixture preserves every field, including newer ones", () => {
    for (const file of files.filter((name) => name.endsWith(".valid.jsonl"))) {
      const schema = schemas[file.split(".")[0] ?? ""]
      if (schema === undefined) continue
      for (const message of lines(file)) {
        expect(schema.parse(message)).toStrictEqual(message)
      }
    }
  })

  test("each kind has a valid file and an invalid file", () => {
    for (const kind of ["events", ...Object.keys(schemas)]) {
      expect(files).toContain(`${kind}.valid.jsonl`)
      expect(files).toContain(`${kind}.invalid.jsonl`)
    }
    expect(files).toContain("events.unknown.jsonl")
  })
})

// Bug: a reader stops, or throws, at an event type from a newer runner, so
// the thread of an older app freezes at that entry. The saved copy
// of a device keeps each entry, unknown ones too, and moves on to the last
// one.
test("a reader stops at an event type that it does not know", () => {
  const entries = lines("entries.unknown-event.valid.jsonl").map((line) =>
    entrySchema.parse(line),
  )
  const move = followEntries(null, {
    type: "entries",
    thread: "5b0c3e9a-1f2d-4c6b-8a7e-9d0f1e2a3b4c",
    log: "log-1",
    entries,
  })
  if (move.kind !== "followed") throw new Error(`refused: ${move.reason}`)
  expect(move.added).toEqual(entries)
  expect(lastSeq(move.copy)).toBe(5)
  const skipped = entries
    .filter((entry) => checkEvent(entry.event).status === "unknown")
    .map((entry) => entry.seq)
  expect(skipped).toEqual([3])
})
