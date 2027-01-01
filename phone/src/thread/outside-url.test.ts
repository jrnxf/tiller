import { expect, test } from "bun:test"

import { outsideUrl } from "./outside-url"

test("a link of an agent opens a web page or a mail, and no other app", () => {
  expect(outsideUrl("https://example.com/guide")).toBe(
    "https://example.com/guide",
  )
  expect(outsideUrl("mailto:help@example.com")).toBe("mailto:help@example.com")
  for (const link of [
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "tel:5550100",
    "maps://?q=example",
    "tiller://pair?code=1",
    "file:///etc/hosts",
    "data:text/html,hello",
    "src/login-form.ts:12",
    "/threads/1",
  ]) {
    expect(outsideUrl(link)).toBeNull()
  }
})
