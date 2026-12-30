import { expect, test } from "bun:test"

import { slugify } from "./index.ts"

test("strips accents and edge dashes", () => {
  expect(slugify("  Crème Brûlée! ")).toBe("creme-brulee")
})
