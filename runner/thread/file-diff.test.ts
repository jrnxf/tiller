// The tests of the diff of one changed file (thread protocol spec 5.32). Each
// one reads a git repository of its own in a temp folder.
import { afterEach, expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { LIMIT } from "./change-files"
import { readChanges } from "./changes"
import { DIFF_BYTES, DIFF_ROWS, readFileDiff } from "./file-diff"

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true })
})

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "runner-file-diff-"))
  folders.push(folder)
  return folder
}

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd, stdout: "pipe", stderr: "pipe" },
  )
  if (run.exitCode !== 0)
    throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`)
  return run.stdout.toString()
}

/** A repository with one commit of these files. */
function repository(files: Record<string, string>): string {
  const folder = tempFolder()
  git(folder, "init", "-q", "-b", "main")
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(folder, name), text)
  git(folder, "add", "-A")
  git(folder, "commit", "-q", "-m", "start")
  return folder
}

async function diffOf(folder: string, path: string) {
  const result = await readFileDiff(folder, "uncommitted", path, null)
  if (result.kind !== "diff") throw new Error(JSON.stringify(result))
  return result.diff
}

// The bug: a note on line 40 of the review lands on another line of the file,
// or the review shows a line as changed that did not change.
test("the review shows other changed lines than git diff", async () => {
  const lines = Array.from({ length: 60 }, (_, at) => `line ${at}\n`)
  const edited = lines.with(3, "changed\n").toSpliced(30, 2)
  edited.splice(36, 0, "new\n", "new\n")
  const cases: Record<string, [before: string, after: string]> = {
    "edit.txt": [lines.join(""), edited.join("")],
    "repeat.txt": ["a\n}\n\na\n}\n\nb\n", "a\n}\n\na\n}\n\na\n}\n\nb\n"],
    "no-newline.txt": ["a\nlast", "a\nlast\nmore"],
    "crlf.txt": ["a\r\nb\r\n", "a\r\nc\r\n"],
    "to-empty.txt": ["a\nb\n", ""],
    "a[1]*.txt": ["a\n", "b\n"],
  }
  const names = Object.keys(cases)
  const folder = repository(
    Object.fromEntries(names.map((name) => [name, cases[name]?.[0] ?? ""])),
  )
  for (const name of names)
    writeFileSync(join(folder, name), cases[name]?.[1] ?? "")

  for (const name of names) {
    const { diff } = await diffOf(folder, name)
    const said = git(
      folder,
      "--literal-pathspecs",
      "diff",
      "--minimal",
      "--no-indent-heuristic",
      "--",
      name,
    )
    const hunks = said
      .slice(said.indexOf("\n@@") + 1)
      // git adds the nearest function name after the numbers.
      .replace(/^(@@ .*? @@).*$/gm, "$1")
    expect({ name, diff }).toEqual({ name, diff: hunks })
  }
})

// The bug: the owner cannot see what changed in a file that the agent moved. A
// second bug: the pair depends on the file that is asked first, or on a
// `git add`, so an old path shows in two files or in none.
test("a moved file with a small edit shows as a whole new file", async () => {
  const text = (name: string) =>
    Array.from({ length: 20 }, (_, at) => `${name} ${at}\n`).join("")
  const folder = repository({
    "edit.ts": text("edit"),
    // Two equal files, and a new file that is like both of them.
    "one.ts": text("same"),
    "two.ts": text("same"),
    "gone.ts": text("gone"),
  })
  mkdirSync(join(folder, "to"))
  for (const name of ["edit.ts", "one.ts", "two.ts"])
    renameSync(join(folder, name), join(folder, "to", name))
  rmSync(join(folder, "gone.ts"))
  const edited = text("edit").replace("edit 9\n", "changed\n")
  writeFileSync(join(folder, "to/edit.ts"), edited)
  writeFileSync(join(folder, "to/like.ts"), `${text("same")}more\n`)

  const pairs = async (names: string[]) => {
    const from: Record<string, string | undefined> = {}
    for (const name of names) from[name] = (await diffOf(folder, name)).from
    return from
  }
  const names = ["to/edit.ts", "to/like.ts", "to/one.ts", "to/two.ts"]
  const expected = {
    "to/edit.ts": "edit.ts",
    "to/like.ts": undefined,
    "to/one.ts": "one.ts",
    "to/two.ts": "two.ts",
  }
  expect(await pairs(names)).toEqual(expected)
  git(folder, "add", "-A")
  expect(await pairs(names.toReversed())).toEqual(expected)

  const { diff } = await diffOf(folder, "to/edit.ts")
  expect(diff?.match(/^[-+].*/gm)).toEqual(["-edit 9", "+changed"])

  // The list says the same, so a review pairs the rows before a diff comes.
  // A slow machine names a pair in a later read: the list waits a short time.
  const newRows = async () => {
    const list = await readChanges(folder)
    return list?.uncommitted.files.filter((file) => file.new) ?? []
  }
  let said = await newRows()
  while (said.filter((file) => file.moved).length < 3) said = await newRows()
  expect(said.map(({ path, moved }) => [path, moved])).toEqual([
    ["to/edit.ts", { from: "edit.ts", added: 1, removed: 1 }],
    ["to/like.ts", undefined],
    ["to/one.ts", { from: "one.ts", added: 0, removed: 0 }],
    ["to/two.ts", { from: "two.ts", added: 0, removed: 0 }],
  ])
})

// The bug: a review request reads a file outside the thread's folder. Here
// the agent puts a link in the place of a folder after the list was made.
test("a link that replaces a folder shows a file outside the thread's folder", async () => {
  const outside = tempFolder()
  writeFileSync(join(outside, "key.txt"), "a secret of the owner\n")
  const folder = repository({ "a.txt": "one\n" })
  mkdirSync(join(folder, "sub"))
  writeFileSync(join(folder, "sub/key.txt"), "old\n")
  const list = await readChanges(folder)
  expect(list?.uncommitted.files.map((file) => file.path)).toEqual([
    "sub/key.txt",
  ])
  rmSync(join(folder, "sub"), { recursive: true })
  symlinkSync(outside, join(folder, "sub"))

  const result = await readFileDiff(folder, "uncommitted", "sub/key.txt", list)
  expect(result).toEqual({ kind: "gone" })
})

// The bug: a diff of a huge file fills the memory of the runner.
test("a huge file gives a diff with no limit", async () => {
  const folder = repository({ "a.txt": "one\n" })
  writeFileSync(join(folder, "long.txt"), "row\n".repeat(DIFF_ROWS * 2))
  writeFileSync(join(folder, "wide.txt"), `${"x".repeat(999)}\n`.repeat(2000))
  writeFileSync(join(folder, "huge.txt"), "")
  truncateSync(join(folder, "huge.txt"), LIMIT + 1)

  const long = await diffOf(folder, "long.txt")
  expect(long).toMatchObject({ state: "text", cut: true })
  // The numbers of the first line count only the rows that show.
  expect(long.diff).toStartWith(`@@ -0,0 +1,${DIFF_ROWS - 1} @@\n`)
  expect(long.diff?.match(/\n/g)?.length).toBe(DIFF_ROWS)

  const wide = await diffOf(folder, "wide.txt")
  expect(wide).toMatchObject({ state: "text", cut: true })
  expect(wide.diff?.length).toBeLessThanOrEqual(DIFF_BYTES)
  expect(wide.diff?.length).toBeGreaterThan(DIFF_BYTES - 2000)

  // One line over the limit: a cut diff of it has no row, and the page
  // showed an empty box. Its context alone says no change either.
  writeFileSync(join(folder, "min.js"), "x".repeat(DIFF_BYTES + 1))
  const min = await diffOf(folder, "min.js")
  expect(min).toMatchObject({ state: "too_large", cut: false })
  expect(min.diff).toBeUndefined()
  writeFileSync(join(folder, "a.txt"), `one\n${"x".repeat(DIFF_BYTES + 1)}\n`)
  expect((await diffOf(folder, "a.txt")).state).toBe("too_large")

  const huge = await diffOf(folder, "huge.txt")
  expect(huge.state).toBe("too_large")
  expect(huge.diff).toBeUndefined()
})

// The bug: a file in Latin-1 goes from "é" to "è" and stays "viewed", because
// both bytes read as the same sign in UTF-8.
test("another change of a file that is not UTF-8 keeps the key", async () => {
  const folder = repository({ "a.txt": "one\n" })
  const keyWith = async (byte: number) => {
    writeFileSync(join(folder, "a.txt"), Buffer.from([byte, 10]))
    return (await diffOf(folder, "a.txt")).key
  }
  expect(await keyWith(0xe9)).not.toBe(await keyWith(0xe8))
})

// The bug: the owner scrolls past 40 files, and the reads of the requests
// that the page dropped still hold the runner.
test("a dropped request keeps its place in the queue", async () => {
  const folder = repository({ "a.txt": "one\n" })
  writeFileSync(join(folder, "a.txt"), "two\n")
  const list = await readChanges(folder)
  const read = (signal?: AbortSignal) =>
    readFileDiff(folder, "uncommitted", "a.txt", list, { signal })

  const ended: string[] = []
  const drop = new AbortController()
  const running = [read(), read()].map((each) =>
    each.then(() => ended.push("running")),
  )
  const dropped = read(drop.signal).then((result) => {
    ended.push("dropped")
    return result
  })
  const last = read()
  drop.abort()
  expect((await dropped).kind).toBe("failed")
  expect(ended).toEqual(["dropped"])
  await Promise.all(running)
  // The place goes to the next read that still waits.
  expect((await last).kind).toBe("diff")
})

// The bug: a git that hangs holds the review, or its end stops the runner.
test("a read past its time limit throws", async () => {
  const folder = repository({ "a.txt": "one\n" })
  writeFileSync(join(folder, "a.txt"), "two\n")
  const list = await readChanges(folder)

  const result = await readFileDiff(folder, "uncommitted", "a.txt", list, {
    limitMs: 0,
  })
  expect(result.kind).toBe("failed")
})
