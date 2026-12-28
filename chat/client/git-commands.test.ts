import { expect, test } from "bun:test"

import {
  beforeRows,
  commandParts,
  readGitCommands,
  type CommandPart,
} from "./git-commands"

import type { GitCommand } from "../protocol"

const shown = (parts: CommandPart[]) =>
  parts.map((part) => (part.hidden ? `[${part.text}]` : part.text)).join("")

// The risk: an older runner answers 404, and the page shows an approve action
// that cannot work.
test("a source with no approval path gives no list", async () => {
  const answer = (status: number) => () =>
    Promise.resolve(new Response(null, { status }))
  expect(await readGitCommands(answer(404), "/home/user/app")).toBeNull()
  await expect(readGitCommands(answer(500), "/home/user/app")).rejects.toThrow()
})

// The risk: a zero-width, a bidi or a control character makes a command
// read as safe, and the owner approves a text that they did not see.
test("each character that a reader cannot see shows as its code", () => {
  expect(shown(commandParts("bun pager.ts\u200b; rm -rf ~"))).toBe(
    "bun pager.ts[\\u200B]; rm -rf ~",
  )
  expect(shown(commandParts("a\u202Eb\tc\u00a0d\re"))).toBe(
    "a[\\u202E]b[\\u0009]c[\\u00A0]d[\\u000D]e",
  )
  // A plain space and a line break are what they look like.
  expect(shown(commandParts("git log\n  --oneline"))).toBe(
    "git log\n  --oneline",
  )
})

// The risk: a changed command shows as new, so the owner cannot see what
// changed since their yes.
test("a changed text shows what it adds to the text approved before", () => {
  const added = commandParts(
    "bun scripts/pager.ts --color --wrap 100",
    "bun scripts/pager.ts --color",
  )
    .filter((part) => part.added)
    .map((part) => part.text)
    .join("")
  expect(added).toBe("--wrap 100")

  const command: GitCommand = {
    key: "core.pager",
    file: "/home/user/app/.git/config",
    value: "bun scripts/pager.ts --color --wrap 100",
    state: "new",
    approvedAt: null,
    files: [],
    placeholders: [],
    unread: false,
    before: ["bun scripts/pager.ts --color"],
  }
  const approval = {
    id: "a1",
    file: command.file,
    key: command.key,
    value: "bun scripts/pager.ts --color",
    approvedAt: 1000,
  }
  expect(beforeRows(command, [approval])).toEqual([
    { value: "bun scripts/pager.ts --color", approvedAt: 1000 },
  ])
  // The same text under another key is not the text approved before.
  expect(beforeRows(command, [{ ...approval, key: "core.editor" }])).toEqual([
    { value: "bun scripts/pager.ts --color", approvedAt: null },
  ])
})
