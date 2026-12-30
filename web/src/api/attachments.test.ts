import { expect, test } from "bun:test"

import { uniqueName } from "./attachments"

test("two pasted images have one name, so the text cannot say which one it means", () => {
  expect(uniqueName("image.png", [])).toBe("image.png")
  expect(uniqueName("image.png", ["image.png"])).toBe("image 2.png")
  expect(uniqueName("image.png", ["image.png", "image 2.png"])).toBe(
    "image 3.png",
  )
  expect(uniqueName("Makefile", ["Makefile"])).toBe("Makefile 2")
  expect(uniqueName(".env", [".env"])).toBe(".env 2")
})
