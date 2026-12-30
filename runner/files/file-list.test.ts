// The tests of the file list of the @ list (thread protocol spec 5.25): each
// one lists a folder of its own in a temp folder.
import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { openFileLists } from "./file-list"

import type { FileAnswer } from "@jrnxf/tiller/chat/protocol"

const folders: string[] = []
const env = new Map<string, string | undefined>()

afterEach(() => {
  for (const [key, value] of env) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  env.clear()
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

/** Sets `process.env[key]` until the end of the test. */
function setEnv(key: string, value: string) {
  if (!env.has(key)) env.set(key, process.env[key])
  process.env[key] = value
}

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "runner-file-list-"))
  folders.push(folder)
  return folder
}

function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd, stdout: "pipe", stderr: "pipe" },
  )
  if (run.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`)
  }
}

/** Writes each file, with its folders. */
function write(folder: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), text)
  }
}

/** The answer for `q` of the thread `t`, whose place folder is `folder`. */
async function find(folder: string, q = ""): Promise<FileAnswer> {
  const lists = openFileLists({
    data: tempFolder(),
    core: {
      state: (thread) => (thread === "t" ? ({} as never) : null),
      shows: {
        folders: async () => ({ cwd: folder, roots: [folder], data: "" }),
        put: () => Promise.reject(new Error("no put")),
        discard: async () => false,
        record: async () => false,
      },
    },
  })
  const found = await lists.find("t", q)
  if (found.kind !== "list") throw new Error(`no list: ${found.kind}`)
  return found.answer
}

/** The rows of the answer as `path kind`. */
function rows(answer: FileAnswer): string[] {
  return answer.files.map((row) => `${row.path} ${row.kind}`)
}

/** A big-endian number of `size` bytes, for the git index. */
function number(value: number, size: 2 | 4): Buffer {
  const bytes = Buffer.alloc(size)
  if (size === 2) bytes.writeUInt16BE(value)
  else bytes.writeUInt32BE(value)
  return bytes
}

/**
 * Writes a git index (version 2) that holds each name, with the blob of
 * `ok.txt`. git refuses such names in `add`, `update-index` and
 * `read-tree`, so the test writes the bytes.
 */
function writeIndex(folder: string, names: string[]) {
  const hashed = Bun.spawnSync(["git", "hash-object", "-w", "ok.txt"], {
    cwd: folder,
    stdout: "pipe",
  })
  const blob = Buffer.from(hashed.stdout.toString().trim(), "hex")
  const sorted = names.map((name) => Buffer.from(name)).toSorted(Buffer.compare)
  const parts = [Buffer.from("DIRC"), number(2, 4), number(sorted.length, 4)]
  for (const name of sorted) {
    const entry = Buffer.concat([
      Buffer.alloc(24),
      number(0o100644, 4),
      Buffer.alloc(12),
      blob,
      number(name.length, 2),
      name,
    ])
    parts.push(entry, Buffer.alloc(8 - (entry.length % 8)))
  }
  const body = Buffer.concat(parts)
  const sum = createHash("sha1").update(body).digest()
  writeFileSync(join(folder, ".git", "index"), Buffer.concat([body, sum]))
}

describe("the file list", () => {
  test("lists the tracked and the untracked files, not the ignored or deleted ones", async () => {
    const folder = tempFolder()
    git(folder, "init", "--quiet")
    write(folder, {
      ".gitignore": "*.log\ndist/\n",
      "src/a.ts": "a",
      "gone.ts": "g",
    })
    git(folder, "add", ".")
    git(folder, "commit", "--quiet", "-m", "one")
    unlinkSync(join(folder, "gone.ts"))
    write(folder, { "src/new.ts": "n", "out.log": "l", "dist/x.js": "x" })

    const answer = await find(folder)

    expect(rows(answer)).toEqual([
      ".gitignore file",
      "src folder",
      "src/a.ts file",
      "src/new.ts file",
    ])
    expect(answer.truncated).toBe(false)
  })

  test("keeps a link only when its real path is inside the folder, through `..` and nested links", async () => {
    const outside = tempFolder()
    write(outside, { "secret.txt": "s" })
    const folder = tempFolder()
    git(folder, "init", "--quiet")
    write(folder, { "src/x.ts": "x" })
    mkdirSync(join(folder, "a"))
    mkdirSync(join(folder, "b"))
    mkdirSync(join(folder, "c"))
    mkdirSync(join(folder, "d"))
    // A link to a folder inside, through `..`: listed as a folder, and
    // nothing below it.
    symlinkSync("../src", join(folder, "a/link"))
    // Two links in a row to a file inside.
    symlinkSync("l2", join(folder, "b/l1"))
    symlinkSync("../src/x.ts", join(folder, "b/l2"))
    // Two links in a row out of the folder: the first one points inside.
    symlinkSync("l2", join(folder, "c/l1"))
    symlinkSync(join(outside, "secret.txt"), join(folder, "c/l2"))
    // Inside, but in the git folder.
    symlinkSync("../.git/config", join(folder, "d/config"))

    const answer = await find(folder)

    expect(rows(answer)).toEqual([
      "a folder",
      "a/link folder",
      "b folder",
      "b/l1 file",
      "b/l2 file",
      "src folder",
      "src/x.ts file",
    ])
  })

  test("drops a link into the git folder whose name has another case on disk", async () => {
    const folder = tempFolder()
    git(folder, "init", "--quiet")
    // The Mac folds case, so git still finds this folder as `.git`, and its
    // real path keeps the case on disk. On Linux it is a plain folder.
    renameSync(join(folder, ".git"), join(folder, "git-folder"))
    renameSync(join(folder, "git-folder"), join(folder, ".GIT"))
    write(folder, { "ok.txt": "ok" })
    mkdirSync(join(folder, "d"))
    symlinkSync("../.GIT/config", join(folder, "d/config"))

    expect(rows(await find(folder))).toEqual(["ok.txt file"])
  })

  test("drops an index path that leaves the folder or names .git, and a name with a hidden character", async () => {
    const outer = tempFolder()
    const folder = join(outer, "repo")
    write(outer, { "outside/secret.txt": "s" })
    write(folder, {
      "a.txt": "a",
      "ok.txt": "ok",
      "sub/.git/config": "c",
      "sub/.Git/config": "C",
      // A right-to-left override shows this name as "evilhs.txt".
      "evil\u202Etxt.sh": "e",
      "tab\tname.txt": "t",
    })
    git(folder, "init", "--quiet")
    writeIndex(folder, [
      "../outside/secret.txt",
      "sub/../../outside/secret.txt",
      ".git/config",
      ".GIT/config",
      "sub/.git/config",
      "sub/.Git/config",
      "./a.txt",
      "a.txt",
    ])

    expect(rows(await find(folder))).toEqual(["a.txt file", "ok.txt file"])
  })

  test("runs no file system monitor and writes no trace2 file of the config", async () => {
    const folder = tempFolder()
    git(folder, "init", "--quiet")
    write(folder, { "a.ts": "a" })
    const marks = tempFolder()
    const marker = join(marks, "monitor-ran")
    const trace = join(marks, "trace.json")
    const monitor = join(marks, "monitor.sh")
    writeFileSync(monitor, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 })
    git(folder, "config", "core.fsmonitor", monitor)
    const global = join(marks, "gitconfig")
    writeFileSync(global, `[trace2]\n\teventTarget = ${trace}\n`)
    setEnv("GIT_CONFIG_GLOBAL", global)
    setEnv("GIT_CONFIG_NOSYSTEM", "1")

    const answer = await find(folder)

    expect(rows(answer)).toEqual(["a.ts file"])
    expect(existsSync(marker)).toBe(false)
    expect(existsSync(trace)).toBe(false)
  })

  test("honors .gitignore in a folder that is in no repository", async () => {
    const folder = tempFolder()
    write(folder, {
      ".gitignore": "build/\n",
      "app/main.ts": "m",
      "build/out.js": "o",
    })

    const answer = await find(folder)

    expect(rows(answer)).toEqual([
      ".gitignore file",
      "app folder",
      "app/main.ts file",
    ])
  })

  test("stops at 25,000 paths and says so", async () => {
    // Not in `folders`: this test alone removes its 25,001 files, in its own
    // time. An afterEach hook gets only 5s, and a busy disk takes longer.
    const folder = mkdtempSync(join(tmpdir(), "runner-file-list-"))
    git(folder, "init", "--quiet")
    mkdirSync(join(folder, "f"))
    for (let i = 0; i <= 25_000; i += 1) {
      writeFileSync(join(folder, "f", `${i}.txt`), "")
    }

    try {
      const answer = await find(folder)

      expect(answer.truncated).toBe(true)
      expect(answer.files).toHaveLength(50)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }, 30_000)

  test("gives the best 50 matches, with runner/queue/types.ts first for qtyp", async () => {
    const folder = tempFolder()
    git(folder, "init", "--quiet")
    const files: Record<string, string> = {
      "runner/queue/types.ts": "",
      "runner/queue/queue.ts": "",
      "runner/types.ts": "",
      "web/src/query/typography.ts": "",
    }
    for (let i = 0; i < 60; i += 1) files[`runner/queue/t${i}/type.ts`] = ""
    write(folder, files)

    const answer = await find(folder, "qtyp")

    expect(answer.files[0]?.path).toBe("runner/queue/types.ts")
    expect(answer.files.length).toBeLessThanOrEqual(50)
  })
})
