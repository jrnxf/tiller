// The tail read and the history pages of a thread view (thread protocol
// 5.13, 5.14 and 5.24, item 1), on the fake source: the log of the view
// opens with the last 2 turns, then loads the pages back to `seq` 1.
import {
  initialThreadLog,
  reduceThreadLog,
  threadTurns,
  type ThreadLog,
} from "@jrnxf/tiller/chat/client"
import { expect, test } from "bun:test"

import { createFakeSource } from "./fake-source"
import {
  ago,
  message,
  MODEL,
  result,
  run,
  runStart,
  type FakeFixture,
  type Line,
} from "./fake-source/fixtures/lines"
import { makeProtocolClient, type ProtocolFetch } from "./protocol-client"

const ID = "7d3f9a12-6b4e-4c8d-9e1f-2a5b8c7d6e40"

/** 30 turns. Turn 28 stops, and its `result` comes after turn 29 starts. */
function lines(): Line[] {
  const out: Line[] = []
  for (let n = 1; n <= 30; n++) {
    const turn = `t${n}`
    const at = ago(60 - n)
    if (n !== 29) out.push(message(turn, at, `Turn ${n}.`))
    out.push(runStart(turn, at), ...run(turn, n, `bun test ${n}`, at - 500))
    if (n === 28) {
      out.push(
        {
          turn,
          ago: at - 900,
          event: { type: "run.cancel", from: "running", step: n },
        },
        message("t29", at - 900, "Turn 29."),
        result(turn, at - 901, "error"),
      )
    } else {
      out.push(result(turn, at - 1000))
    }
  }
  return out
}

const fixture: FakeFixture = {
  id: ID,
  start: {
    title: "Thirty turns",
    place: { repository: "example/race-timer" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: lines(),
}

/** The log of the view, from a stream that ends at its `live` frame. */
async function open(send: ProtocolFetch): Promise<ThreadLog> {
  const controller = new AbortController()
  let log = initialThreadLog()
  for await (const frame of makeProtocolClient(send)
    .thread(ID)
    .subscribe(null, controller.signal)) {
    log = reduceThreadLog(log, { type: "frame", frame })
    if (frame.type === "live") break
  }
  controller.abort()
  return log
}

// Bug: a stopped turn writes its `result` after the start of the next
// turn, so a tail holds that result with no start of its turn. A log that
// puts a page before the tail and does not build the turn again from all
// its entries shows the result as a turn of its own, or not at all.
test("a late result of a stopped turn shows under the wrong turn", async () => {
  const source = createFakeSource({ fixtures: [fixture], now: 1_000_000 })
  const send: ProtocolFetch = (request) => source.fetch(request)
  // A source that does not know `tail` sends the whole log.
  const whole = await open((request) => {
    const url = new URL(request.url)
    url.searchParams.delete("tail")
    return source.fetch(new Request(url, request))
  })
  expect(whole.before).toBeNull()

  let log = await open(send)
  expect(log.before).not.toBeNull()
  expect(log.earlier).toBe(28)
  // The tail holds the late result of turn 28, and hides that turn.
  expect(log.entries.some((e) => e.turn === "t28")).toBe(true)
  const now = 1_000_000
  expect(threadTurns({ log, now }).map((turn) => turn.id)).toEqual([
    "t29",
    "t30",
  ])

  const client = makeProtocolClient(send)
  const counts: number[] = []
  for (let from = log.before; from !== null; from = log.before) {
    const page = await client.history(ID, from)
    log = reduceThreadLog(log, { type: "page", from, page })
    counts.push(log.earlier)
  }
  expect(counts).toEqual([23, 18, 13, 8, 3, 0])
  expect(log.entries).toEqual(whole.entries)
  expect(log.turns.get("t28")).toEqual(whole.turns.get("t28"))
  expect(threadTurns({ log, now })).toEqual(threadTurns({ log: whole, now }))
})
