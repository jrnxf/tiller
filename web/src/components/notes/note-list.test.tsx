import { type ThreadEntry } from "@jrnxf/tiller/chat/client"
import { userMessageEventSchema } from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import { bubbleNotes } from "./note-list"

// A log as the stream gives it: an answer in turn 1, then a message with
// three notes. The answer of seq 1 is out of the loaded range.
const message = userMessageEventSchema.parse({
  type: "user.message",
  text: "Look at these",
  notes: [
    {
      id: "a",
      text: "Why this?",
      on: {
        kind: "text",
        seq: 2,
        start: 0,
        end: 9,
        quote: "The queue",
        prefix: "",
        suffix: " writes",
      },
    },
    {
      id: "b",
      text: "",
      on: {
        kind: "text",
        seq: 1,
        start: 4,
        end: 30,
        quote: "an older answer, long gone",
        prefix: "",
        suffix: "",
      },
    },
    {
      id: "c",
      text: "Round the corner",
      on: { kind: "shape", quote: "the red box", points: [1, 2, 3] },
    },
  ],
})

const entries: ThreadEntry[] = [
  {
    seq: 2,
    at: null,
    turn: "t1",
    event: { type: "step.end", step: 1, text: "The queue writes it." },
  } as ThreadEntry,
  { seq: 3, at: null, turn: "t2", event: message },
]

// Bug: a note whose target is gone, or whose kind this reader does not know,
// loses its copy or offers a click that goes nowhere (notes rules 1 and 3).
test("a gone target or an unknown kind loses its copy, or can be clicked", () => {
  const rows = bubbleNotes(message.notes ?? [], entries, [{ id: "t1" }])
  expect(rows.map((r) => [r.number, r.copy, r.target !== null])).toEqual([
    [1, "The queue", true],
    [2, "an older answer, long gone", false],
    [3, "the red box", false],
  ])
})
