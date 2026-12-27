import { expect, test } from "bun:test"

import { createDb } from "./pool"

test("an error on an idle client is reported and does not crash", async () => {
  const seen: Error[] = []
  const db = createDb("postgres://user:pw-secret@192.0.2.1:5432/tiller", {
    onError: (error) => seen.push(error),
  })
  try {
    db.pool.emit("error", new Error("idle client lost"))
    expect(seen.map((error) => error.message)).toEqual(["idle client lost"])
  } finally {
    await db.close()
  }
})

test("without a callback the error is logged without the connection string", async () => {
  const db = createDb("postgres://user:pw-secret@192.0.2.1:5432/tiller")
  const logged: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => void logged.push(args)
  try {
    expect(() =>
      db.pool.emit("error", new Error("idle client lost")),
    ).not.toThrow()
  } finally {
    console.error = original
    await db.close()
  }
  expect(JSON.stringify(logged)).toContain("idle client lost")
  expect(JSON.stringify(logged)).not.toContain("pw-secret")
})
