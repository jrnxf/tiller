import { expect, test } from "bun:test"

import { readRequestVersion } from "./version"

// Bug: a source takes a request from an app of another protocol version, so
// the app misreads the stream with no word to the owner (spec 5.10).
test("a source takes a request of a version that it does not speak", () => {
  const range = { min: 2, max: 3 }
  const of = (value: string | null) => readRequestVersion(value, range)

  expect(readRequestVersion(new Headers(), { min: 1, max: 1 })).toEqual({
    ok: true,
    version: 1,
  })
  expect(
    readRequestVersion(new Headers({ "protocol-version": "3" }), range),
  ).toEqual({ ok: true, version: 3 })

  expect(of(null)).toMatchObject({ ok: false, update: "app" })
  expect(of("1")).toMatchObject({ ok: false, update: "app" })
  expect(of("1")).toHaveProperty(
    "message",
    expect.stringContaining("update the app"),
  )
  expect(of("4")).toMatchObject({ ok: false, update: "server" })
  expect(of("4")).toHaveProperty(
    "message",
    expect.stringContaining("update the server"),
  )
  for (const garbage of ["", "two", "2.0", "02", "-2", "0"]) {
    expect(of(garbage)).toMatchObject({ ok: false, update: "header" })
  }
})
