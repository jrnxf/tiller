import { afterAll, describe, expect, spyOn, test } from "bun:test"
import {
  chmodSync,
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

import { denyLaterRun, readCheckoutDeny } from "./later-run"

// A home folder that does not exist under a real temp folder. On macOS
// `/home` is an automount, where each lookup of the real path of a rule
// takes about 10ms, so a test with `/home/user` took seconds.
const TEMP = realpathSync(mkdtempSync(join(tmpdir(), "later-run-")))
const HOME = join(TEMP, "home", "user")
afterAll(() => rmSync(TEMP, { recursive: true, force: true }))

/**
 * Whether a rule of the list names the path, with `Bun.Glob` in place of the
 * match of Claude Code. These tests check the list of rules that the driver
 * passes. They do not show that Claude Code enforces a rule: the live runs
 * that runner spec 5.9 names do that.
 */
function covers(rules: readonly string[], path: string): boolean {
  return rules.some((rule) => {
    const pattern = /^Edit\(\/(.+)\)$/.exec(rule)?.[1]
    return pattern !== undefined && new Bun.Glob(pattern).match(path)
  })
}

function uncovered(rules: readonly string[], paths: readonly string[]) {
  return paths.filter((path) => !covers(rules, path))
}

describe("the deny rules of the places that run code later", () => {
  test("a thread cannot write the hooks, plugins or settings of Claude Code, and can still write its plan", () => {
    // Bug: a thread writes a hook in the settings of Claude Code, and it runs
    // in the next session of the owner, outside the sandbox. Plan mode
    // writes its plan with the Write tool in the `plans` folder, so the
    // rules must leave that folder open.
    const rules = denyLaterRun(HOME, { CLAUDE_CONFIG_DIR: `${HOME}/cc` })

    expect(
      uncovered(rules, [
        `${HOME}/.claude/settings.json`,
        `${HOME}/.claude/settings.local.json`,
        `${HOME}/.claude/hooks/start.sh`,
        `${HOME}/.claude/plugins/cache/x/hooks/hooks.json`,
        `${HOME}/.claude/skills/x/SKILL.md`,
        `${HOME}/.claude.json`,
        `${HOME}/cc/settings.json`,
        `${HOME}/cc/.claude.json`,
        `${HOME}/src/app/.claude/settings.json`,
        `${HOME}/src/app/.claude/settings.local.json`,
      ]),
    ).toEqual([])
    expect(covers(rules, `${HOME}/.claude/plans/a-plan.md`)).toBe(false)
  })

  test("a thread cannot write a shell rc file, through a link or in a folder that does not exist yet", () => {
    // Bug: a thread writes a shell rc file, and the next shell of the owner
    // runs it. A `~/.zshrc` that links into a dotfiles checkout is written
    // there, and a linked `~/.config` holds the fish folder.
    const home = realpathSync(mkdtempSync(join(tmpdir(), "later-run-")))
    try {
      const dotfiles = join(home, "dotfiles")
      mkdirSync(join(dotfiles, "config"), { recursive: true })
      symlinkSync(join(dotfiles, "zshrc"), join(home, ".zshrc"))
      symlinkSync(join(dotfiles, "config"), join(home, ".config"))

      const rules = denyLaterRun(home, { ZDOTDIR: join(home, "zsh") })

      expect(
        uncovered(rules, [
          ...[".zshenv", ".zprofile", ".zshrc", ".zlogin", ".zlogout"].map(
            (name) => join(home, name),
          ),
          ...[".bashrc", ".bash_profile", ".bash_login", ".profile"].map(
            (name) => join(home, name),
          ),
          ...[".xsession", ".xsessionrc", ".xprofile", ".xinitrc"].map((name) =>
            join(home, name),
          ),
          join(home, ".bashrc.d", "x.sh"),
          join(home, "zsh", ".zshenv"),
          join(home, ".config", "fish", "config.fish"),
          join(dotfiles, "zshrc"),
          join(dotfiles, "config", "fish", "config.fish"),
        ]),
      ).toEqual([])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  test("a thread cannot write the git and gh config that a link in their folder names", () => {
    // Bug: `~/.config/gh/config.yml` or `~/.config/git/config` links into a
    // dotfiles checkout, and a thread in that checkout writes the target.
    // The glob character in the name of a `gh` folder must not refuse the
    // start of the driver.
    const home = realpathSync(mkdtempSync(join(tmpdir(), "later-run-")))
    try {
      const dotfiles = join(home, "dotfiles")
      mkdirSync(dotfiles)
      const links = [
        [join(home, ".config", "git"), "config"],
        [join(home, ".config", "gh"), "config.yml"],
        [join(home, "work-g[h]"), "hosts.yml"],
      ] as const
      for (const [folder, name] of links) {
        mkdirSync(folder, { recursive: true })
        writeFileSync(join(dotfiles, name), "")
        symlinkSync(join(dotfiles, name), join(folder, name))
      }

      const rules = denyLaterRun(home, {
        GH_CONFIG_DIR: join(home, "work-g[h]"),
      })

      expect(
        uncovered(
          rules,
          links.map(([, name]) => join(dotfiles, name)),
        ),
      ).toEqual([])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  test("a thread cannot write a launch agent, a systemd unit or drop-in, a D-Bus service, an SSH key or the logs of the runner", () => {
    // Bug: a thread writes a launch agent or a systemd user unit that runs
    // at the next login, or a drop-in in `~/.local/share/systemd/user` that
    // merges into the unit of the runner, or a key in `authorized_keys` that
    // lets someone sign in.
    const rules = denyLaterRun(HOME, { TILLER_RUNNER_LOGS: `${HOME}/logs` })

    expect(
      uncovered(rules, [
        `${HOME}/Library/LaunchAgents/com.example.job.plist`,
        `${HOME}/.config/systemd/user/tiller-runner.service`,
        `${HOME}/.config/environment.d/50-path.conf`,
        `${HOME}/.config/autostart/job.desktop`,
        `${HOME}/.local/share/systemd/user/tiller-runner.service.d/x.conf`,
        `${HOME}/.local/share/dbus-1/services/org.example.Job.service`,
        `${HOME}/.ssh/authorized_keys`,
        `${HOME}/.ssh/config`,
        `${HOME}/logs/runner.log`,
      ]),
    ).toEqual([])
    expect(
      uncovered(
        denyLaterRun(HOME, {
          XDG_DATA_HOME: `${HOME}/data`,
          XDG_RUNTIME_DIR: `${HOME}/run`,
        }),
        [
          `${HOME}/data/systemd/user/tiller-runner.service.d/x.conf`,
          `${HOME}/run/systemd/user/job.service`,
          `${HOME}/run/systemd/transient/job.service`,
        ],
      ),
    ).toEqual([])
    const uid = process.platform === "linux" ? process.getuid?.() : undefined
    if (uid !== undefined) {
      expect(
        covers(
          denyLaterRun(HOME, {}),
          `/run/user/${uid}/systemd/user/job.service`,
        ),
      ).toBe(true)
    }
    const logs =
      process.platform === "linux"
        ? `${HOME}/.local/state/tiller/logs`
        : `${HOME}/Library/Logs/tiller`
    expect(covers(denyLaterRun(HOME, {}), `${logs}/runner.log`)).toBe(true)
  })

  test("a thread cannot write a git hook, a git config or a hook manager file in any checkout", () => {
    // Bug: a thread writes a git hook, or a git config that sets
    // `core.hooksPath` or `core.fsmonitor`, in another checkout, a submodule
    // or a linked worktree, and git runs it at the next commit or
    // `git status` of the owner. A file that sends git to another git
    // folder or object store (`commondir`, `gitdir`, `alternates`, the
    // legacy URL files) sends it to another config. A hook manager file
    // names the commands of the hooks.
    const rules = denyLaterRun(HOME, {})

    expect(
      uncovered(rules, [
        `${HOME}/.gitconfig`,
        `${HOME}/.config/git/config`,
        `${HOME}/.config/gh/config.yml`,
        `${HOME}/src/other/.git/hooks/pre-commit`,
        `${HOME}/src/other/.git/config`,
        `${HOME}/src/other/.git/modules/sub/config`,
        `${HOME}/src/other/.git/modules/sub/hooks/pre-commit`,
        `${HOME}/src/other/.git/modules/a/modules/b/config`,
        `${HOME}/src/other/.git/worktrees/wt/config.worktree`,
        `${HOME}/src/other/.git/commondir`,
        `${HOME}/src/other/.git/worktrees/wt/commondir`,
        `${HOME}/src/other/.git/worktrees/wt/gitdir`,
        `${HOME}/src/other/.git/modules/sub/commondir`,
        `${HOME}/src/other/.git/objects/info/alternates`,
        `${HOME}/src/other/.git/objects/info/http-alternates`,
        `${HOME}/src/other/.git/modules/sub/objects/info/alternates`,
        `${HOME}/src/other/.git/modules/sub/objects/info/http-alternates`,
        `${HOME}/src/other/.git/branches/origin`,
        `${HOME}/src/other/.git/remotes/origin`,
        `${HOME}/src/other/.git/info/grafts`,
        `${HOME}/src/other/.git/modules/sub/config.worktree`,
        `${HOME}/src/other/.git/modules/sub/worktrees/wt/config.worktree`,
        `${HOME}/src/other/.git/modules/sub/worktrees/wt/gitdir`,
        `${HOME}/src/other/.git/modules/sub/worktrees/wt/commondir`,
        `${HOME}/src/other/.git/modules/sub/branches/origin`,
        `${HOME}/src/other/.git/modules/sub/remotes/origin`,
        `${HOME}/src/other/.git/modules/sub/info/grafts`,
        `${HOME}/src/other/.husky/pre-commit`,
        `${HOME}/src/other/lefthook.yml`,
        `${HOME}/src/other/.pre-commit-config.yaml`,
        `${HOME}/src/other/.vscode/tasks.json`,
      ]),
    ).toEqual([])
  })

  test("a thread cannot write a Codex config at any depth or in CODEX_HOME", () => {
    // Bug: a Claude thread writes a `.codex/config.toml` below its folder,
    // and a later Codex thread there loads it: its MCP command runs outside
    // the sandbox (runner issue 33, case 3).
    const rules = denyLaterRun(HOME, { CODEX_HOME: `${HOME}/cx` })

    expect(
      uncovered(rules, [
        `${HOME}/src/app/sub/.codex/config.toml`,
        `${HOME}/src/app/sub/.codex/hooks.json`,
        `${HOME}/src/app/sub/.codex/rules/default.rules`,
        `${HOME}/.codex/config.toml`,
        `${HOME}/.codex/rules/default.rules`,
        `${HOME}/cx/config.toml`,
        `${HOME}/cx/hooks.json`,
      ]),
    ).toEqual([])
  })
})

describe("the deny rules that the driver reads as it starts", () => {
  /** Runs git in a test folder, with no config of the owner. */
  function git(cwd: string, ...args: string[]) {
    const done = Bun.spawnSync(
      [
        "git",
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
      ].concat(args),
      {
        cwd,
        env: {
          ...process.env,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        },
      },
    )
    expect(done.exitCode).toBe(0)
  }

  test("a thread cannot point the .git file of a linked worktree elsewhere or edit the config it shares", async () => {
    // Bug: a thread in a linked worktree writes `gitdir:` in its `.git`
    // file to name a folder of its own, or renames the `.git` folder of the
    // main checkout past the patterns at any depth, then edits the config.
    // Or it rewrites a `commondir` to name a git folder of its own. Git
    // runs that config's `core.fsmonitor` at the next `git status`. The
    // sandbox refuses to move a folder above an exact rule, so these rules
    // name each path exactly.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "later-run-git-")))
    try {
      const main = join(root, "main")
      const tree = join(root, "tree")
      mkdirSync(main)
      git(main, "init", "-q")
      git(main, "commit", "-q", "--allow-empty", "-m", "first")
      git(main, "worktree", "add", "-q", tree)

      const rules = await readCheckoutDeny(tree, join(root, "home"), {})

      expect(
        uncovered(rules, [
          join(tree, ".git"),
          join(main, ".git", "config"),
          join(main, ".git", "hooks", "pre-commit"),
          join(main, ".git", "worktrees", "tree", "config.worktree"),
          join(main, ".git", "worktrees", "tree", "commondir"),
          join(main, ".git", "commondir"),
        ]),
      ).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a gitdir line through a link gets the rules of the git folder that git opens", async () => {
    // Runner issue 34, case 4: the walk resolved `gitdir: link/../x` as
    // text, to `r/x`. The kernel resolves `..` after the link, so git opens
    // `far/x`, and its config and hooks got no rule.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "later-run-link-")))
    try {
      const repo = join(root, "r")
      const far = join(root, "far")
      mkdirSync(repo)
      mkdirSync(join(far, "deep"), { recursive: true })
      git(root, "init", "-q", "--bare", join(far, "x"))
      symlinkSync(join("..", "far", "deep"), join(repo, "link"))
      writeFileSync(join(repo, ".git"), "gitdir: link/../x\n")
      // A `.git` link that loops: git cannot read it, and it gets its rule.
      const loop = join(repo, "loop")
      mkdirSync(loop)
      symlinkSync(".git", join(loop, ".git"))
      // A `.git` link to a folder that does not exist yet: a thread could
      // make it, so its config and hooks get rules too.
      const dead = join(repo, "dead")
      mkdirSync(dead)
      symlinkSync(join("..", "g"), join(dead, ".git"))

      for (const [cwd, paths] of [
        [
          repo,
          [
            join(repo, ".git"),
            join(far, "x", "config"),
            join(far, "x", "hooks", "pre-commit"),
          ],
        ],
        [loop, [join(loop, ".git")]],
        [
          dead,
          [
            join(dead, ".git"),
            join(repo, "g", "config"),
            join(repo, "g", "hooks", "pre-commit"),
          ],
        ],
      ] as const) {
        const rules = await readCheckoutDeny(cwd, join(root, "home"), {})
        expect(uncovered(rules, [...paths])).toEqual([])
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a linked worktree that git cannot read still gets the rules of its .git file and its shared config", async () => {
    // Bug: one session breaks the `HEAD` of its worktree, so the read with
    // git fails as the next session starts and gives no rules. That session
    // then points the `.git` file or `commondir` at a folder of its own.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "later-run-walk-")))
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const main = join(root, "main")
      const tree = join(root, "tree")
      mkdirSync(main)
      git(main, "init", "-q")
      git(main, "commit", "-q", "--allow-empty", "-m", "first")
      git(main, "worktree", "add", "-q", tree)
      writeFileSync(join(main, ".git", "worktrees", "tree", "HEAD"), "broken\n")

      const rules = await readCheckoutDeny(tree, join(root, "home"), {})

      expect(
        uncovered(rules, [
          join(tree, ".git"),
          join(main, ".git", "worktrees", "tree", "commondir"),
          join(main, ".git", "config"),
          join(main, ".git", "hooks", "pre-commit"),
        ]),
      ).toEqual([])
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a checkout whose HEAD a thread broke keeps the rule of its relative core.hooksPath", async () => {
    // Bug: one session breaks `.git/HEAD`, so git reads no top as the next
    // session starts, and `.githooks` got no rule. That session restores
    // `HEAD` and writes `.githooks/pre-commit`, which the owner's next
    // commit runs. In a checkout inside another one, git reads the outer
    // top, and the rule went to the outer `.githooks`.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "later-run-head-")))
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const outer = join(root, "outer")
      const repo = join(outer, "repo")
      git(root, "init", "-q", outer)
      git(outer, "init", "-q", repo)
      git(repo, "config", "core.hooksPath", ".githooks")
      for (const top of [repo, outer]) {
        writeFileSync(join(top, ".git", "HEAD"), "garbage\n")
        const rules = await readCheckoutDeny(repo, join(root, "home"), {})

        expect(covers(rules, join(repo, ".githooks", "pre-commit"))).toBe(true)
      }
      // With no `.git` above a folder, a later `git init` puts the top there.
      const plain = join(root, "plain")
      mkdirSync(plain)
      writeFileSync(join(root, "global"), "[core]\n\thooksPath = .githooks\n")
      const rules = await readCheckoutDeny(plain, join(root, "home"), {
        GIT_CONFIG_GLOBAL: join(root, "global"),
      })

      expect(covers(rules, join(plain, ".githooks", "pre-commit"))).toBe(true)
    } finally {
      warn.mockRestore()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a superproject's relative core.hooksPath gets a rule when the thread starts in a submodule", async () => {
    // Bug: a superproject sets `core.hooksPath = githooks`, and `githooks`
    // is a submodule. A thread in that submodule got no rule for
    // `githooks/pre-commit`, because the value resolved only against the
    // top of the submodule. The sandbox let it write the hook, and the
    // owner's next commit in the superproject ran it (live run of Claude
    // Code 2.1.332).
    const root = realpathSync(mkdtempSync(join(tmpdir(), "later-run-super-")))
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const source = join(root, "source")
      const outer = join(root, "super")
      git(root, "init", "-q", source)
      git(source, "commit", "-q", "--allow-empty", "-m", "first")
      git(root, "init", "-q", outer)
      git(
        outer,
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        "-q",
        source,
        "githooks",
      )
      git(outer, "config", "core.hooksPath", "githooks")

      const rules = await readCheckoutDeny(
        join(outer, "githooks"),
        join(root, "home"),
        {},
      )

      expect(covers(rules, join(outer, "githooks", "pre-commit"))).toBe(true)
    } finally {
      warn.mockRestore()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test.skipIf(process.getuid?.() === 0)(
    "a checkout whose git folder the runner cannot read gets no turn",
    async () => {
      // Bug: one session runs `chmod 000 .git`, which the sandbox lets pass,
      // so neither git nor the walk reads the config as the next session
      // starts, and its core.hooksPath and includes got no rule. That
      // session runs `chmod 755 .git` and writes the hook.
      const root = realpathSync(mkdtempSync(join(tmpdir(), "later-run-mode-")))
      const repo = join(root, "repo")
      try {
        git(root, "init", "-q", repo)
        chmodSync(join(repo, ".git"), 0o000)

        await expect(
          readCheckoutDeny(repo, join(root, "home"), {}),
        ).rejects.toThrow(join(repo, ".git", "config"))
      } finally {
        chmodSync(join(repo, ".git"), 0o755)
        rmSync(root, { recursive: true, force: true })
      }
    },
  )

  test.skipIf(process.getuid?.() === 0)(
    "a global or system git config whose include the runner cannot read gives no turn",
    async () => {
      // Bug: one session runs `chmod 000` on the folder above a file that
      // `~/.gitconfig` includes, which the sandbox lets pass. git reads the
      // global and system configs as it starts and stops at that include, so
      // each include read failed, and the next session got no rule for the
      // file or its core.hooksPath. That session runs `chmod 755` and writes
      // the hook (live run of Claude Code 2.1.332).
      const root = realpathSync(mkdtempSync(join(tmpdir(), "later-run-lock-")))
      const home = join(root, "home")
      const locked = join(home, "cfg")
      const config = join(root, "config")
      const saved = {
        GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
        GIT_CONFIG_SYSTEM: process.env.GIT_CONFIG_SYSTEM,
        GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
      }
      const warn = spyOn(console, "warn").mockImplementation(() => {})
      try {
        mkdirSync(locked, { recursive: true })
        writeFileSync(config, `[include]\n\tpath = ${locked}/inc.gitconfig\n`)
        writeFileSync(
          join(locked, "inc.gitconfig"),
          "[core]\n\thooksPath = ~/myhooks\n",
        )
        chmodSync(locked, 0o000)
        delete process.env.GIT_CONFIG_NOSYSTEM
        // The git that the runner starts reads this config too.
        for (const key of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"] as const) {
          process.env.GIT_CONFIG_GLOBAL = "/dev/null"
          process.env.GIT_CONFIG_SYSTEM = "/dev/null"
          process.env[key] = config

          await expect(
            readCheckoutDeny(root, home, { [key]: config }),
          ).rejects.toThrow(join(locked, "inc.gitconfig"))
        }
      } finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
        warn.mockRestore()
        chmodSync(locked, 0o755)
        rmSync(root, { recursive: true, force: true })
      }
    },
  )

  test.skipIf(process.getuid?.() === 0)(
    "a git config file that the runner cannot open, or that git fails on, gives no turn",
    async () => {
      // Bug: with the sandbox off, one session runs `chmod 000` on a file
      // that `~/.gitconfig` includes, or on `.git/config`. `git config
      // --file` gives exit 1 with only a warning there, as for no match, so
      // the turn ran with no rule for its core.hooksPath (live run of Claude
      // Code 2.1.332). The next session runs `chmod 644` and writes the hook.
      // A bad line, which git fails on, did the same before the read flag.
      const root = realpathSync(mkdtempSync(join(tmpdir(), "later-run-open-")))
      const home = join(root, "home")
      const include = join(home, "inc.gitconfig")
      const repo = join(root, "repo")
      const warn = spyOn(console, "warn").mockImplementation(() => {})
      try {
        mkdirSync(home)
        writeFileSync(join(root, "global"), `[include]\n\tpath = ${include}\n`)
        git(root, "init", "-q", repo)
        const env = { GIT_CONFIG_GLOBAL: join(root, "global") }
        writeFileSync(include, "[core]\n\thooksPath = ~/myhooks\n")
        chmodSync(include, 0o000)

        await expect(readCheckoutDeny(root, home, env)).rejects.toThrow(include)

        chmodSync(include, 0o644)
        writeFileSync(include, "[core]\n\thooksPath = ~/myhooks\n[core\n")

        await expect(readCheckoutDeny(root, home, env)).rejects.toThrow(include)

        writeFileSync(include, "")
        chmodSync(join(repo, ".git", "config"), 0o000)

        await expect(readCheckoutDeny(repo, home, env)).rejects.toThrow(
          join(repo, ".git", "config"),
        )
      } finally {
        warn.mockRestore()
        for (const file of [include, join(repo, ".git", "config")]) {
          if (existsSync(file)) chmodSync(file, 0o644)
        }
        rmSync(root, { recursive: true, force: true })
      }
    },
  )

  test("a thread cannot edit a file that the global git config includes, and the read stays in the home folder", async () => {
    // Bug: a thread edits a file that `~/.gitconfig` includes, to set
    // `core.fsmonitor` for each checkout of the owner, or edits the system
    // config, or a file that it includes. The read always opens the global
    // and system configs. It follows includes only inside the home folder:
    // a file outside gets its rule but is not opened, so the file that it
    // includes gets no rule.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "later-run-inc-")))
    try {
      const home = join(root, "home")
      const outside = join(root, "outside")
      mkdirSync(join(home, "inc"), { recursive: true })
      mkdirSync(outside)
      writeFileSync(
        join(home, ".gitconfig"),
        '[include]\n\tpath = inc/a.inc\n[includeIf "gitdir:~/work/"]\n\tpath = ~/b.inc\n',
      )
      // A loop of includes ends.
      writeFileSync(
        join(home, "inc", "a.inc"),
        "[include]\n\tpath = a.inc\n\tpath = ../../outside/c.inc\n",
      )
      writeFileSync(join(home, "b.inc"), "[include]\n\tpath = ~/.gitconfig\n")
      // A bad `.git` beside an included file does not stop its read. A
      // thread in the home folder can write one: the sandbox refused only
      // the `.git` of the session folder (live run of Claude Code 2.1.332).
      writeFileSync(join(home, "inc", ".git"), "junk\n")
      writeFileSync(join(outside, "c.inc"), "[include]\n\tpath = d.inc\n")
      const system = join(outside, "gitconfig")
      writeFileSync(system, `[include]\n\tpath = ${home}/system.inc\n`)

      const rules = await readCheckoutDeny(root, home, {
        GIT_CONFIG_SYSTEM: system,
      })

      expect(
        uncovered(rules, [
          join(home, "inc", "a.inc"),
          join(home, "b.inc"),
          join(outside, "c.inc"),
          system,
          join(home, "system.inc"),
        ]),
      ).toEqual([])
      expect(covers(rules, join(outside, "d.inc"))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a git that cannot name its system config still gives a rule for each path it may be", async () => {
    // Bug: a git older than 2.42 has no `git var GIT_CONFIG_SYSTEM`, so the
    // read gives no rule for the system config, and a thread edits it to
    // set `core.fsmonitor` for each checkout of the owner. With
    // `GIT_CONFIG_NOSYSTEM`, the trusted system git prints nothing there
    // too. On Linux its exec path gives the same file as its prefix, so
    // only a Mac run tells those two rules apart.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "later-run-sys-")))
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    const saved = {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
    }
    try {
      process.env.PATH = "/usr/bin"
      process.env.GIT_CONFIG_NOSYSTEM = "1"
      const execPath = Bun.spawnSync(["/usr/bin/git", "--exec-path"])
        .stdout.toString()
        .trim()
      const named = join(root, "named", "gitconfig")
      const paths = [
        "/etc/gitconfig",
        "/usr/etc/gitconfig",
        join(execPath, "..", "..", "etc", "gitconfig"),
        named,
      ]

      const rules = await readCheckoutDeny(root, join(root, "home"), {
        GIT_CONFIG_SYSTEM: named,
      })

      expect(uncovered(rules, paths)).toEqual([])
      const said = String(warn.mock.calls[0]?.[0])
      expect(paths.filter((file) => !said.includes(file))).toEqual([])
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      warn.mockRestore()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a .gitmodules path that is not UTF-8 names another folder", async () => {
    // Bug: the path was decoded with loss, so `sub\xff` got the rule of
    // `sub\uFFFD`, a folder that it does not name, and no warning. A name
    // that is not UTF-8 still keeps the rule of its good path.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "later-run-bytes-")))
    const warn = spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      const repo = join(root, "repo")
      mkdirSync(repo)
      git(repo, "init", "-q")
      writeFileSync(
        join(repo, ".gitmodules"),
        Buffer.from(
          '[submodule "s"]\n\tpath = sub\xff\n[submodule "caf\xe9"]\n\tpath = vendor/lib\n[submodule "b"]\n\tpath = \xef\xbb\xbfbom\n',
          "latin1",
        ),
      )

      const rules = await readCheckoutDeny(repo, join(root, "home"), {})

      expect(rules.filter((rule) => rule.includes("\uFFFD"))).toEqual([])
      expect(rules).toContain(`Edit(/${join(repo, "vendor/lib/.git")})`)
      // A leading U+FEFF stays: dropped, the rule would name `bom`.
      expect(rules).toContain(`Edit(/${join(repo, "\uFEFFbom/.git")})`)
      expect(
        warn.mock.calls.some(([text]) => String(text).includes("sub\uFFFD")),
      ).toBe(true)
    } finally {
      warn.mockRestore()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a checkout with a core.hooksPath gets a rule for the folder that it names", async () => {
    // Bug: a thread writes a hook in the folder that the repository's
    // core.hooksPath names, here `.githooks` in the work tree, and git runs
    // it at the owner's next commit. Only the stock hooks folder had a rule.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "later-run-hooks-")))
    try {
      const repo = join(root, "repo")
      mkdirSync(repo)
      git(repo, "init", "-q")
      git(repo, "config", "core.hooksPath", ".githooks")
      // A relative value applies in each submodule too, from its own top.
      writeFileSync(
        join(repo, ".gitmodules"),
        '[submodule "s"]\n\tpath = sub\n',
      )

      const rules = await readCheckoutDeny(repo, join(root, "home"), {})

      expect(covers(rules, join(repo, ".githooks", "pre-commit"))).toBe(true)
      expect(covers(rules, join(repo, "sub", ".githooks", "pre-commit"))).toBe(
        true,
      )
      // A value of `.git` or `.` must not deny the git folder (each commit
      // writes `.git/index.lock`) or a whole work tree.
      // Bug: `.git/objects` got a folder rule, and `.` got none, so a thread
      // could write `<top>/pre-commit`. Each such folder gets a rule for each
      // hook name instead.
      const warn = spyOn(console, "warn").mockImplementation(() => undefined)
      try {
        const hooksAt: Record<string, string[]> = {
          ".git": [".git"],
          ".": ["", "sub"],
          ".git/objects": [".git/objects"],
        }
        for (const [value, places] of Object.entries(hooksAt)) {
          git(repo, "config", "core.hooksPath", value)
          const again = await readCheckoutDeny(repo, join(root, "home"), {})
          const wide = [".git/**", "**", "sub/**", ".git/objects/**"].map(
            (tail) => `Edit(/${repo}/${tail})`,
          )
          expect(again.filter((rule) => wide.includes(rule))).toEqual([])
          const hooks = places.map((place) => join(repo, place, "pre-commit"))
          expect(uncovered(again, hooks)).toEqual([])
          expect(covers(again, join(repo, ".git", "index.lock"))).toBe(false)
          expect(String(warn.mock.calls.at(-1)?.[0])).toContain(`${value} (`)
        }
        // Bug: an optional path that is missing at start-up got no rule, and
        // git runs the hooks there once a thread makes the folder. The value
        // is in a file outside the home folder and the checkout, which only
        // git's own read (`hooksPath`) opens.
        writeFileSync(
          join(root, "outside.inc"),
          "[core]\n\thooksPath = :(optional)missing\n",
        )
        git(repo, "config", "include.path", "../../outside.inc")
        const optional = await readCheckoutDeny(repo, join(root, "home"), {})
        expect(covers(optional, join(repo, "missing", "pre-commit"))).toBe(true)
        git(repo, "config", "--unset", "include.path")
        // Bug: `~` for a checkout outside the home folder denied each write
        // in the home folder, with no warning.
        git(repo, "config", "--unset", "core.hooksPath")
        const home = join(root, "home")
        mkdirSync(home)
        writeFileSync(join(home, ".gitconfig"), "[core]\n\thooksPath = ~\n")
        const again = await readCheckoutDeny(repo, home, {})
        expect(covers(again, join(home, "notes.txt"))).toBe(false)
        expect(covers(again, join(home, "pre-commit"))).toBe(true)
        expect(String(warn.mock.calls.at(-1)?.[0])).toContain(
          `~ (a rule on ${home} would deny the whole home folder)`,
        )
      } finally {
        warn.mockRestore()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a file that the repository config includes gets a rule, and so does its core.hooksPath", async () => {
    // Bug: a thread wrote the file that `.git/config` includes on a branch,
    // set core.hooksPath there, and the owner's commit on that branch ran
    // the thread's hook (live run of Claude Code 2.1.332).
    const root = realpathSync(
      mkdtempSync(join(tmpdir(), "later-run-repo-include-")),
    )
    try {
      const repo = join(root, "repo")
      git(root, "init", "-q", repo)
      git(repo, "config", "includeIf.onbranch:feature.path", "../team.inc")
      writeFileSync(join(repo, "team.inc"), "[core]\n\thooksPath = evil\n")

      const rules = await readCheckoutDeny(repo, join(root, "home"), {})

      expect(covers(rules, join(repo, "team.inc"))).toBe(true)
      expect(covers(rules, join(repo, "evil", "pre-commit"))).toBe(true)
      expect(covers(rules, join(repo, "notes.txt"))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("each .git below the top of a checkout gets a rule, and the top .git does not", async () => {
    // Bug: a thread points the `.git` file of a submodule at a folder of its
    // own with a `core.fsmonitor`, and the superproject's next `git status`
    // runs that program. The `.git` of a nested folder had no rule.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "later-run-nested-")))
    try {
      const repo = join(root, "repo")
      mkdirSync(join(repo, "sub"), { recursive: true })
      git(repo, "init", "-q")
      writeFileSync(join(repo, "sub", ".git"), "gitdir: ../.git/modules/sub\n")
      // Bug: `path = .` built `Edit(/<repo>/.git)`, and each later
      // `git add` failed on `.git/index.lock`. A link leads there too.
      symlinkSync(".", join(repo, "l"))
      const paths = ["sub", ".", "sub/..", ".git/x", ".GIT/x", "../out", "l"]
      writeFileSync(
        join(repo, ".gitmodules"),
        paths
          .map((path, i) => `[submodule "m${i}"]\n\tpath = ${path}\n`)
          .join(""),
      )
      const warn = spyOn(console, "warn").mockImplementation(() => undefined)

      const home = join(root, "home")
      const rules = [
        ...denyLaterRun(home, {}),
        ...(await readCheckoutDeny(repo, home, {})),
      ]
      const said = warn.mock.calls.map((call) => String(call[0])).join("\n")
      warn.mockRestore()

      expect(rules).toContain(`Edit(/${repo}/sub/.git)`)
      const intoGit = rules.filter(
        (rule) =>
          rule.toLowerCase() === `edit(/${repo}/.git)`.toLowerCase() ||
          rule.toLowerCase().startsWith(`edit(/${repo}/.git/x`.toLowerCase()),
      )
      expect(intoGit).toEqual([])
      expect(said).toContain(
        `so it gets no exact rule: ${paths
          .slice(1)
          .map((path) => JSON.stringify(path))
          .join(", ")}`,
      )

      const nested = [
        join(repo, "sub", ".git"),
        join(repo, "a", "b", ".git"),
        join(repo, "a", "b", ".git", "config"),
        join(repo, ".git", "worktrees", "w", "modules", "sub", "config"),
      ]
      expect(uncovered(rules, nested)).toEqual([])
      expect(covers(rules, join(repo, ".git", "index"))).toBe(false)
      expect(covers(rules, join(repo, ".git", "HEAD"))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a core.hooksPath that a global includeIf turns on for one branch gets a rule", async () => {
    // Bug: the start-up read saw only the value of the current branch. After
    // a switch to `x`, the hooks ran from a folder with no rule.
    const root = realpathSync(
      mkdtempSync(join(tmpdir(), "later-run-onbranch-")),
    )
    try {
      const repo = join(root, "repo")
      const home = join(root, "home")
      mkdirSync(repo)
      mkdirSync(home)
      git(repo, "init", "-q", "-b", "main")
      writeFileSync(
        join(home, ".gitconfig"),
        '[includeIf "onbranch:x"]\n\tpath = inc\n',
      )
      // An empty value gets no rule, but the warning must name it.
      writeFileSync(
        join(home, "inc"),
        `[core]\n\thooksPath = ${root}/g\n\thooksPath = ""\n`,
      )
      const warn = spyOn(console, "warn").mockImplementation(() => undefined)

      const rules = await readCheckoutDeny(repo, home, {})
      const said = warn.mock.calls.map((call) => String(call[0])).join("\n")
      warn.mockRestore()

      expect(covers(rules, join(root, "g", "pre-commit"))).toBe(true)
      expect(said).toContain('"" (it is empty)')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
