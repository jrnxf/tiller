// Bug guarded: a settings link with a detail opens the wrong pane, or Back
// from a section leaves the page under the dialog in place of closing it.
import { describe, expect, test } from "bun:test"

import { parentOf, placeOf, replacesEntry, valueOf } from "./location"

describe("the settings place in the address", () => {
  test("a repository detail keeps its own slash, both ways", () => {
    const place = placeOf("repositories/acme/web")
    expect(place).toEqual({
      kind: "section",
      section: "repositories",
      detail: "acme/web",
    })
    expect(place && valueOf(place)).toBe("repositories/acme/web")
  })

  test("an unknown section opens General, and no value is a closed dialog", () => {
    expect(placeOf("agents")).toEqual({
      kind: "section",
      section: "general",
      detail: null,
    })
    expect(placeOf(undefined)).toBeNull()
  })

  test("Back walks out of a detail, then a section, then closes", () => {
    const detail = placeOf("machines/this-mac")
    if (detail === null) throw new Error("no place")
    const section = parentOf(detail)
    expect(section).toEqual({
      kind: "section",
      section: "machines",
      detail: null,
    })
    if (section === null) throw new Error("no section")
    expect(parentOf(section)).toEqual({ kind: "list" })
    expect(parentOf({ kind: "list" })).toBeNull()
  })

  test("a move between sections replaces the entry, a detail pushes one", () => {
    const general = {
      kind: "section",
      section: "general",
      detail: null,
    } as const
    const usage = { kind: "section", section: "usage", detail: null } as const
    const mac = {
      kind: "section",
      section: "machines",
      detail: "this-mac",
    } as const
    expect(replacesEntry(general, usage)).toBe(true)
    expect(replacesEntry(general, mac)).toBe(false)
    expect(replacesEntry(null, usage)).toBe(false)
  })
})
