import { expect, test } from "bun:test"

import { firstLine, plainTitle } from "./title"

test("a reference in the first message exposes Markdown and cuts off the rest of the thread title", () => {
  const url = "tiller://threads/5b0c3e9a-1f2d-4c6b-8a7e-9d0f1e2a3b4c"
  expect(
    firstLine(
      `Read [A short thread](${url}) and [Plan \\] B](${url}) before starting`,
    ),
  ).toBe("Read A short thread and Plan ] B before starting")
  expect(firstLine("Fix [a.png](tiller://files/abc123) now")).toBe(
    "Fix a.png now",
  )
  // The bold marks go, but not from the name of a file.
  expect(firstLine("**Fix** [__init__.py](tiller://files/abc123)")).toBe(
    "Fix __init__.py",
  )
})

// Bug: the header, the rows and a question showed the marks: "Fix the
// `deploy` script".
test("a title shows the backticks of its code spans", () => {
  expect(plainTitle("Fix the `deploy` script")).toBe("Fix the deploy script")
  expect(plainTitle("Escape `` a`b `` in the parser")).toBe(
    "Escape a`b in the parser",
  )
  // A title that was cut in a span keeps its one mark.
  expect(plainTitle("Run `bun te…")).toBe("Run `bun te…")
  expect(plainTitle(" ")).toBeNull()
})
