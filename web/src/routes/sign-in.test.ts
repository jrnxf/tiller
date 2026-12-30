// The page after a sign-in (sign-in issue 05). The bug: the sign-in page
// shows at any path of the machine, and the page after the sign-in comes from
// that path. A link to a path such as `//evil.example/x` would then send the
// owner to another host, as an open redirect.

import { expect, test } from "bun:test"

import { pageAfter } from "./sign-in"

const origin = "https://tiller.example.com"

function after(path: string): string {
  const url = new URL(origin)
  const [pathname = "", search = ""] = path.split(/(?=\?)/)
  return pageAfter({ origin: url.origin, pathname, search })
}

test("a sign-in sends the browser to another host", () => {
  for (const path of [
    "//evil.example/x",
    "/\\evil.example/x",
    "\\\\evil.example/x",
    // The dot goes, and `//evil.example/x` is left.
    "/.//evil.example/x",
  ]) {
    const page = new URL(after(path))
    expect([path, page.origin]).toEqual([path, origin])
    expect(page.pathname.startsWith("//")).toBe(false)
  }
  for (const path of ["//evil.example/x", "/\\evil.example/x"]) {
    expect([path, after(path)]).toEqual([path, `${origin}/`])
  }

  // The pairing link goes home, and each other page of the machine comes back.
  expect(after("/pair")).toBe(`${origin}/`)
  expect(after("/settings?tab=phone")).toBe(`${origin}/settings?tab=phone`)
})
