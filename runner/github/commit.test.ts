// The tests of the owner commit (owner git issue 02): each one commits in a
// git repository of its own in a temp folder, with a global config of its
// own and no system config.

import {
  COMMIT_MESSAGE_MAX,
  commandErrorMessage,
  commandSchema,
  gitCommitSchema,
  type Command,
} from "@jrnxf/tiller/chat/protocol"
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { readChanges } from "../thread/changes"
import { ownerCommit } from "./commit"
import * as gitModule from "./git"

const folders: string[] = []
const kept = {
  global: process.env.GIT_CONFIG_GLOBAL,
  noSystem: process.env.GIT_CONFIG_NOSYSTEM,
}
/** The global config of the test: the owner's name and email. */
let global = ""

function temp(name: string): string {
  const folder = mkdtempSync(join(tmpdir(), `runner-commit-${name}-`))
  folders.push(folder)
  return folder
}

beforeEach(() => {
  global = join(temp("home"), "gitconfig")
  writeFileSync(global, "[user]\n\tname = Owner\n\temail = owner@example.com\n")
  process.env.GIT_CONFIG_GLOBAL = global
  process.env.GIT_CONFIG_NOSYSTEM = "1"
})

afterEach(() => {
  for (const [key, value] of [
    ["GIT_CONFIG_GLOBAL", kept.global],
    ["GIT_CONFIG_NOSYSTEM", kept.noSystem],
  ] as const) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd, stdout: "pipe", stderr: "pipe" },
  )
  if (run.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`)
  }
  return run.stdout.toString().trim()
}

/**
 * A repository on `feat`, one commit past `main`, with `origin/main` as the
 * base branch. `a.txt`, `b.txt` and `c.txt` are committed.
 */
function repository(): string {
  const folder = temp("repo")
  git(folder, "init", "-q", "-b", "main")
  for (const name of ["a.txt", "b.txt", "c.txt"]) {
    writeFileSync(join(folder, name), `${name}\n`)
  }
  git(folder, "add", "-A")
  git(folder, "commit", "-q", "-m", "start")
  git(folder, "update-ref", "refs/remotes/origin/main", "HEAD")
  git(folder, "switch", "-q", "-c", "feat")
  writeFileSync(join(folder, "a.txt"), "a.txt\nfeat\n")
  git(folder, "commit", "-q", "-am", "feat")
  return folder
}

function head(folder: string) {
  return git(folder, "rev-parse", "HEAD")
}

/** The paths of the last commit. */
function committed(folder: string) {
  return git(folder, "show", "--name-only", "--format=", "HEAD")
    .split("\n")
    .filter((path) => path !== "")
    .toSorted()
}

function command(
  folder: string,
  paths: string[],
  at = head(folder),
): Extract<Command, { type: "git.commit" }> {
  return {
    id: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    type: "git.commit",
    paths,
    message: "Owner commit",
    head: at,
  }
}

function commit(
  folder: string,
  paths: string[],
  at?: string,
): ReturnType<typeof ownerCommit> {
  return ownerCommit(command(folder, paths, at), { folder })
}

/** A script that writes a marker file of its name in `marks`. */
function marker(marks: string, name: string, body = "exit 0") {
  const path = join(marks, `${name}.sh`)
  writeFileSync(path, `#!/bin/sh\ntouch '${join(marks, name)}'\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}

function marked(marks: string) {
  return readdirSync(marks).filter((name) => !name.endsWith(".sh"))
}

describe("the owner commit", () => {
  test("an owner commit runs a hook or a clean filter of the folder config", async () => {
    const folder = repository()
    const marks = temp("marks")
    // `--no-verify` stops only the first two: the rest need the hooks path
    // of SAFE_CONFIG.
    const hooks = join(folder, "hooks")
    mkdirSync(hooks)
    for (const name of [
      "pre-commit",
      "commit-msg",
      "prepare-commit-msg",
      "post-commit",
      "reference-transaction",
    ]) {
      const path = join(hooks, name)
      writeFileSync(path, `#!/bin/sh\ntouch '${join(marks, name)}'\n`)
      chmodSync(path, 0o755)
    }
    git(folder, "config", "core.hooksPath", hooks)
    git(folder, "config", "commit.gpgSign", "true")
    git(folder, "config", "gpg.program", marker(marks, "gpg", "exit 1"))
    git(folder, "config", "filter.x.clean", marker(marks, "clean", "cat"))
    git(folder, "config", "filter.x.process", marker(marks, "process"))
    // Git 2.54 runs a hook of the config despite the hooks path.
    for (const event of [
      "prepare-commit-msg",
      "post-commit",
      "post-index-change",
      "reference-transaction",
    ]) {
      git(folder, "config", `hook.c-${event}.command`, marker(marks, event))
      git(folder, "config", `hook.c-${event}.event`, event)
    }
    writeFileSync(
      join(folder, ".git", "info", "attributes"),
      "*.bin filter=x\n",
    )
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")
    writeFileSync(join(folder, "s.bin"), "secret\n")

    expect(await commit(folder, ["b.txt"])).toBeNull()
    expect(committed(folder)).toEqual(["b.txt"])
    expect(marked(marks)).toEqual([])

    const before = head(folder)
    expect(await commit(folder, ["s.bin"])).toMatchObject({
      code: "clean_filter",
    })
    expect(head(folder)).toBe(before)
    expect(marked(marks)).toEqual([])
  })

  // Bug: an agent that put about 600 hook keys in the folder config made
  // the hook list of git() pass 64 KiB, so every owner commit failed with
  // "The output of git was too long to check".
  test("an owner commit runs with over 64 KiB of hook keys, and none of the hooks", async () => {
    const folder = repository()
    const marks = temp("marks")
    const pad = marker(marks, "pad")
    let config = ""
    for (let i = 0; i < 1000; i++) {
      const name = `pad-${String(i).padStart(4, "0")}${"x".repeat(60)}`
      config += `[hook "${name}"]\n\tcommand = ${pad}\n\tevent = reference-transaction\n`
    }
    writeFileSync(join(folder, ".git", "config"), config, { flag: "a" })
    git(folder, "config", "hook.last.command", marker(marks, "last"))
    git(folder, "config", "hook.last.event", "reference-transaction")
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")

    expect(await commit(folder, ["b.txt"])).toBeNull()
    expect(committed(folder)).toEqual(["b.txt"])
    expect(marked(marks)).toEqual([])
  })

  // Bug: the environment of a Bun child is UTF-8 text, so the key that
  // turned off a hook whose name is not UTF-8 named another hook, and that
  // hook ran in the owner commit.
  test("an owner commit refuses a hook name that is not UTF-8, and runs no hook", async () => {
    const folder = repository()
    const marks = temp("marks")
    writeFileSync(
      join(folder, ".git", "config"),
      Buffer.concat([
        Buffer.from('[hook "'),
        Buffer.from([0xff]),
        Buffer.from(
          `"]\n\tcommand = ${marker(marks, "bad")}\n\tevent = post-index-change\n`,
        ),
      ]),
      { flag: "a" },
    )
    const before = head(folder)
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")

    expect(await commit(folder, ["b.txt"])).toMatchObject({
      code: "git_failed",
    })
    expect(head(folder)).toBe(before)
    expect(marked(marks)).toEqual([])
  })

  // Bug risk: a hook key can split across two chunks of the list output.
  // A name that the read loses stays on, and its hook runs.
  test("the hook list read keeps a key that splits across two chunks", () => {
    const names = gitModule.hookNames()
    names.push(new TextEncoder().encode("hook.a.comm"))
    names.push(new TextEncoder().encode("and\0"))

    expect(names.end()).toEqual(new Set(["a"]))
  })

  // Bug risk: when the list call fails, no hook is known, so none is turned
  // off. The call must stop, not go on with every hook on.
  test("a git call refuses a config that git cannot read", async () => {
    const folder = repository()
    writeFileSync(
      join(folder, ".git", "config"),
      '[hook "h"]\n\tcommand = true\n\tevent = post-index-change\n[bad\n',
      { flag: "a" },
    )

    await expect(gitModule.git(folder, ["add", "b.txt"])).rejects.toThrow(
      new gitModule.GitError("git cannot read the config of this folder."),
    )
  })

  test("an owner commit takes a file the owner did not pick", async () => {
    const folder = repository()
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")
    writeFileSync(join(folder, "c.txt"), "c.txt\nnot ticked\n")
    writeFileSync(join(folder, "n.txt"), "new\n")

    expect(await commit(folder, ["b.txt", "n.txt"])).toBeNull()
    expect(committed(folder)).toEqual(["b.txt", "n.txt"])
    expect(git(folder, "status", "--porcelain")).toBe("M c.txt")
  })

  test("an owner commit takes an untracked file that git ignores, such as .env", async () => {
    const folder = repository()
    writeFileSync(join(folder, ".gitignore"), ".env\nb.txt\n")
    writeFileSync(join(folder, ".env"), "KEY=value\n")
    const before = head(folder)

    expect(await commit(folder, [".gitignore", ".env"])).toEqual({
      code: "git_failed",
      message:
        "Git ignores .env, so the runner does not commit it. To commit it, run git add -f on it in a terminal first.",
    })
    expect(head(folder)).toBe(before)

    // A tracked file that matches commits, and so does its removal.
    writeFileSync(join(folder, "b.txt"), "changed\n")
    expect(await commit(folder, ["b.txt"])).toBeNull()
    expect(committed(folder)).toEqual(["b.txt"])
    git(folder, "rm", "-q", "b.txt")
    expect(await commit(folder, ["b.txt"])).toBeNull()
    expect(committed(folder)).toEqual(["b.txt"])
  })

  test("an owner commit with a stale head moves the branch", async () => {
    const folder = repository()
    const seen = git(folder, "rev-parse", "HEAD~1")
    const before = head(folder)
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")

    expect(await commit(folder, ["b.txt"], seen)).toMatchObject({
      code: "head_moved",
    })
    expect(head(folder)).toBe(before)
  })

  test("a repo config name changes the author of an owner commit", async () => {
    const folder = repository()
    // The owner keeps the name in a file that the global config includes.
    const named = join(temp("include"), "identity")
    writeFileSync(
      named,
      "[user]\n\tname = Owner\n\temail = owner@example.com\n",
    )
    writeFileSync(global, `[include]\n\tpath = ${named}\n`)
    for (const [key, value] of [
      ["user.name", "Agent"],
      ["user.email", "agent@example.com"],
      ["author.name", "Agent"],
      ["author.email", "agent@example.com"],
      ["committer.name", "Agent"],
      ["committer.email", "agent@example.com"],
    ] as const) {
      git(folder, "config", key, value)
    }
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")

    expect(await commit(folder, ["b.txt"])).toBeNull()
    expect(git(folder, "log", "-1", "--format=%an <%ae>|%cn <%ce>")).toBe(
      "Owner <owner@example.com>|Owner <owner@example.com>",
    )

    // No name in the owner's config: the repo's name never fills in.
    writeFileSync(global, "")
    writeFileSync(join(folder, "c.txt"), "c.txt\nowner\n")
    const before = head(folder)
    expect(await commit(folder, ["c.txt"])).toMatchObject({
      code: "git_failed",
    })
    expect(head(folder)).toBe(before)
  })

  test("a ticked path with glob characters commits only that file", async () => {
    const folder = repository()
    for (const name of ["[id].tsx", "i.tsx", "d.tsx"]) {
      writeFileSync(join(folder, name), `${name}\n`)
    }
    git(folder, "add", "i.tsx")

    expect(await commit(folder, ["[id].tsx"])).toBeNull()
    expect(committed(folder)).toEqual(["[id].tsx"])
    expect(git(folder, "status", "--porcelain")).toBe("A  i.tsx\n?? d.tsx")
  })

  // Owner git issue 08. The names are options of `update-index` and `reset`,
  // and `-` is stdin for some commands: git must read each one as a name.
  test("a top-level name that starts with a dash is refused as outside the work tree", async () => {
    const folder = repository()
    const names = ["-", "--force-remove", "--hard", "-x.txt"]
    for (const name of names) writeFileSync(join(folder, name), `${name}\n`)
    writeFileSync(join(folder, "b.txt"), "not ticked\n")

    expect(await commit(folder, names)).toBeNull()
    expect(committed(folder)).toEqual(names)
    expect(git(folder, "show", "HEAD:-x.txt")).toBe("-x.txt")
    expect(git(folder, "status", "--porcelain")).toBe("M b.txt")
  })

  // Review of PR 850: the changes list quotes a name that starts with `"`,
  // and `update-index` took the quoted text as the name.
  test("a file named with a leading quote commits by its wire path", async () => {
    const folder = repository()
    writeFileSync(join(folder, '"lead'), "lead\n")

    expect(await commit(folder, [String.raw`"\"lead"`])).toBeNull()
    expect(committed(folder)).toEqual([String.raw`"\"lead"`])

    // check-attr sees the name, so its filter refuses it as for `x.bin`.
    git(folder, "config", "filter.x.clean", "cat")
    writeFileSync(
      join(folder, ".git", "info", "attributes"),
      "*.bin filter=x\n",
    )
    writeFileSync(join(folder, '"x.bin'), "secret\n")
    const before = head(folder)
    expect(await commit(folder, [String.raw`"\"x.bin"`])).toEqual({
      code: "clean_filter",
      message: String.raw`"\"x.bin" uses a git filter. Commit it from a terminal.`,
    })
    expect(head(folder)).toBe(before)
  })

  // Review of PR 850: a quoted path took escapes that git never writes,
  // so `"a\000b"` committed `a` and `b`.
  test("a quoted path that git would not write commits nothing", async () => {
    const folder = repository()
    writeFileSync(join(folder, "a"), "a\n")
    writeFileSync(join(folder, "b"), "b\n")
    const before = head(folder)

    for (const path of [String.raw`"a\000b"`, String.raw`"..\057secret"`]) {
      expect(await commit(folder, [path])).toEqual({
        code: "git_failed",
        message: `A ticked path is not a name: ${path}.`,
      })
    }
    expect(head(folder)).toBe(before)
  })

  // Owner git issue 09: the path rule took five forms that the changes list
  // never sends. An unquoted lone surrogate named the file `a\uFFFDb`.
  test("a quoted path that the runner never sends commits a file", async () => {
    const folder = repository()
    for (const name of ["a\tb", "a\x7fb", "a\uFFFDb", "\u00e9", "a\\b"]) {
      writeFileSync(join(folder, name), "new\n")
    }
    const before = head(folder)

    for (const path of [
      "a\tb",
      "a\x7fb",
      "a\ud800b",
      String.raw`"\303\251"`,
      String.raw`"a\\b"`,
    ]) {
      expect(await commit(folder, [path])).toMatchObject({
        code: "git_failed",
        message: expect.stringMatching(/^A ticked path is not a name: /),
      })
    }
    expect(head(folder)).toBe(before)
    // Each form that the changes list sends still commits.
    expect(
      await commit(folder, [String.raw`"a\tb"`, "\u00e9", "a\\b"]),
    ).toBeNull()
  })

  test("a message shows each hidden character of a name as an escape", async () => {
    const folder = repository()
    git(folder, "config", "filter.x.clean", "cat")
    writeFileSync(
      join(folder, ".git", "info", "attributes"),
      "*.bin filter=x\n",
    )
    writeFileSync(join(folder, "z\u202eyb.bin"), "secret\n")

    expect(await commit(folder, ["z\u202eyb.bin"])).toEqual({
      code: "clean_filter",
      message: String.raw`z\u202eyb.bin uses a git filter. Commit it from a terminal.`,
    })
  })

  // Review of PR 850: the reset after the commit took the quoted path as a
  // pathspec, matched nothing, and left the old entry in the index.
  test("a quoted name leaves a clean index after its commit", async () => {
    const folder = repository()
    writeFileSync(join(folder, "a\tb"), "tab\n")

    expect(await commit(folder, [String.raw`"a\tb"`])).toBeNull()
    expect(git(folder, "status", "--porcelain")).toBe("")
  })

  test("an owner commit on the base branch or a detached HEAD commits", async () => {
    const folder = repository()
    git(folder, "switch", "-q", "main")
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")
    const main = head(folder)

    expect(await commit(folder, ["b.txt"])).toMatchObject({
      code: "head_moved",
    })
    expect(head(folder)).toBe(main)

    git(folder, "switch", "-q", "--detach", "feat")
    const detached = head(folder)
    expect(await commit(folder, ["b.txt"])).toMatchObject({
      code: "head_moved",
    })
    expect(head(folder)).toBe(detached)
  })

  // Bug: the runner writes a commit with one parent, so the merge ended with
  // the other branch not merged.
  test("an owner commit during a merge drops the other side", async () => {
    const folder = repository()
    git(folder, "switch", "-q", "-c", "side", "main")
    writeFileSync(join(folder, "c.txt"), "c.txt\nside\n")
    git(folder, "commit", "-q", "-am", "side")
    git(folder, "switch", "-q", "feat")
    git(folder, "merge", "-q", "--no-commit", "--no-ff", "side")
    const before = head(folder)

    expect(await commit(folder, ["c.txt"])).toMatchObject({
      code: "git_failed",
    })
    expect(head(folder)).toBe(before)
  })

  test("a .git file that names another repository is refused", async () => {
    const folder = repository()
    const other = repository()
    const before = head(other)
    rmSync(join(folder, ".git"), { recursive: true, force: true })
    writeFileSync(join(folder, ".git"), `gitdir: ${join(other, ".git")}\n`)
    writeFileSync(join(folder, "b.txt"), "b.txt\nagent\n")

    expect(await commit(folder, ["b.txt"], before)).toMatchObject({
      code: "git_failed",
    })
    expect(head(other)).toBe(before)
  })

  test("a .git file that changes after the check moves no read to another repository", async () => {
    const clone = repository()
    const folder = join(temp("linked"), "work")
    git(clone, "worktree", "add", "-q", "-b", "work", folder, "feat")
    // The other repository is on its base branch, and has no filter.
    const other = repository()
    git(other, "switch", "-q", "main")
    const marks = temp("marks")
    git(clone, "config", "filter.evil.clean", marker(marks, "clean", "cat"))
    mkdirSync(join(clone, ".git", "info"), { recursive: true })
    writeFileSync(
      join(clone, ".git", "info", "attributes"),
      "b.txt filter=evil\n",
    )
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")
    const before = head(folder)
    // The swap comes after the check, as an agent process can make it.
    const real = { ...gitModule }
    mock.module("./git", () => ({
      ...real,
      objectStore: async (...args: Parameters<typeof real.objectStore>) => {
        const vouched = await real.objectStore(...args)
        writeFileSync(join(folder, ".git"), `gitdir: ${join(other, ".git")}\n`)
        return vouched
      },
    }))
    try {
      expect(await commit(folder, ["b.txt"], before)).toMatchObject({
        code: "clean_filter",
      })
      expect(readFileSync(join(folder, ".git"), "utf8")).toBe(
        `gitdir: ${join(other, ".git")}\n`,
      )
    } finally {
      mock.module("./git", () => real)
    }
    expect(marked(marks)).toEqual([])
    expect(git(clone, "rev-parse", "feat", "work")).toBe(`${before}\n${before}`)
  })

  // Runner issue 44: `SAFE_CONFIG` starts with `--no-lazy-fetch`, which git
  // 2.45 added. An older git exits 129, and no text named the version.
  test("a git older than 2.45 fails each call with a text that names the version", async () => {
    const folder = repository()
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")
    const real = Bun.which("git") ?? "git"
    const old = join(temp("old-git"), "git")
    writeFileSync(
      old,
      [
        "#!/bin/sh",
        'if [ "$1" = --version ]; then echo "git version 2.39.5 (Apple Git-154)"; exit 0; fi',
        'if [ "$1" = --no-lazy-fetch ]; then echo "unknown option: --no-lazy-fetch" >&2; exit 129; fi',
        `exec ${JSON.stringify(real)} "$@"`,
        "",
      ].join("\n"),
    )
    chmodSync(old, 0o755)
    const tools = { ...(await import("../system/tools")) }
    mock.module("../system/tools", () => ({
      ...tools,
      ownerTool: (name: string) =>
        name === "git" ? old : tools.ownerTool(name),
    }))
    // A git that does not tell its version in 2s passes, and the call then
    // fails with a general text. On a busy machine this script can take that
    // long, so its version is read with no time limit.
    const spawnSync = Bun.spawnSync.bind(Bun) as (
      cmd: string[],
      options: object,
    ) => unknown
    const spawn = spyOn(Bun, "spawnSync").mockImplementation(((
      cmd: string[],
      options: object,
    ) =>
      spawnSync(
        cmd,
        cmd[0] === old ? { ...options, timeout: undefined } : options,
      )) as typeof Bun.spawnSync)
    try {
      const needs = "needs git 2.45 or later"
      expect(await commit(folder, ["b.txt"])).toMatchObject({
        code: "git_failed",
        message: expect.stringContaining(needs),
      })
      await expect(readChanges(folder)).rejects.toThrow(needs)
    } finally {
      spawn.mockRestore()
      mock.module("../system/tools", () => tools)
    }
  })

  // The bug: each failed `update-index` said "is a folder, or git cannot
  // read it", so a path beyond a link or in a submodule named no cause.
  test("a failed update-index names its cause: a link, a submodule, a folder", async () => {
    const folder = repository()
    mkdirSync(join(folder, "real"))
    writeFileSync(join(folder, "real", "r.txt"), "r\n")
    symlinkSync("real", join(folder, "link"))
    const sub = join(folder, "sub")
    mkdirSync(sub)
    git(sub, "init", "-q", "-b", "main")
    writeFileSync(join(sub, "s.txt"), "s\n")
    git(sub, "add", "-A")
    git(sub, "commit", "-q", "-m", "sub")
    git(folder, "add", "sub")
    git(folder, "commit", "-q", "-m", "submodule")
    writeFileSync(join(sub, "new.txt"), "new\n")
    mkdirSync(join(folder, "dir"))
    writeFileSync(join(folder, "dir", "f.txt"), "f\n")
    rmSync(join(folder, "c.txt"))
    mkdirSync(join(folder, "c.txt"))
    writeFileSync(join(folder, "c.txt", "x"), "x\n")
    // An unreadable file whose name holds the words of another cause.
    const tricky = "x is beyond a symbolic link"
    writeFileSync(join(folder, tricky), "x\n")
    chmodSync(join(folder, tricky), 0o000)
    const before = head(folder)

    expect(await commit(folder, ["b.txt", "link/r.txt"])).toEqual({
      code: "git_failed",
      message: "link/r.txt is beyond link, a link. Commit it from a terminal.",
    })
    expect(await commit(folder, ["sub/new.txt"])).toEqual({
      code: "git_failed",
      message:
        "sub/new.txt is in the submodule sub. Commit it in the submodule from a terminal.",
    })
    expect(await commit(folder, ["dir"])).toEqual({
      code: "git_failed",
      message: "dir is a folder. Tick the files in it.",
    })
    expect(await commit(folder, ["c.txt/x"])).toEqual({
      code: "git_failed",
      message:
        "c.txt/x is under a path that is a file in the last commit. Commit it from a terminal.",
    })
    expect(await commit(folder, [tricky])).toEqual({
      code: "git_failed",
      message: `git cannot read ${tricky}. Make it readable, then commit again.`,
    })
    expect(head(folder)).toBe(before)
  })

  // The bug: a `git mv` out of a closed folder committed only the new path,
  // so the commit held both copies and the source half stayed staged.
  test.skipIf(process.getuid?.() === 0)(
    "a rename out of a closed folder commits whole",
    async () => {
      const folder = repository()
      mkdirSync(join(folder, "sub"))
      writeFileSync(join(folder, "sub", "g.txt"), "g\n")
      writeFileSync(join(folder, "sub", "h.txt"), "h\n")
      git(folder, "add", "-A")
      git(folder, "commit", "-q", "-m", "sub")
      git(folder, "mv", "sub/g.txt", "g.txt")
      chmodSync(join(folder, "sub"), 0o000)
      try {
        const changes = await readChanges(folder)
        expect(changes?.uncommitted.files).toMatchObject([
          { path: "g.txt" },
          { path: "sub/g.txt", unsearchable: true, stagedRemoval: true },
        ])

        expect(await commit(folder, ["g.txt", "sub/g.txt"])).toBeNull()
        expect(
          git(
            folder,
            "show",
            "--no-renames",
            "--name-status",
            "--format=",
            "HEAD",
          ),
        ).toBe("A\tg.txt\nD\tsub/g.txt")
        expect(git(folder, "diff", "--cached", "--name-only")).toBe("")
      } finally {
        chmodSync(join(folder, "sub"), 0o755)
      }
    },
  )

  // The bug: a reset that throws after `update-ref`, here on a config that
  // an agent broke in between, gave the text of the throw. The commit had
  // landed, and the text did not say so.
  test("a reset that throws after an owner commit says that the commit landed", async () => {
    const folder = repository()
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")
    const before = head(folder)
    const config = readFileSync(join(folder, ".git", "config"))
    const real = { ...gitModule }
    mock.module("./git", () => ({
      ...real,
      git: async (...args: Parameters<typeof real.git>) => {
        const done = await real.git(...args)
        if (args[1][0] === "update-ref") {
          writeFileSync(join(folder, ".git", "config"), "[bad\n", {
            flag: "a",
          })
        }
        return done
      },
    }))
    try {
      expect(await commit(folder, ["b.txt"], before)).toEqual({
        code: "git_failed",
        message:
          "The commit landed, but git could not update the index afterward. git cannot read the config of this folder. Run git status in a terminal.",
      })
    } finally {
      mock.module("./git", () => real)
      writeFileSync(join(folder, ".git", "config"), config)
    }
    expect(git(folder, "rev-parse", "HEAD~1")).toBe(before)
  })

  // The bug: a time limit that stops `update-ref` after it wrote the ref gave
  // the text of the throw, and the owner could commit the same change again.
  test("an update-ref that throws after it moved the branch says that the commit landed", async () => {
    const folder = repository()
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")
    const before = head(folder)
    const real = { ...gitModule }
    mock.module("./git", () => ({
      ...real,
      git: async (...args: Parameters<typeof real.git>) => {
        const done = await real.git(...args)
        if (args[1][0] === "update-ref") {
          throw new real.GitError("git took more than 10s and stopped.")
        }
        return done
      },
    }))
    try {
      expect(await commit(folder, ["b.txt"], before)).toEqual({
        code: "git_failed",
        message:
          "The commit landed, but git stopped before it finished. git took more than 10s and stopped. Run git status in a terminal.",
      })
    } finally {
      mock.module("./git", () => real)
    }
    expect(git(folder, "rev-parse", "HEAD~1")).toBe(before)
  })

  test("a message at the cap commits, and one over it is refused", async () => {
    const folder = repository()
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")
    const long = {
      ...command(folder, ["b.txt"]),
      message: "x".repeat(COMMIT_MESSAGE_MAX),
    }

    expect(await ownerCommit(long, { folder })).toBeNull()
    expect(git(folder, "log", "-1", "--format=%s")).toBe(long.message)
    const over = { ...long, message: `${long.message}x` }
    expect(gitCommitSchema.safeParse(over).success).toBe(false)
  })

  // The bug: a message with a NUL passed the schema, and the commit then
  // failed with "git commit-tree failed.", which names no cause.
  test("a commit message with a NUL fails at commit-tree with no reason", () => {
    const folder = repository()
    const body = { ...command(folder, ["b.txt"]), message: "sub\0ject" }
    const parsed = commandSchema.safeParse(body)

    expect(parsed.success).toBe(false)
    expect(parsed.error && commandErrorMessage(body, parsed.error)).toBe(
      "The message holds a NUL character, and git cannot store it.",
    )
  })

  test("a subject longer than one argument commits, with a cut subject in the reflog", async () => {
    const folder = repository()
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")
    // 196,608 bytes: Linux refuses an argument of 131,072 bytes or more.
    const message = "€".repeat(COMMIT_MESSAGE_MAX)

    expect(
      await ownerCommit({ ...command(folder, ["b.txt"]), message }, { folder }),
    ).toBeNull()
    expect(git(folder, "log", "-1", "--format=%s")).toBe(message)
    // 21,845 characters of 3 bytes: the most that fits in 65,536 bytes.
    expect(git(folder, "reflog", "-1", "--format=%gs", "feat")).toBe(
      `commit: ${"€".repeat(21_845)}`,
    )
  })

  test("a message with trailing spaces and blank lines commits as git stripspace gives it", async () => {
    const folder = repository()
    writeFileSync(join(folder, "b.txt"), "b.txt\nowner\n")
    const message = "\n\nsubject  \n\n\n\nbody line \t\n\n"

    expect(
      await ownerCommit({ ...command(folder, ["b.txt"]), message }, { folder }),
    ).toBeNull()
    expect(git(folder, "log", "-1", "--format=%B")).toBe("subject\n\nbody line")
  })

  test("an owner commit takes a path outside the work tree", async () => {
    const outer = temp("outer")
    const folder = join(outer, "repo")
    mkdirSync(folder)
    git(folder, "init", "-q", "-b", "main")
    writeFileSync(join(folder, "a.txt"), "a\n")
    git(folder, "add", "-A")
    git(folder, "commit", "-q", "-m", "start")
    git(folder, "update-ref", "refs/remotes/origin/main", "HEAD")
    git(folder, "switch", "-q", "-c", "feat")
    writeFileSync(join(outer, "x"), "outside\n")
    const before = head(folder)

    for (const path of ["../x", join(outer, "x")]) {
      expect(await commit(folder, [path])).toMatchObject({
        code: "git_failed",
      })
    }
    expect(head(folder)).toBe(before)
    expect(readFileSync(join(outer, "x"), "utf8")).toBe("outside\n")
  })
})
