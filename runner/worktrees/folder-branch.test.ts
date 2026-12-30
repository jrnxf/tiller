import { afterEach, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import { markableTempdir } from "../repositories/markable-temp"
import { readFolderBranch } from "./folder-branch"
import { lastLine } from "./git"

import type { ThreadSummary } from "@jrnxf/tiller/chat/protocol"

const folders: string[] = []

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function sh(folder: string, ...args: string[]): string {
  return shWith("", folder, ...args)
}

function shWith(input: string, folder: string, ...args: string[]): string {
  const done = spawnSync("git", args, {
    cwd: folder,
    input,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  })
  if (done.status !== 0) throw new Error(`git ${args[0]}: ${done.stderr}`)
  return done.stdout.trim()
}

function repository(): string {
  const folder = realpathSync(
    mkdtempSync(join(markableTempdir(), "folder-branch-")),
  )
  folders.push(folder)
  const main = join(folder, "app")
  mkdirSync(main)
  sh(main, "init", "--quiet", "--initial-branch=main")
  return main
}

function commit(folder: string) {
  writeFileSync(join(folder, "a.txt"), "a\n")
  sh(folder, "add", "a.txt")
  sh(folder, "commit", "--quiet", "-m", "Add a")
}

const thread = (
  folder: string,
  more: Partial<ThreadSummary> = {},
): ThreadSummary =>
  ({
    id: crypto.randomUUID(),
    state: "running",
    archived: false,
    place: { folder },
    ...more,
  }) as ThreadSummary

// The risk: a thread in a worktree or a nested repository counts for the
// checkout, or one in a subfolder does not. The page then preselects the
// wrong place.
test("only the threads that work in the same checkout count", async () => {
  const main = repository()
  commit(main)
  const sub = join(main, "src")
  const nested = join(main, "vendor")
  mkdirSync(sub)
  mkdirSync(nested)
  sh(nested, "init", "--quiet", "--initial-branch=main")
  const tree = join(main, "..", "tree")
  sh(main, "worktree", "add", "--quiet", "-b", "side", tree)
  const threads = [
    thread(main),
    thread(sub, { state: "waiting" }),
    thread(main, { state: "idle" }),
    thread(main, { archived: true }),
    thread(nested),
    thread(tree),
  ]
  const [atMain, atSub, atTree] = await Promise.all(
    [main, sub, tree].map((folder) => readFolderBranch(folder, threads)),
  )
  expect(atMain).toMatchObject({ current: "main", base: "main", working: 2 })
  expect(atSub).toMatchObject({ current: "main", working: 2 })
  expect(atTree).toMatchObject({ current: "side", base: "main", working: 1 })
})

// The risk: the page offers a worktree that git refuses, or shows no word
// for a head with no branch.
test("an unborn branch, a detached head and a folder with no git each say so", async () => {
  const main = repository()
  expect(await readFolderBranch(main, [])).toMatchObject({
    current: "main",
    unborn: true,
    noWorktree: "commit",
  })
  commit(main)
  sh(main, "checkout", "--quiet", "--detach")
  const detached = await readFolderBranch(main, [])
  expect(detached?.current).toBeUndefined()
  expect(detached?.commit).toBe(sh(main, "rev-parse", "--short", "HEAD"))
  expect(detached?.noWorktree).toBeUndefined()
  expect(await readFolderBranch(join(main, ".."), [])).toBeNull()
})

// The bug: with 1,500 branches at `origin`, git said more than the runner
// keeps of an output, and the page showed an empty list of branches.
test("a repository with very many branches lists the newest, the current and the default one", async () => {
  const main = repository()
  commit(main)
  sh(main, "checkout", "--quiet", "-b", "old")
  const tree = sh(main, "rev-parse", "HEAD^{tree}")
  // Newer than each branch above, which are then past the end of the list.
  const newer = shWith(
    "tree " +
      `${tree}\nauthor T <t@example.com> 4000000000 +0000\n` +
      "committer T <t@example.com> 4000000000 +0000\n\nNewer\n",
    main,
    ..."hash-object -t commit -w --stdin".split(" "),
  )
  const names = Array.from(
    { length: 1500 },
    (_, at) => `origin/${"x".repeat(40)}-${at}`,
  )
  shWith(
    names.map((name) => `create refs/remotes/${name} ${newer}\n`).join(""),
    main,
    "update-ref",
    "--stdin",
  )
  const listed = (await readFolderBranch(main, []))?.branches ?? []
  expect(listed.length).toBe(1002)
  expect(listed.map(({ name }) => name)).toEqual(
    expect.arrayContaining([names[0], "old", "main"]),
  )
})

// The bug: a git that fails gave an empty list, or no branch at all, and the
// page then started the thread in the checkout.
test("a git that fails is an error, and not a folder with no git", async () => {
  const main = repository()
  commit(main)
  writeFileSync(join(main, ".git", "config"), "[core\n")
  await expect(readFolderBranch(main, [])).rejects.toThrow()
})

// The bug: one branch that points to a missing object failed the whole read,
// and no thread could start in a repository that git still works in.
test("a branch with a missing object does not fail the read", async () => {
  const main = repository()
  commit(main)
  sh(main, "branch", "side")
  writeFileSync(
    join(main, ".git", "refs", "heads", "broken"),
    `${"1".repeat(40)}\n`,
  )
  const branch = await readFolderBranch(main, [])
  expect(branch).toMatchObject({ current: "main", working: 0 })
  expect(branch?.branches.map(({ name }) => name)).toEqual(
    expect.arrayContaining(["main", "side"]),
  )
})

// The bug: for a folder of another owner, the line under the field was a bare
// `git config` command, with no word of why the read failed. The text is the
// one of git, because a machine can trust each folder of another owner.
test("a folder of another owner says so before the command of git", () => {
  const err = [
    "fatal: detected dubious ownership in repository at '/srv/shop'",
    "To add an exception for this directory, call:",
    "",
    "\tgit config --global --add safe.directory /srv/shop",
    "",
  ].join("\n")
  expect(lastLine({ code: 128, out: "", err })).toMatch(
    /dubious ownership .+ git config --global --add safe\.directory/,
  )
})
