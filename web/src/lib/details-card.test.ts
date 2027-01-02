import { describe, expect, test } from "bun:test"

import { firstCard, putLine, readCard } from "./details-card"

describe("readCard", () => {
  test("keeps the choices of the owner over a version that knows other lines", () => {
    // Risk: a kept layout of another version draws a line that is not there,
    // or hides a part of the card with no way to get it back.
    const own = putLine(firstCard, "server", null)
    const kept = {
      order: ["usage", "gone", "work", "usage"],
      lines: { ...own.lines, work: ["pr", "gone", "model", "pr"] },
      forms: { pr: 1, meters: 7, gone: 1 },
    }
    expect(readCard(JSON.parse(JSON.stringify(kept)))).toEqual({
      order: ["usage", "work", "place", "kids"],
      lines: { ...own.lines, work: ["pr"] },
      forms: { pr: 1 },
    })
    expect(readCard("broken")).toEqual(firstCard)
  })
})
