import { describe, expect, test } from "bun:test"

import { defaultSets, readRows, rowFields } from "./sidebar-rows"

describe("readRows", () => {
  // The bug: a kept layout with a field two times, or in a place that takes no
  // field, draws a broken row, and the owner cannot take the field out.
  test("a broken kept layout gives each known field once, where it fits", () => {
    const { sets } = readRows(
      JSON.stringify({
        sets: {
          "3": {
            lines: {
              project: { left: ["agent", "agent", "gone"], right: ["latest"] },
              title: { left: ["time"], right: ["agent", "branch"] },
              details: { left: ["latest"], right: 4 },
            },
            full: { agent: "yes", branch: true },
          },
        },
      }),
    )
    expect(sets["3"].lines).toEqual({
      project: { left: ["agent"], right: [] },
      title: { left: [], right: ["branch"] },
      details: { left: ["latest"], right: [] },
    })
    expect(Object.keys(sets["3"].full)).toEqual(rowFields.map(({ id }) => id))
    expect(sets["3"].full.agent).toBe(false)
    expect(sets["3"].full.branch).toBe(true)
  })

  test("a layout of the old shape gives the default fields", () => {
    const old = { places: { machine: "above" }, full: { machine: true } }
    const rows = readRows(JSON.stringify({ lines: "3", sets: { "3": old } }))
    expect(rows.lines).toBe("3")
    expect(rows.sets).toEqual(defaultSets)
  })
})
