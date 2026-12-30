import { describe, expect, test } from "bun:test"

import { textChunks } from "./long-text"

// The bug: a long output in chunks loses or doubles a line at a chunk edge,
// so the screen, find in page and a copy differ from the output.
describe("textChunks", () => {
  const lines = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      index % 7 === 0 ? "" : `line ${index}`,
    )

  test.each([
    ["no line end at the end", lines(1000).join("\n")],
    ["a line end at the end", `${lines(1000).join("\n")}\n`],
    [
      "empty lines at the chunk edges",
      lines(801).join("\n").replaceAll("line 199", ""),
    ],
    ["a chunk edge at the end", `${lines(600).join("\n")}\n`],
  ])("the chunks put together are the text: %s", (_, text) => {
    const chunks = textChunks(text)
    expect(chunks).not.toBeNull()
    expect(chunks?.join("")).toBe(text)
    for (const chunk of chunks?.slice(0, -1) ?? []) {
      expect(chunk.endsWith("\n")).toBe(true)
    }
  })
})
