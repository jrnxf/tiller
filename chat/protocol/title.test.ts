import { expect, test } from "bun:test"

import { threadUpdateSchema } from "./commands"
import { firstLine, plainTitle, TITLE_MAX, titleLength } from "./title"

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

// Bug: Rename counted most emoji as two, so it refused a name of 61, and the
// first line of a message was cut in the middle of one.
test("a title counts an emoji as two characters", () => {
  const command = {
    id: "3c8e1f52-5a47-4b0e-8d36-7a1c9e2b4f60",
    thread: "0b9f5c1e-8c0e-4f43-9a51-3f1f1d6c2a10",
    type: "thread.update",
  }
  const longest = "🚀".repeat(TITLE_MAX)
  expect(titleLength(longest)).toBe(TITLE_MAX)
  expect(firstLine(longest)).toBe(longest)
  expect(firstLine(`${longest}🚀`)).toBe(`${"🚀".repeat(TITLE_MAX - 1)}…`)
  // The runner takes each name that the dialog takes, and no longer one.
  expect(
    threadUpdateSchema.safeParse({ ...command, title: longest }).success,
  ).toBe(true)
  expect(
    threadUpdateSchema.safeParse({ ...command, title: `${longest}🚀` }).success,
  ).toBe(false)
})
