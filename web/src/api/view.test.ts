import { describe, expect, test } from "bun:test"

import { resultLink, startedLabel, toViewAgent } from "./view"

import type { ApiPlaceholder } from "@platform/http/api-types"

describe("toViewAgent", () => {
  test("a placeholder is not set up", () => {
    const placeholder: ApiPlaceholder = {
      kind: "placeholder",
      file: "agents/coding-agent.ts",
      id: "coding-agent",
      description: "Writes code",
      order: 4,
    }
    const agent = toViewAgent(placeholder)
    expect(agent.setup).toBe(false)
  })
})

describe("startedLabel", () => {
  test("the time alone on this day, a weekday in the week, a date outside it", () => {
    expect(startedLabel("2026-11-27", "14:17", "2026-11-27")).toBe("14:17")
    expect(startedLabel("2026-11-26", "16:05", "2026-11-27")).toBe("Thu 16:05")
    expect(startedLabel("2026-11-21", "09:00", "2026-11-27")).toBe("Sat 09:00")
    expect(startedLabel("2026-11-20", "09:00", "2026-11-27")).toBe(
      "20 Nov 09:00",
    )
    expect(startedLabel("2026-11-28", "07:00", "2026-11-27")).toBe("Sat 07:00")
  })
})

// The bug: a result link that is no pull request shows as "PR #undefined",
// or a link to another page of a pull request loses its number.
describe("resultLink", () => {
  test("names the number of a pull request, and any other link plainly", () => {
    expect(resultLink(null)).toBeNull()
    expect(resultLink("https://github.com/example/harbor/pull/18")).toEqual({
      url: "https://github.com/example/harbor/pull/18",
      chip: "PR #18",
      open: "Open PR #18",
    })
    expect(
      resultLink("https://github.com/example/harbor/pull/18/files")?.chip,
    ).toBe("PR #18")
    for (const url of [
      "https://github.com/example/harbor/pulls",
      "https://github.com/example/harbor/pull/18abc",
      "https://example.com/github.com/a/b/pull/18",
    ]) {
      expect(resultLink(url)).toEqual({ url, chip: "Link", open: "Open link" })
    }
  })
})
