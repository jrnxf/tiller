import { expect, test } from "bun:test"

import { slugify } from "./slugify.ts"

test("lowercases and joins words with a dash", () => {
  expect(slugify("Hello, World")).toBe("hello-world")
})

test("trims dashes at both ends", () => {
  expect(slugify("  --Hi--  ")).toBe("hi")
})
