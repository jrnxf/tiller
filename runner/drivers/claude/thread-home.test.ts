// The remove and the read of the own folder of a thread (runner issue 29, case 2). The
// runner removes the folder itself, so it takes a link away as the entry
// alone.
import { expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeThreadHome, readThreadHome, removeThreadHome } from "./thread-home"

const thread = "0b7f3c1e-5d2a-4c8b-9e6f-1a2b3c4d5e6f"

test("the remove takes links away as entries and keeps each entry outside the folder", async () => {
  const root = mkdtempSync(join(tmpdir(), "thread-home-"))
  try {
    const data = join(root, "app", "data")
    mkdirSync(data, { recursive: true })
    const other = join(root, "other")
    mkdirSync(join(other, "kept"), { recursive: true })
    symlinkSync(other, join(makeThreadHome(data, thread), "entry"))
    await removeThreadHome(data, thread)
    expect(existsSync(join(root, "app", "homes", thread))).toBe(false)
    symlinkSync(other, join(root, "app", "homes", thread))
    await removeThreadHome(data, thread)
    expect(existsSync(join(root, "app", "homes", thread))).toBe(false)
    expect(existsSync(join(other, "kept"))).toBe(true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// Bug: a link in the folder of a chat makes the runner count, and so reveal,
// files outside it.
test("the file count of a chat folder follows no link out of the folder", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "thread-home-")))
  try {
    const data = join(root, "app", "data")
    mkdirSync(data, { recursive: true })
    const other = join(root, "other")
    mkdirSync(other)
    writeFileSync(join(other, "secret"), "s")
    expect(await readThreadHome(data, thread)).toBeNull()
    const home = makeThreadHome(data, thread)
    mkdirSync(join(home, "notes"))
    writeFileSync(join(home, "notes", "a.md"), "a")
    writeFileSync(join(home, ".b"), "b")
    symlinkSync(other, join(home, "folder-link"))
    symlinkSync(join(other, "secret"), join(home, "file-link"))
    expect(await readThreadHome(data, thread)).toEqual({ path: home, files: 2 })
    expect(await readThreadHome(data, thread, 1)).toEqual({
      path: home,
      files: 1,
      more: true,
    })
    rmSync(home, { recursive: true })
    symlinkSync(other, home)
    expect(await readThreadHome(data, thread)).toBeNull()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
