import { expect, test } from "bun:test"

import { HOST_RUNNER } from "../../protocol"
import { listStream } from "./list-stream"
import { summary } from "./summaries.fixtures"

import type { ThreadRow } from "./gaps"

// Bug: a host thread that left the list of the hub while the stream was
// down stayed in the list after a cursor reconnect. A host thread has no
// change number, so the hub sends no `thread.gone` for it after a cursor.
// It sends each host thread again before `live` instead (hub copy spec
// 5.14), and the list drops a host row that the connect did not send.
test("a cursor reconnect drops a host row that left while the stream was down", () => {
  let rows = new Map<string, ThreadRow>()
  const stream = listStream("exclude", {
    get: () => rows,
    set: (next) => {
      rows = next
    },
  })
  const stays = summary({ runner: HOST_RUNNER, title: "Stays" })
  const leaves = summary({ runner: HOST_RUNNER, title: "Leaves" })
  const copy = summary({ title: "Copy" })
  const titles = () => [...rows.values()].map((row) => row.title).toSorted()

  stream.connect()
  stream.apply({ type: "thread", summary: copy, cursor: "1" })
  stream.apply({ type: "thread", summary: stays, cursor: null })
  stream.apply({ type: "thread", summary: leaves, cursor: null })
  stream.apply({ type: "profiles" })
  stream.apply({ type: "live" })
  expect(stream.cursor).toBe("1")

  // A connect whose host read failed sends no host frame: the rows stay.
  stream.connect()
  stream.apply({ type: "live" })
  expect(titles()).toEqual(["Copy", "Leaves", "Stays"])

  // The connect after the cursor: no copy changed, and one host thread left.
  stream.connect()
  stream.apply({ type: "thread", summary: stays, cursor: null })
  stream.apply({ type: "profiles" })
  expect(rows.has(leaves.id)).toBe(true)
  stream.apply({ type: "live" })
  expect(titles()).toEqual(["Copy", "Stays"])
})
