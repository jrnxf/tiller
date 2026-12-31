import { expect, test } from "bun:test"

import { RepositoryRefusal } from "./repositories"
import { needsTrust, trustFolder, type TrustOutcome } from "./trust"

// The risk: the hooks of a repository run on the first turn of a folder
// that the owner never trusted, or a folder inside a trusted one asks again.
test("a thread starts in a folder the owner never trusted", () => {
  expect(needsTrust("/home/user/code/app", [])).toBe(true)

  const trusted = ["/home/user/code/"]
  expect(needsTrust("/home/user/code", trusted)).toBe(false)
  expect(needsTrust("/home/user/code/app", trusted)).toBe(false)
  // A sibling with the same start of its name is not inside.
  expect(needsTrust("/home/user/codex", trusted)).toBe(true)
  expect(needsTrust("/home/user", trusted)).toBe(true)
  // A `..` that leaves the trusted folder is not inside it.
  expect(needsTrust("/home/user/code/../secrets", trusted)).toBe(true)
  expect(needsTrust("/home/user/code/app/../web", trusted)).toBe(false)
})

// The risk: "Trust and start" sends `thread.create` that the runner then
// refuses, because the mark never reached it, or it sends one after the
// runner refused the mark (thread screens issue 12, item 3).
test("a thread starts in a folder that the runner refused to trust", async () => {
  const refuse =
    (status: number, code: string, message = code) =>
    () =>
      Promise.reject(new RepositoryRefusal(status, code, message))
  const cases: {
    add: () => Promise<unknown>
    kind: TrustOutcome["kind"]
  }[] = [
    { add: () => Promise.resolve(), kind: "start" },
    // An older runner, with no list and no mark.
    { add: refuse(404, "path_unknown"), kind: "start" },
    { add: refuse(400, "folder_missing"), kind: "close" },
    { add: refuse(400, "folder_too_wide", "too wide"), kind: "stay" },
    { add: refuse(400, "folder_private", "holds keys"), kind: "stay" },
    { add: refuse(400, "body_invalid"), kind: "close" },
    { add: refuse(503, "runner_unreachable"), kind: "close" },
    { add: refuse(504, "runner_timeout"), kind: "close" },
    // The bridge did not answer at all.
    { add: () => Promise.reject(new TypeError("fetch failed")), kind: "close" },
  ]
  for (const { add, kind } of cases) {
    const outcome = await trustFolder("/home/user/code/app", add)
    expect(outcome.kind).toBe(kind)
  }
  expect(
    await trustFolder(
      "/home/user",
      refuse(400, "folder_too_wide", "/home/user cannot be trusted."),
    ),
  ).toEqual({ kind: "stay", message: "/home/user cannot be trusted." })
})
