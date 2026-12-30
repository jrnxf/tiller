import {
  commandFirst,
  messageParts as parts,
} from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import { linkText, pastedText } from "./thread-reference"

test("pasting a thread title can split a chip or change its link on send", () => {
  const id = "5b0c3e9a-1f2d-4c6b-8a7e-9d0f1e2a3b4c"
  const url = `tiller://threads/${id}`
  const origin = "https://example.org"
  for (const [title, label, escaped] of [
    ["]", "]", "\\]"],
    [")", ")", ")"],
    ["\\", "\\", "\\\\"],
    ["a\nb", "a b", "a b"],
    ["x".repeat(200), "x".repeat(120), "x".repeat(120)],
    ["a](b", "a](b", "a\\](b"],
  ] as const) {
    const markdown = `[${escaped}](${url})`
    expect(linkText({ id, title })).toBe(markdown)
    expect(parts(`See ${markdown}.`)).toEqual([
      "See ",
      { id, title: label },
      ".",
    ])
    const titles = new Map([[id, title]])
    expect(pastedText(url, titles, origin)).toBe(markdown)
    expect(pastedText(`${origin}/threads/${id}`, titles, origin)).toBe(markdown)
  }
  expect(pastedText(url, new Map(), origin)).toBe(url)
  const unknown = `https://example.net/threads/${id}`
  expect(pastedText(unknown, new Map([[id, "Known"]]), origin)).toBe(unknown)
})

test("a file that is attached before a slash command keeps the command from running", () => {
  const a = "[a \\[1\\].png](tiller://files/0a1b)"
  const b = "[b.csv](tiller://files/2c3d)"
  expect(commandFirst(`${a} ${b} /review now`)).toBe("/review now")
  expect(commandFirst(`/review ${a}`)).toBe(`/review ${a}`)
  expect(commandFirst(`See ${a} /review`)).toBe(`See ${a} /review`)
  expect(commandFirst(`${a} is wrong`)).toBe(`${a} is wrong`)
})
