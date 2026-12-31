import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { holdsGrant } from "./steady"

const root = realpathSync(mkdtempSync(join(tmpdir(), "steady-")))

// Bug: Codex keeps a grant for the text of the folder, so a thread folder
// that is a link takes the grant to another repository when the link moves.
test("a lasting Codex grant holds in a folder that is a link", async () => {
  const own = join(root, "own")
  mkdirSync(own)
  symlinkSync(own, join(root, "link"))

  expect(await holdsGrant(own)).toBe(true)
  expect(await holdsGrant(join(root, "link"))).toBe(false)
  expect(await holdsGrant(`${own}/`)).toBe(false)
})
