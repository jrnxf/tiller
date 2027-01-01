import { REFUSAL, WORKTREE_FAILED } from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, test } from "bun:test"
import { spawn, spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs"
import { basename, join } from "node:path"

import { startRunner, type Runner } from "../core/core"
import { claudeThreadOptions, makeClaudeDriver } from "../drivers/claude/driver"
import { fakeQuery, load } from "../drivers/claude/fake-query"
import { claudePlace } from "../drivers/claude/thread-home"
import {
  makeFakeDriver,
  stoppedResult,
  type FakeDriver,
  type FakeTurn,
} from "../drivers/fake"
import { makeTokenRegistry } from "../mcp/registry"
import { startToolServer } from "../mcp/server"
import { markableTempdir } from "../repositories/markable-temp"
import { threadTools } from "../tools/index"
import { makeWorktree, planWorktree } from "./place"
// The tests of the worktree place and its lifetime (runner issues 13 and
// 14, runner spec 5.12). Each
// test runs the core on a real git, in a temp folder, with a bare
// repository as `origin`, and waits on a state, not on time.

import type {
  Command,
  ResultEvent,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

import type { Driver } from "../queue/types"

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

/** A new folder, at its real path (the temp folder of macOS is a link). */
function tempFolder(prefix: string): string {
  const folder = realpathSync(mkdtempSync(join(markableTempdir(), prefix)))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

/** Runs git in `folder`, and gives its trimmed stdout. */
function sh(folder: string, ...args: string[]): string {
  const done = spawnSync("git", args, {
    cwd: folder,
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
  if (done.status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${done.stderr}`)
  }
  return done.stdout.trim()
}

/** Commits a file, and gives the commit. */
function commit(folder: string, file: string, text: string): string {
  writeFileSync(join(folder, file), text)
  sh(folder, "add", file)
  sh(folder, "commit", "--quiet", "-m", `Add ${file}`)
  return sh(folder, "rev-parse", "HEAD")
}

/** A main checkout on `main`, with a bare repository as its `origin`. */
function repository(): { main: string; origin: string } {
  const folder = tempFolder("worktree-repo-")
  const origin = join(folder, "origin.git")
  const main = join(folder, "app")
  mkdirSync(main)
  sh(folder, "init", "--quiet", "--bare", "--initial-branch=main", origin)
  sh(main, "init", "--quiet", "--initial-branch=main")
  commit(main, "README.md", "app\n")
  sh(main, "remote", "add", "origin", origin)
  sh(main, "push", "--quiet", "-u", "origin", "main")
  sh(main, "remote", "set-head", "origin", "main")
  return { main, origin }
}

const done: ResultEvent = {
  ...stoppedResult,
  status: "success",
  subtype: "success",
}

type Harness = {
  core: Runner
  root: string
  /** The data folder of the store. */
  folder: string
  /** Each fake driver, by thread. */
  drivers: Map<string, FakeDriver>
  /** The tool token of each thread. */
  tokens: Map<string, string>
  toolUrl: string
}

/**
 * The core, with its worktrees under a temp root, and a tool server. `make`
 * makes the driver of a thread: by default the fake driver, whose turn runs
 * `onTurn` with the folder of the place, then ends.
 */
function harness(
  options: {
    make?: (
      input: Parameters<Parameters<typeof startRunner>[0]["makeDriver"]>[0],
    ) => Driver
    onTurn?: (folder: string | undefined, text: string) => void
    hold?: boolean
    /** The runner before, for a start on its data after a stop. */
    after?: Harness
  } = {},
): Harness {
  const folder = options.after?.folder ?? tempFolder("worktree-store-")
  const root = options.after?.root ?? tempFolder("worktree-root-")
  const registry = makeTokenRegistry()
  const server = startToolServer({ registry, tools: threadTools, log() {} })
  const drivers = new Map<string, FakeDriver>()
  const tokens = new Map<string, string>()
  const core = startRunner({
    folder,
    worktreeRoot: root,
    keepAwake: { setTurns() {}, stop() {} },
    makeDriver: (input) => {
      tokens.set(input.thread, server.access(input.thread).token)
      if (options.make !== undefined) return options.make(input)
      const fake = makeFakeDriver({
        sink: input.sink,
        script: ({ text }): FakeTurn => {
          options.onTurn?.(input.place.folder, text)
          return {
            steps: options.hold === true ? [{ kind: "hold" }] : [],
            result: done,
          }
        },
      })
      drivers.set(input.thread, fake)
      return fake
    },
  })
  server.bind(core)
  cleanups.push(async () => {
    await server.stop()
    await core.stop()
  })
  return { core, root, folder, drivers, tokens, toolUrl: server.url }
}

function create(
  h: Harness,
  folder: string,
  more: Record<string, unknown> = {},
): Command & { thread: string } {
  return {
    id: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    type: "thread.create",
    runner: h.core.id,
    place: { folder },
    provider: "fake",
    model: "m",
    permissionMode: "default",
    message: { id: crypto.randomUUID(), text: "Fix the login" },
    worktree: {},
    ...more,
  } as Command & { thread: string }
}

async function until(check: () => boolean, what: string) {
  const deadline = performance.now() + 15_000
  while (!check()) {
    if (performance.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function summary(h: Harness, thread: string): ThreadSummary | undefined {
  return h.core.threads().find((one) => one.id === thread)
}

/** The results of the turns of a thread, in order. */
function results(h: Harness, thread: string): ResultEvent[] {
  return (h.core.log(thread) ?? []).flatMap((entry) =>
    entry.event.type === "result" ? [entry.event as ResultEvent] : [],
  )
}

/** The folder of the place of a thread, as `thread.start` holds it. */
function placeOf(h: Harness, thread: string): string {
  const folder = summary(h, thread)?.place.folder
  if (folder === undefined) throw new Error("The thread has no folder.")
  return folder
}

test("a worktree thread runs its hooks from the branch, not from the main checkout", async () => {
  const { main, origin } = repository()
  // A commit that only `origin` holds: the base comes from the fetch.
  const other = tempFolder("worktree-other-")
  sh(other, "clone", "--quiet", origin, "app")
  const fetched = commit(join(other, "app"), "CHANGELOG.md", "one\n")
  sh(join(other, "app"), "push", "--quiet", "origin", "main")
  // Claude Code runs in the worktree, and takes its hooks, permissions and
  // `.mcp.json` from the main checkout that the owner trusted, never from
  // the branch that the agent writes.
  const sdk = fakeQuery([{ messages: load("text") }])
  const data = tempFolder("worktree-data-")
  const h = harness({
    make: ({ sink, settings, place, thread, trusted }) =>
      makeClaudeDriver({
        sink,
        ...claudePlace(place, data, thread),
        projectSettings: trusted,
        dataFolder: data,
        options: () => claudeThreadOptions(settings()),
        query: sdk.query,
      }),
  })
  await h.core.repositories.add(main, true)
  const command = create(h, main, {
    provider: "claude",
    model: "claude-opus-5-5",
  })
  expect((await h.core.command(command)).state).toBe("accepted")
  await until(() => results(h, command.thread).length === 1, "the turn ends")

  const folder = placeOf(h, command.thread)
  expect(folder.startsWith(join(h.root, basename(main)))).toBe(true)
  expect(sdk.calls[0]?.options.cwd).toBe(folder)
  expect(sdk.calls[0]?.options.projectConfigRoot).toBe(main)
  expect(sh(folder, "branch", "--show-current")).toMatch(
    /^tiller\/fix-the-login-[0-9a-f]{4}$/,
  )
  expect(sh(folder, "rev-parse", "HEAD")).toBe(fetched)
  expect(sh(main, "branch", "--show-current")).toBe("main")
})

// Runner issue 31: the runner fetched in the checkout, whose config an agent
// can write, and git ran the program of `uploadpack` outside the sandbox.
test("the fetch of a worktree base runs a program of the git config", async () => {
  const { main, origin } = repository()
  const other = tempFolder("worktree-other-")
  sh(other, "clone", "--quiet", origin, "app")
  const fetched = commit(join(other, "app"), "CHANGELOG.md", "one\n")
  sh(join(other, "app"), "push", "--quiet", "origin", "main")
  const mark = join(other, "program-ran")
  sh(
    main,
    "config",
    "remote.origin.uploadpack",
    `touch ${JSON.stringify(mark)}; git-upload-pack`,
  )

  const planned = await planWorktree({
    folder: main,
    ask: {},
    text: "Fix login",
    root: tempFolder("worktree-root-"),
    data: tempFolder("worktree-data-"),
  })

  expect(existsSync(mark)).toBe(false)
  expect(planned).toMatchObject({ plan: { base: fetched } })
  expect(sh(main, "rev-parse", "refs/remotes/origin/main")).toBe(fetched)
})

// Runner issue 31: a fetch that failed looked like an origin with no such
// branch, so the thread got a new branch of that name from the default base.
test("a thread on a teammate's branch starts from an old commit when the fetch fails", async () => {
  const { main, origin } = repository()
  const other = tempFolder("worktree-other-")
  sh(other, "clone", "--quiet", origin, "app")
  sh(join(other, "app"), "switch", "--quiet", "--create", "teammate")
  const theirs = commit(join(other, "app"), "THEIRS.md", "one\n")
  sh(join(other, "app"), "push", "--quiet", "origin", "teammate")
  const plan = (branch: string) =>
    planWorktree({
      folder: main,
      ask: { branch },
      text: "Fix login",
      root: tempFolder("worktree-root-"),
      data: tempFolder("worktree-data-"),
    })

  sh(main, "remote", "set-url", "origin", join(main, "gone.git"))
  expect(await plan("teammate")).toMatchObject({
    refusal: { code: REFUSAL.worktreeFailed },
  })

  // An origin that answers: its branch, or a new one for a name it lacks.
  sh(main, "remote", "set-url", "origin", origin)
  expect(await plan("teammate")).toMatchObject({ plan: { base: theirs } })
  expect(await plan("brand-new")).toMatchObject({
    plan: { base: sh(main, "rev-parse", "main") },
  })
})

// The text gives the owner a command to paste. A branch name can hold what a
// shell reads: with no quotes, the paste runs a part of the name.
test("the command of a refused branch runs a part of its name", async () => {
  const { main } = repository()
  const branch = "it's-$(touch${IFS}ran);fix"
  const cached = sh(main, "rev-parse", "main")
  sh(main, "update-ref", `refs/remotes/origin/${branch}`, cached)
  sh(main, "remote", "set-url", "origin", join(main, "gone.git"))
  const plan = () =>
    planWorktree({
      folder: main,
      ask: { branch },
      text: "Fix login",
      root: tempFolder("worktree-root-"),
      data: tempFolder("worktree-data-"),
    })

  const refused = await plan()
  if (!("refusal" in refused)) throw new Error("The branch was not refused.")
  const command = /`(git branch .*)`/.exec(refused.refusal.message)?.[1]
  if (command === undefined) throw new Error("The text names no command.")
  const pasted = Bun.spawnSync(["sh", "-c", command], { cwd: main })
  expect(pasted.exitCode).toBe(0)
  expect(existsSync(join(main, "ran"))).toBe(false)
  expect(await plan()).toMatchObject({ plan: { branch, base: cached } })
})

test("a worktree of a repository that the owner never trusted starts", async () => {
  const { main } = repository()
  const h = harness()
  const refused = await h.core.command(create(h, main))
  expect(refused).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.folderUntrusted },
  })
  // A trusted folder in no repository has no worktree to make.
  const plain = tempFolder("worktree-plain-")
  await h.core.repositories.add(plain, true)
  expect(await h.core.command(create(h, plain))).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.notARepository },
  })
  expect(sh(main, "worktree", "list", "--porcelain")).not.toContain(h.root)
})

test("a repository with a branch named tiller cannot start a worktree", async () => {
  const { main } = repository()
  sh(main, "branch", "tiller")
  const planned = await planWorktree({
    folder: main,
    ask: {},
    text: "Fix login",
    root: tempFolder("worktree-root-"),
    data: tempFolder("worktree-data-"),
  })
  if ("refusal" in planned) throw new Error(planned.refusal.message)
  sh(main, "branch", planned.plan.branch)
  expect(planned.plan.branch).toMatch(/^tiller-fix-login-[0-9a-f]{4}$/)
})

test("a thread with a worktree changes the files of the main checkout", async () => {
  const { main } = repository()
  // The fetch fails, so the base is the local default branch.
  sh(main, "remote", "set-url", "origin", join(main, "gone.git"))
  const local = commit(main, "LOCAL.md", "only here\n")
  const h = harness({
    onTurn: (folder) => {
      if (folder !== undefined) writeFileSync(join(folder, "login.ts"), "x\n")
    },
  })
  await h.core.repositories.add(main, true)
  // A file in place of the folder of the worktrees of the repository: the
  // first make fails.
  const blocker = join(h.root, basename(main))
  writeFileSync(blocker, "")
  const command = create(h, main)
  expect((await h.core.command(command)).state).toBe("accepted")
  await until(() => results(h, command.thread).length === 1, "the turn ends")
  expect(results(h, command.thread)[0]).toMatchObject({
    status: "error",
    subtype: WORKTREE_FAILED,
  })

  rmSync(blocker)
  const retry = await h.core.command({
    id: crypto.randomUUID(),
    thread: command.thread,
    type: "turn.retry",
  } as Command)
  expect(retry.state).toBe("accepted")
  await until(() => results(h, command.thread).length === 2, "the retry ends")
  expect(results(h, command.thread)[1]?.subtype).toBe("success")

  const folder = placeOf(h, command.thread)
  expect(readFileSync(join(folder, "login.ts"), "utf8")).toBe("x\n")
  expect(sh(folder, "rev-parse", "HEAD")).toBe(local)
  expect(existsSync(join(main, "login.ts"))).toBe(false)
  expect(sh(main, "status", "--porcelain")).toBe("")
  await until(
    () => summary(h, command.thread)?.worktree?.changed === 1,
    "the summary counts the change",
  )
  expect(summary(h, command.thread)?.worktree).toEqual({
    changed: 1,
    ahead: null,
    removed: false,
    // The repository has no setup script.
    setup: "skipped",
  })
})

test("a child worktree misses the work of its parent", async () => {
  const { main } = repository()
  const h = harness({ hold: true })
  await h.core.repositories.add(main, true)
  const parent = create(h, main, { permissionMode: "bypassPermissions" })
  expect((await h.core.command(parent)).state).toBe("accepted")
  await until(() => h.core.caller(parent.thread) !== null, "the parent runs")
  const parentFolder = placeOf(h, parent.thread)
  const work = commit(parentFolder, "work.ts", "the parent's work\n")

  const token = h.tokens.get(parent.thread)
  if (token === undefined) throw new Error("The core made no driver.")
  const response = await fetch(`${h.toolUrl}/mcp/thread`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "start",
        arguments: { title: "Child", prompt: "Test it", worktree: true },
        _meta: { "claudecode/toolUseId": `toolu_${crypto.randomUUID()}` },
      },
    }),
  })
  const answer = (await response.json()) as {
    result: { isError?: boolean; content?: { text: string }[] }
  }
  expect(answer.result.isError).not.toBe(true)
  const { thread: child } = JSON.parse(
    answer.result.content?.[0]?.text ?? "{}",
  ) as { thread: string }
  await until(() => h.drivers.has(child), "the child starts")
  await until(() => h.core.caller(child) !== null, "the child runs")

  const childFolder = placeOf(h, child)
  expect(childFolder).not.toBe(parentFolder)
  expect(sh(childFolder, "rev-parse", "HEAD")).toBe(work)
  expect(readFileSync(join(childFolder, "work.ts"), "utf8")).toBe(
    "the parent's work\n",
  )
  for (const thread of [parent.thread, child]) h.drivers.get(thread)?.release()
})

// The lifetime of a worktree (runner issue 14, runner spec 5.12).

/** A `thread.update` that archives a thread, or unarchives it. */
function archive(thread: string, archived = true): Command {
  return {
    id: crypto.randomUUID(),
    thread,
    type: "thread.update",
    archived,
  } as Command
}

/** A new message in a thread. */
function message(thread: string, text: string): Command {
  return {
    id: crypto.randomUUID(),
    thread,
    type: "message.send",
    draft: { id: crypto.randomUUID(), text },
  } as Command
}

/** The commit of the ref of the snapshot of a thread, or null. */
function snapshotOf(main: string, thread: string): string | null {
  try {
    return sh(main, "rev-parse", "--verify", `refs/tiller/snapshots/${thread}`)
  } catch {
    return null
  }
}

/** A trusted repository, and a worktree thread whose first turn ended. */
async function worktreeThread(
  h: Harness,
  main: string,
): Promise<{ thread: string; folder: string }> {
  const command = create(h, main)
  expect((await h.core.command(command)).state).toBe("accepted")
  await until(() => results(h, command.thread).length === 1, "the turn ends")
  return { thread: command.thread, folder: placeOf(h, command.thread) }
}

test("an archive of a worktree loses an untracked file", async () => {
  const { main } = repository()
  commit(main, "gone.md", "to delete\n")
  sh(main, "push", "--quiet", "origin", "main")
  const h = harness()
  await h.core.repositories.add(main, true)
  const { thread, folder } = await worktreeThread(h, main)
  writeFileSync(join(folder, "README.md"), "changed\n")
  rmSync(join(folder, "gone.md"))
  writeFileSync(join(folder, "new.md"), "untracked\n")

  expect((await h.core.command(archive(thread))).state).toBe("accepted")
  expect(existsSync(folder)).toBe(false)
  expect(snapshotOf(main, thread)).not.toBeNull()
  expect(summary(h, thread)?.worktree?.removed).toBe(true)
  // The stash list, the index and the files of the main checkout stay.
  expect(sh(main, "status", "--porcelain")).toBe("")

  expect((await h.core.command(archive(thread, false))).state).toBe("accepted")
  expect(readFileSync(join(folder, "README.md"), "utf8")).toBe("changed\n")
  expect(existsSync(join(folder, "gone.md"))).toBe(false)
  expect(readFileSync(join(folder, "new.md"), "utf8")).toBe("untracked\n")
  // Each change is in the files, and none is staged.
  expect(sh(folder, "diff", "--cached", "--name-only")).toBe("")
  expect(sh(folder, "ls-files", "--others", "--exclude-standard")).toBe(
    "new.md",
  )
  expect(snapshotOf(main, thread)).toBeNull()

  // A clean worktree goes with no ref.
  const clean = await worktreeThread(h, main)
  expect((await h.core.command(archive(clean.thread))).state).toBe("accepted")
  expect(existsSync(clean.folder)).toBe(false)
  expect(snapshotOf(main, clean.thread)).toBeNull()
})

test("an archive removes a worktree whose snapshot failed", async () => {
  const { main } = repository()
  const h = harness()
  await h.core.repositories.add(main, true)
  const { thread, folder } = await worktreeThread(h, main)
  writeFileSync(join(folder, "README.md"), "changed\n")
  writeFileSync(join(folder, "new.md"), "untracked\n")
  // A lock on the ref of the snapshot: the last step of the snapshot fails.
  const refs = join(main, ".git", "refs", "tiller", "snapshots")
  mkdirSync(refs, { recursive: true })
  writeFileSync(join(refs, `${thread}.lock`), "")

  const refused = await h.core.command(archive(thread))
  expect(refused).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.worktreeFailed },
  })
  expect(readFileSync(join(folder, "README.md"), "utf8")).toBe("changed\n")
  expect(readFileSync(join(folder, "new.md"), "utf8")).toBe("untracked\n")
  expect(snapshotOf(main, thread)).toBeNull()
  expect(summary(h, thread)?.archived).toBe(false)

  // An untracked file over 100 MiB: no snapshot, and the folder stays.
  rmSync(join(refs, `${thread}.lock`))
  const big = join(folder, "big.bin")
  writeFileSync(big, "")
  truncateSync(big, 101 * 1024 * 1024)
  expect((await h.core.command(archive(thread))).state).toBe("accepted")
  expect(existsSync(big)).toBe(true)
  expect(snapshotOf(main, thread)).toBeNull()
  expect(summary(h, thread)?.archived).toBe(true)
  expect(summary(h, thread)?.worktree?.removed).toBe(false)
})

test("an archive runs no git in a repository that the trust check refuses", async () => {
  const { main } = repository()
  const h = harness()
  await h.core.repositories.add(main, true)
  const { thread, folder } = await worktreeThread(h, main)
  writeFileSync(join(folder, "README.md"), "changed\n")
  const ran = join(main, "ran")
  sh(main, "config", "filter.x.clean", `touch ${ran}; cat`)
  writeFileSync(join(main, ".git", "info", "attributes"), "* filter=x\n")

  expect((await h.core.command(archive(thread))).state).toBe("accepted")
  expect(existsSync(ran)).toBe(false)
  expect(readFileSync(join(folder, "README.md"), "utf8")).toBe("changed\n")
  expect(snapshotOf(main, thread)).toBeNull()
  expect(summary(h, thread)?.archived).toBe(true)
  expect(summary(h, thread)?.worktree?.removed).toBe(false)
})

// Bug: an unarchive made the worktree again with no trust check.
test("an unarchive runs no git in a repository that the trust check refuses", async () => {
  const { main } = repository()
  const h = harness()
  await h.core.repositories.add(main, true)
  const { thread, folder } = await worktreeThread(h, main)
  expect((await h.core.command(archive(thread))).state).toBe("accepted")
  expect(existsSync(folder)).toBe(false)
  const ran = join(main, "ran")
  sh(main, "config", "filter.x.smudge", `touch ${ran}; cat`)
  writeFileSync(join(main, ".git", "info", "attributes"), "* filter=x\n")

  expect(await h.core.command(archive(thread, false))).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.gitCommandUnapproved },
  })
  expect(existsSync(ran)).toBe(false)
  expect(existsSync(folder)).toBe(false)
})

/**
 * A repository with one file for each filter driver of `names`, and an empty
 * global git config. `define` adds a driver to a config file, whose
 * programs leave a mark. `ran` gives the marks.
 */
function filtered(names: readonly string[]) {
  const { main } = repository()
  const attributes = names.map((name) => `*.f${name} filter=${name}\n`).join("")
  commit(main, ".gitattributes", attributes)
  for (const name of names) commit(main, `a.f${name}`, "pointer\n")
  sh(main, "push", "--quiet", "origin", "main")
  const out = tempFolder("worktree-filter-")
  const marks = join(out, "marks")
  const global = join(out, "gitconfig")
  writeFileSync(global, "")
  const before = process.env.GIT_CONFIG_GLOBAL
  process.env.GIT_CONFIG_GLOBAL = global
  cleanups.push(() => {
    if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = before
  })
  const define = (file: string, name: string, keys: readonly string[]) => {
    for (const key of keys) {
      const program = `echo ${name}-${key} >> '${marks}'; tr a-z A-Z`
      sh(out, "config", "--file", file, `filter.${name}.${key}`, program)
    }
    sh(out, "config", "--file", file, `filter.${name}.required`, "true")
  }
  const ran = () => (existsSync(marks) ? readFileSync(marks, "utf8") : "")
  return { main, out, global, define, ran }
}

// Bug: a make of a worktree ran the filter programs of the git config.
// `late` is in a file that only the new worktree includes, so the config of
// the main checkout does not name it.
test("the make of a worktree runs a filter program of the git config", async () => {
  const names = ["one", "", "included", "late", "process"]
  const { main, out, global, define, ran } = filtered(names)
  const h = harness()
  await h.core.repositories.add(main, true)
  define(global, "one", ["clean", "smudge"])
  define(global, "", ["clean", "smudge"])
  define(global, "process", ["process"])
  define(join(out, "included"), "included", ["clean", "smudge"])
  define(join(out, "late"), "late", ["clean", "smudge"])
  sh(out, "config", "--file", global, "include.path", join(out, "included"))
  const inWorktree = "includeIf.gitdir:**/.git/worktrees/**.path"
  sh(out, "config", "--file", global, inWorktree, join(out, "late"))

  const { thread, folder } = await worktreeThread(h, main)
  expect(results(h, thread)[0]?.subtype).toBe("success")
  const pointers = () =>
    names.map((name) => readFileSync(join(folder, `a.f${name}`), "utf8"))
  expect(pointers()).toEqual(names.map(() => "pointer\n"))
  await until(() => summary(h, thread)?.worktree != null, "the changes read")
  expect(summary(h, thread)?.worktree?.changed).toBe(0)

  // The archive and the unarchive, with a change that no filter takes.
  writeFileSync(join(folder, "README.md"), "changed\n")
  expect((await h.core.command(archive(thread))).state).toBe("accepted")
  expect(existsSync(folder)).toBe(false)
  expect((await h.core.command(archive(thread, false))).state).toBe("accepted")
  expect(pointers()).toEqual(names.map(() => "pointer\n"))
  expect(readFileSync(join(folder, "README.md"), "utf8")).toBe("changed\n")
  expect(ran()).toBe("")
})

// Bug: the count of the changed files ran the clean filter of the config.
test("the count of the changes of a worktree runs a filter program", async () => {
  const { main, define, ran } = filtered(["one"])
  const h = harness({
    onTurn: (folder) => {
      if (folder === undefined) return
      define(join(main, ".git", "config"), "one", ["clean"])
      writeFileSync(join(folder, "a.fone"), "changed\n")
    },
  })
  await h.core.repositories.add(main, true)
  const { thread } = await worktreeThread(h, main)
  await until(
    () => summary(h, thread)?.worktree?.changed === 1,
    "the summary counts the change",
  )
  expect(ran()).toBe("")
})

// Bug: with no filter, a snapshot would put a file that the owner encrypts
// into git as plain text.
test("an archive keeps the plain text of a file with a filter in git", async () => {
  const { main, global, define, ran } = filtered(["one"])
  const h = harness()
  await h.core.repositories.add(main, true)
  define(global, "one", ["clean", "smudge"])
  const { thread, folder } = await worktreeThread(h, main)
  writeFileSync(join(folder, "new.fone"), "plain\n")

  expect((await h.core.command(archive(thread))).state).toBe("accepted")
  expect(summary(h, thread)?.archived).toBe(true)
  expect(summary(h, thread)?.worktree?.removed).toBe(false)
  expect(readFileSync(join(folder, "new.fone"), "utf8")).toBe("plain\n")
  expect(snapshotOf(main, thread)).toBeNull()
  expect(ran()).toBe("")
})

// Bug: a crash of the make left a worktree with no file, or with some of
// them, and the retry started the turn in it.
test("a retry after a crash of the make starts in a worktree with missing files", async () => {
  const { main } = repository()
  const folder = join(tempFolder("worktree-root-"), "app", "fix")
  const base = sh(main, "rev-parse", "main")
  sh(main, "worktree", "add", "--no-checkout", "-b", "fix", folder, base)
  const row = { thread: "one", main, folder, branch: "fix", base }

  expect(await makeWorktree(row, folder)).toBeNull()
  expect(readFileSync(join(folder, "README.md"), "utf8")).toBe("app\n")

  // A kill in the checkout: a cut file, no index, and the lock of git.
  const index = sh(folder, "rev-parse", "--absolute-git-dir") + "/index"
  renameSync(index, `${index}.lock`)
  writeFileSync(join(folder, "README.md"), "a")
  expect(await makeWorktree(row, folder)).toBeNull()
  expect(readFileSync(join(folder, "README.md"), "utf8")).toBe("app\n")
  expect(sh(folder, "status", "--porcelain")).toBe("")

  // An agent that deleted each file made a change: it stays.
  sh(folder, "rm", "--quiet", "-r", ".")
  expect(await makeWorktree(row, folder)).toBeNull()
  expect(existsSync(join(folder, "README.md"))).toBe(false)
})

test("an archive takes the stash of another worktree of the repository", async () => {
  const { main } = repository()
  writeFileSync(join(main, "README.md"), "the owner's work\n")
  sh(main, "stash", "push", "--quiet", "-m", "owner")
  const stash = sh(main, "rev-parse", "refs/stash")
  const h = harness()
  await h.core.repositories.add(main, true)
  const { thread, folder } = await worktreeThread(h, main)
  writeFileSync(join(folder, "login.ts"), "x\n")

  expect((await h.core.command(archive(thread))).state).toBe("accepted")
  expect(sh(main, "stash", "list", "--format=%H")).toBe(stash)
  expect((await h.core.command(archive(thread, false))).state).toBe("accepted")
  expect(sh(main, "stash", "list", "--format=%H")).toBe(stash)
  expect(readFileSync(join(folder, "login.ts"), "utf8")).toBe("x\n")
})

// Bug: a message to an archived thread was refused for its missing folder, or
// ran in a thread that no list shows.
test("a message of the owner to an archived thread takes it out of the archive", async () => {
  const { main } = repository()
  const h = harness()
  await h.core.repositories.add(main, true)
  const { thread, folder } = await worktreeThread(h, main)
  writeFileSync(join(folder, "login.ts"), "x\n")
  await h.core.command(archive(thread))
  expect(summary(h, thread)?.archivedAt).toBeNumber()
  expect(existsSync(folder)).toBe(false)

  const fromAgent = {
    ...message(thread, "The child ended"),
    from: { kind: "thread", thread: crypto.randomUUID() },
  } as Command
  expect((await h.core.command(fromAgent)).state).toBe("refused")
  expect(summary(h, thread)?.archived).toBe(true)

  expect((await h.core.command(message(thread, "Go on"))).state).toBe(
    "accepted",
  )
  expect(summary(h, thread)?.archived).toBe(false)
  expect(summary(h, thread)?.archivedAt).toBeUndefined()
  expect(readFileSync(join(folder, "login.ts"), "utf8")).toBe("x\n")
  await until(() => results(h, thread).length === 2, "the turn ends")
  expect(results(h, thread).at(-1)?.status).toBe("success")
})

test("a message of the owner that cannot take its worktree back is refused, and the thread stays archived", async () => {
  const { main } = repository()
  const h = harness()
  await h.core.repositories.add(main, true)
  const { thread, folder } = await worktreeThread(h, main)
  const branch = sh(folder, "branch", "--show-current")
  await h.core.command(archive(thread))
  // git gives a branch to one folder only.
  sh(main, "checkout", "--quiet", branch)

  expect(await h.core.command(message(thread, "Go on"))).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.worktreeFailed },
  })
  expect(summary(h, thread)?.archived).toBe(true)
  expect(results(h, thread)).toHaveLength(1)
})

// Bug: another folder at the path of the worktree counted as the worktree, so
// the turn started in it, with no word on the archived changes.
test("a foreign folder at the path of the worktree refuses a message to an archived thread", async () => {
  const { main } = repository()
  const h = harness()
  await h.core.repositories.add(main, true)
  const { thread, folder } = await worktreeThread(h, main)
  writeFileSync(join(folder, "login.ts"), "x\n")
  await h.core.command(archive(thread))
  const snapshot = snapshotOf(main, thread)
  expect(snapshot).not.toBeNull()
  mkdirSync(folder)
  writeFileSync(join(folder, "other.txt"), "not of git\n")

  expect(await h.core.command(message(thread, "Go on"))).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.worktreeFailed },
  })
  expect(summary(h, thread)?.archived).toBe(true)
  expect(snapshotOf(main, thread)).toBe(snapshot)
  expect(results(h, thread)).toHaveLength(1)
  expect(readFileSync(join(folder, "other.txt"), "utf8")).toBe("not of git\n")

  // A checkout of another repository is no worktree of this one.
  rmSync(folder, { recursive: true })
  sh(main, "clone", "--quiet", main, folder)
  expect((await h.core.command(message(thread, "Go on"))).state).toBe("refused")
  expect(snapshotOf(main, thread)).toBe(snapshot)

  // With the folder away, the same message works.
  rmSync(folder, { recursive: true })
  expect((await h.core.command(message(thread, "Go on"))).state).toBe(
    "accepted",
  )
  expect(readFileSync(join(folder, "login.ts"), "utf8")).toBe("x\n")
  await until(() => results(h, thread).length === 2, "the turn ends")
})

test("a message to a thread whose worktree the owner removed starts in a missing folder", async () => {
  const { main } = repository()
  const h = harness()
  await h.core.repositories.add(main, true)
  const { thread, folder } = await worktreeThread(h, main)
  const branch = sh(folder, "branch", "--show-current")
  rmSync(folder, { recursive: true, force: true })

  expect(await h.core.command(message(thread, "Go on"))).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.worktreeGone },
  })
  expect(summary(h, thread)?.worktree?.removed).toBe(true)
  expect(results(h, thread)).toHaveLength(1)

  expect((await h.core.command(archive(thread, false))).state).toBe("accepted")
  expect(sh(folder, "branch", "--show-current")).toBe(branch)
  await until(
    () => summary(h, thread)?.worktree?.removed === false,
    "the summary shows the folder",
  )
  expect((await h.core.command(message(thread, "Go on"))).state).toBe(
    "accepted",
  )
  await until(() => results(h, thread).length === 2, "the turn ends")
  expect(results(h, thread)[1]?.subtype).toBe("success")
})

/** The reason of the lock of a worktree, or null for one with no lock. */
function lockOf(main: string, folder: string): string | null {
  const block = sh(main, "worktree", "list", "--porcelain")
    .split("\n\n")
    .find((one) => one.startsWith(`worktree ${folder}\n`))
  if (block === undefined) throw new Error(`git does not list ${folder}.`)
  const line = block.split("\n").find((one) => one.startsWith("locked"))
  return line === undefined ? null : line.slice("locked ".length)
}

// Bug: a cleanup agent read an empty thread list as "no threads" and removed
// the worktree of a thread.
test("a removal by hand takes the worktree of a thread", async () => {
  const { main } = repository()
  const h = harness()
  await h.core.repositories.add(main, true)
  const { thread, folder } = await worktreeThread(h, main)
  const remove = () => sh(main, "worktree", "remove", "--force", folder)
  expect(remove).toThrow("Archive the thread in tiller")

  // A worktree from before the lock gets it at the start of the runner.
  sh(main, "worktree", "unlock", folder)
  await h.core.stop()
  const next = harness({ after: h })
  await until(() => lockOf(main, folder) !== null, "the start locks it")
  expect(remove).toThrow("Archive the thread in tiller")

  // An unarchive makes the worktree again, with its lock.
  expect((await next.core.command(archive(thread))).state).toBe("accepted")
  expect((await next.core.command(archive(thread, false))).state).toBe(
    "accepted",
  )
  expect(remove).toThrow("Archive the thread in tiller")
})

test("an archive or a delete leaves a locked worktree behind", async () => {
  const { main } = repository()
  const h = harness()
  await h.core.repositories.add(main, true)
  const listed = () => sh(main, "worktree", "list", "--porcelain")

  const archived = await worktreeThread(h, main)
  expect((await h.core.command(archive(archived.thread))).state).toBe(
    "accepted",
  )
  expect(existsSync(archived.folder)).toBe(false)
  expect(listed()).not.toContain(archived.folder)

  const deleted = await worktreeThread(h, main)
  await h.core.command({
    id: crypto.randomUUID(),
    thread: deleted.thread,
    type: "thread.delete",
  })
  expect(existsSync(deleted.folder)).toBe(false)
  expect(listed()).not.toContain(deleted.folder)

  // A prune skips a locked worktree, so git would list this one for good.
  const gone = await worktreeThread(h, main)
  rmSync(gone.folder, { recursive: true, force: true })
  expect((await h.core.command(archive(gone.thread))).state).toBe("accepted")
  // git drops the folder with its last worktree. A list at that moment fails.
  const records = join(main, ".git", "worktrees")
  await until(() => !existsSync(records), "git forgets it")
  expect(listed()).not.toContain(gone.folder)
})

test("tiller drops a lock that the owner put on the worktree of a thread", async () => {
  const { main } = repository()
  const h = harness()
  await h.core.repositories.add(main, true)
  const { thread, folder } = await worktreeThread(h, main)
  sh(main, "worktree", "unlock", folder)
  sh(main, "worktree", "lock", "--reason", "my build runs here", folder)

  expect((await h.core.command(archive(thread))).state).toBe("accepted")
  expect(summary(h, thread)?.worktree?.removed).toBe(false)
  expect(existsSync(folder)).toBe(true)
  await h.core.command({
    id: crypto.randomUUID(),
    thread,
    type: "thread.delete",
  })
  expect(lockOf(main, folder)).toBe("my build runs here")
})

test("an unarchive undoes a commit that landed on the branch", async () => {
  const { main } = repository()
  commit(main, "a.md", "a\n")
  sh(main, "push", "--quiet", "origin", "main")
  const h = harness()
  await h.core.repositories.add(main, true)
  const { thread, folder } = await worktreeThread(h, main)
  const branch = sh(folder, "branch", "--show-current")
  writeFileSync(join(folder, "a.md"), "a of the thread\n")
  writeFileSync(join(folder, "README.md"), "readme of the thread\n")
  expect((await h.core.command(archive(thread))).state).toBe("accepted")

  // A commit on the branch while the thread is archived.
  const other = join(tempFolder("worktree-commit-"), "wt")
  sh(main, "worktree", "add", "--quiet", other, branch)
  commit(other, "a.md", "a of the commit\n")
  const landed = commit(other, "c.md", "c\n")
  sh(main, "worktree", "remove", other)

  expect((await h.core.command(archive(thread, false))).state).toBe("accepted")
  expect(sh(folder, "rev-parse", "HEAD")).toBe(landed)
  expect(readFileSync(join(folder, "c.md"), "utf8")).toBe("c\n")
  expect(readFileSync(join(folder, "a.md"), "utf8")).toBe("a of the commit\n")
  expect(readFileSync(join(folder, "README.md"), "utf8")).toBe(
    "readme of the thread\n",
  )
  // The ref keeps the file of the thread that the commit changed too.
  const kept = snapshotOf(main, thread)
  expect(kept).not.toBeNull()
  expect(sh(main, "show", `${kept}:a.md`)).toBe("a of the thread")
})

test("an archive of a thread with a dev server never ends", async () => {
  const { main } = repository()
  let server: ReturnType<typeof spawn> | null = null
  let foldersAtEnd: boolean[] = []
  const h = harness({
    make: (input) => {
      const fake = makeFakeDriver({
        sink: input.sink,
        script: (): FakeTurn => {
          // A dev server in the background, which never ends by itself.
          server ??= spawn("sleep", ["600"], {
            cwd: input.place.folder,
            stdio: "ignore",
          })
          return { steps: [{ kind: "hold" }], result: done }
        },
      })
      const endTasks = fake.endTasks.bind(fake)
      fake.endTasks = async () => {
        const folder = input.place.folder
        foldersAtEnd.push(folder !== undefined && existsSync(folder))
        server?.kill("SIGKILL")
        await endTasks()
      }
      h.drivers.set(input.thread, fake)
      return fake
    },
  })
  cleanups.push(() => {
    server?.kill("SIGKILL")
  })
  await h.core.repositories.add(main, true)
  const command = create(h, main)
  expect((await h.core.command(command)).state).toBe("accepted")
  await until(() => h.core.caller(command.thread) !== null, "the turn runs")
  const folder = placeOf(h, command.thread)
  writeFileSync(join(folder, "login.ts"), "x\n")

  // The archive waits for the end of the turn.
  let receipt: Awaited<ReturnType<Runner["command"]>> | null = null
  const archived = h.core.command(archive(command.thread)).then((one) => {
    receipt = one
  })
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(receipt).toBeNull()
  expect(existsSync(folder)).toBe(true)
  foldersAtEnd = []

  h.drivers.get(command.thread)?.release()
  await archived
  expect(receipt).toMatchObject({ state: "accepted" })
  // The server ended before the folder went.
  expect(foldersAtEnd[0]).toBe(true)
  expect(server).not.toBeNull()
  await until(
    () => server?.exitCode !== null || server?.signalCode !== null,
    "the server ends",
  )
  expect(existsSync(folder)).toBe(false)
  expect(snapshotOf(main, command.thread)).not.toBeNull()
})

/** Writes `.tiller/worktree.jsonc` in a main checkout, with these steps. */
function setupFile(main: string, steps: { name: string; run: string[] }[]) {
  mkdirSync(join(main, ".tiller"), { recursive: true })
  writeFileSync(
    join(main, ".tiller", "worktree.jsonc"),
    `{\n  // The setup of a new worktree.\n  "version": 1,\n  "setup": ${JSON.stringify(steps)},\n}\n`,
  )
}

/** The log of the setup steps of a thread, in the data folder. */
function setupLog(h: Harness, thread: string): string {
  const file = join(h.folder, "setup-logs", `${thread}.log`)
  return existsSync(file) ? readFileSync(file, "utf8") : ""
}

test("a worktree copy follows a symbolic link out of the main checkout", async () => {
  const { main } = repository()
  const outside = tempFolder("worktree-outside-")
  writeFileSync(join(outside, "secret"), "the owner's key\n")
  // A branch that tracks `config` as a link to a folder outside the
  // worktree, while the main checkout has a real `config` folder.
  sh(main, "checkout", "--quiet", "-b", "linked")
  symlinkSync(outside, join(main, "config"))
  sh(main, "add", "config")
  sh(main, "commit", "--quiet", "-m", "Link config")
  sh(main, "checkout", "--quiet", "main")
  commit(main, ".gitignore", ".env\nkey\nconfig/\nbuild/\n")
  writeFileSync(
    join(main, ".worktreeinclude"),
    ".env\nkey\nconfig/\nnotes.md\n",
  )
  writeFileSync(join(main, ".env"), "TOKEN=1\n", { mode: 0o640 })
  // A listed and ignored link to a file outside the main checkout.
  symlinkSync(join(outside, "secret"), join(main, "key"))
  mkdirSync(join(main, "config"))
  writeFileSync(join(main, "config", "local.json"), "{}\n")
  // Ignored and not listed, and listed and not ignored: neither is copied.
  mkdirSync(join(main, "build"))
  writeFileSync(join(main, "build", "out.js"), "x\n")
  writeFileSync(join(main, "notes.md"), "draft\n")

  const h = harness()
  await h.core.repositories.add(main, true)
  const command = create(h, main, { worktree: { base: "linked" } })
  expect((await h.core.command(command)).state).toBe("accepted")
  await until(() => results(h, command.thread).length === 1, "the turn ends")
  const folder = placeOf(h, command.thread)

  expect(readFileSync(join(folder, ".env"), "utf8")).toBe("TOKEN=1\n")
  expect(statSync(join(folder, ".env")).mode & 0o777).toBe(0o640)
  expect(existsSync(join(folder, "key"))).toBe(false)
  expect(existsSync(join(folder, "build"))).toBe(false)
  expect(existsSync(join(folder, "notes.md"))).toBe(false)
  // The tracked link stays, and nothing was written through it.
  expect(existsSync(join(outside, "local.json"))).toBe(false)
  expect(readFileSync(join(outside, "secret"), "utf8")).toBe(
    "the owner's key\n",
  )
})

test("a changed setup script runs with no new approval", async () => {
  const { main } = repository()
  const step = {
    name: "install",
    run: [
      "sh",
      "-c",
      'echo "root $TILLER_ROOT_PATH branch $TILLER_BRANCH"; touch "$TILLER_WORKTREE_PATH/installed"',
    ],
  }
  setupFile(main, [step])
  const h = harness()
  const row = await h.core.repositories.add(main, true)
  const hash = row.setup?.hash ?? ""
  expect(row.setup).toMatchObject({ approved: false, steps: [step] })
  expect(h.core.repositories.approveSetup(row.id, hash)?.setup).toMatchObject({
    approved: true,
  })

  const first = create(h, main)
  expect((await h.core.command(first)).state).toBe("accepted")
  await until(
    () => summary(h, first.thread)?.worktree?.setup === "done",
    "the setup ends",
  )
  const folder = placeOf(h, first.thread)
  expect(existsSync(join(folder, "installed"))).toBe(true)
  const branch = sh(folder, "branch", "--show-current")
  expect(setupLog(h, first.thread)).toContain(`root ${main} branch ${branch}`)

  // An agent changes the steps: they do not run until the owner approves
  // the new hash, and the old hash approves nothing.
  setupFile(main, [{ ...step, run: [...step.run, "again"] }])
  expect(() => h.core.repositories.approveSetup(row.id, hash)).toThrow(
    "The setup script changed",
  )
  const second = create(h, main)
  expect((await h.core.command(second)).state).toBe("accepted")
  await until(
    () => summary(h, second.thread)?.worktree?.setup !== undefined,
    "the setup is decided",
  )
  expect(summary(h, second.thread)?.worktree?.setup).toBe("skipped")
  expect(existsSync(join(placeOf(h, second.thread), "installed"))).toBe(false)
})

test("the first turn of a worktree thread starts before the copy ends, or waits for the setup script", async () => {
  const { main } = repository()
  commit(main, ".gitignore", ".env\n")
  writeFileSync(join(main, ".worktreeinclude"), ".env\n")
  writeFileSync(join(main, ".env"), "TOKEN=1\n")
  setupFile(main, [
    {
      name: "wait",
      run: [
        "sh",
        "-c",
        'while [ ! -f "$TILLER_WORKTREE_PATH/go" ]; do sleep 0.05; done',
      ],
    },
  ])
  const envAtTurn: boolean[] = []
  const h = harness({
    onTurn: (folder) => {
      if (folder !== undefined) envAtTurn.push(existsSync(join(folder, ".env")))
    },
  })
  const row = await h.core.repositories.add(main, true)
  h.core.repositories.approveSetup(row.id, row.setup?.hash ?? "")
  const command = create(h, main)
  expect((await h.core.command(command)).state).toBe("accepted")
  await until(() => results(h, command.thread).length === 1, "the turn ends")
  // The copy ended before the turn, and the turn ended while the setup ran.
  expect(envAtTurn).toEqual([true])
  expect(summary(h, command.thread)?.worktree?.setup).toBe("running")
  writeFileSync(join(placeOf(h, command.thread), "go"), "")
  await until(
    () => summary(h, command.thread)?.worktree?.setup === "done",
    "the setup ends",
  )
})
