import { expect, test } from "bun:test"

import { pageOf, wayOut } from "./pages"

const at = (path: string, reviewed?: string) =>
  wayOut(`https://studio.example.com${path}`, reviewed)

// The bug: a page opens the web version of a thread inside the app, or a page
// that the owner opened closes at once.
test("a page leaves only for an address that has a screen in the app", () => {
  for (const page of ["automations", "board", "usage", "review"]) {
    expect(at(pageOf(page, "t1")?.path ?? "/", "t1")).toBeNull()
  }
  expect(at("/automations/new")).toBeNull()
  expect(at("/threads/new")).toEqual({ to: "new-thread" })
  expect(at("/threads/t2?machine=studio")).toEqual({
    to: "thread",
    thread: "t2",
  })
  // The web review closes to its thread, which is under the screen already.
  expect(at("/threads/t1", "t1")).toEqual({ to: "leave" })
  // A broken address stays with the web app, which says what is wrong.
  expect(at("/threads/%")).toBeNull()
  // The web app closes Usage to its first page.
  expect(at("/")).toEqual({ to: "leave" })
})
