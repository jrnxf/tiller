import { expect, test } from "bun:test"

import {
  dashOf,
  placeAt,
  plainText,
  railSize,
  shownPlaces,
} from "./message-rail"

import type { ThreadTurn } from "@jrnxf/tiller/chat/client"

// The bug: in a long thread the dashes run together, or a click on the last
// dash does not reach the last message.
test("a long thread shares dashes, and each message keeps a place", () => {
  const { dashes } = railSize(400, 700)
  expect(dashes).toBeLessThan(400)
  expect(dashOf(0, 400, dashes)).toBe(0)
  expect(dashOf(399, 400, dashes)).toBe(dashes - 1)
  expect(placeAt(1.2, 400)).toBe(399)
  expect(placeAt(0, 400)).toBe(0)
})

// The bug: while the view shows a turn that a task started, no dash is
// bright, so the rail does not say where the owner is.
test("a turn with no message marks the message before it", () => {
  const turn = (id: string, messages: number) =>
    ({
      id,
      messages: Array.from({ length: messages }),
    }) as unknown as ThreadTurn
  const turns = [turn("task", 0), turn("a", 1), turn("b", 0), turn("c", 2)]
  expect([...shownPlaces(turns, new Map(), ["task"])]).toEqual([])
  expect([...shownPlaces(turns, new Map(), ["b"])]).toEqual([0])
  expect([...shownPlaces(turns, new Map(), ["b", "c"])]).toEqual([0, 1])
})

test("the card shows an answer with no Markdown marks", () => {
  expect(
    plainText(
      "**Done.** See [the list](x.md).\n\n- `a` first\n- b\n\n<!-- c -->",
    ),
  ).toBe("Done. See the list. a first b")
})
