// The places outside the data folder where a file that a thread writes runs
// code later, outside the sandbox of Claude Code and outside the runner: at
// the next login, the next shell, the next commit or the next session of
// Claude Code (runner issue 26, runner spec 5.9). The Claude driver denies
// each write there, next to the rule of the data folder.
//
// Claude Code 2.1.332 protects some of these names itself, but only under
// the folder that the session started in. There, its Bash sandbox refuses
// a write to a `.git` file, to `commondir`, and to the shared config and
// hooks, and refuses `mv .git`. These rules carry the load in two cases:
// for the Write and Edit tools when the sandbox is off, and for sandboxed
// Bash when the git folder is outside the session folder (the shared git
// folder of a linked worktree, or another checkout). Without the sandbox,
// no `Edit` rule checks Bash: a plain `mv .git g && mv g .git` passes. The
// setup
// that Claude Code uses on GitHub Actions denies the home rc files,
// `~/.claude`, `~/.claude.json`, `~/.gitconfig`, `~/.config/git`, `~/.ssh`,
// and the `.git/hooks` and `.git/config` of the checkout. These rules
// follow it, and add the files that the global git config includes.

import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs"
import { homedir, userInfo } from "node:os"
import {
  basename,
  dirname,
  isAbsolute,
  join,
  resolve as resolvePath,
} from "node:path"

import {
  gitFolders,
  hooksPath,
  includePaths,
  submodulePaths,
  systemConfig,
} from "../../github/git"
import { ownerGhFolder } from "../../github/login"
import { defaultAgentsFolder, defaultLogFolder } from "../../launchd/paths"
import { globAbove, rulePath } from "./rule-path"

type Env = Record<string, string | undefined>

/** The rc files that zsh reads, from `ZDOTDIR` or the home folder. */
const ZSH_FILES = [".zshenv", ".zprofile", ".zshrc", ".zlogin", ".zlogout"]

/**
 * Each hook name of githooks(5), git 2.54.0. A folder that a
 * `core.hooksPath` names, but that is too wide for a folder rule, gets a rule
 * for each of these names. A later git can add a name, so the runner log
 * names each such folder.
 */
const HOOK_NAMES = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "pre-receive",
  "update",
  "proc-receive",
  "post-receive",
  "post-update",
  "reference-transaction",
  "push-to-checkout",
  "pre-auto-gc",
  "post-rewrite",
  "sendemail-validate",
  "fsmonitor-watchman",
  "p4-changelist",
  "p4-prepare-changelist",
  "p4-post-changelist",
  "p4-pre-submit",
  "post-index-change",
]

/** The rc files that bash and sh read from the home folder. */
const BASH_FILES = [
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".bash_logout",
  ".bash_aliases",
  ".profile",
]

/** The files that an X session runs at login. */
const X_FILES = [".xsession", ".xsessionrc", ".xprofile", ".xinitrc"]

/**
 * The parts of a Claude Code config folder that run code or instruct the
 * next session: hooks and the status line (settings), plugins, skills,
 * commands, subagents and the memory file. Not the whole folder: plan mode
 * writes the plan with the Write tool in its `plans` folder.
 */
const CLAUDE_FILES = ["settings.json", "settings.local.json", "CLAUDE.md"]
const CLAUDE_FOLDERS = ["hooks", "plugins", "skills", "commands", "agents"]
const CODEX_FILES = ["config.toml", "hooks.json"]

/**
 * The names that git, a hook manager, Claude Code or VS Code reads in any
 * checkout, at any depth. Git runs a hook at the next commit, and
 * `core.hooksPath` or `core.fsmonitor` in a git config runs a command
 * anywhere: the config of a submodule (`.git/modules`) and the
 * `config.worktree` of a linked worktree too. A file that sends git to
 * another place sends it to another config: `commondir`, a worktree's
 * `gitdir`, the `alternates` of the object store, and the legacy
 * `branches` and `remotes` URL files (gitrepository-layout(5)). A pattern
 * does not hold a rename of the `.git` folder above it, so the checkout of
 * the thread gets exact rules too (`readCheckoutDeny`).
 * Husky, lefthook and pre-commit name the commands of the hooks. A project
 * `.claude/settings.json` holds hooks too. VS Code runs a task of
 * `.vscode/tasks.json` with `"runOn": "folderOpen"`.
 * Codex loads the `.codex/config.toml` of each folder from the project root
 * down to the folder of its thread, with its MCP commands and its rules
 * (runner issue 33). Its sandbox guards only the `.codex` at the top.
 */
const ANY_DEPTH = [
  "**/.git/hooks/**",
  "**/.git/config",
  "**/.git/modules/**/hooks/**",
  "**/.git/modules/**/config",
  "**/.git/worktrees/*/modules/**/hooks/**",
  "**/.git/worktrees/*/modules/**/config",
  "**/.git/worktrees/*/config.worktree",
  "**/.git/commondir",
  "**/.git/worktrees/*/commondir",
  "**/.git/worktrees/*/gitdir",
  "**/.git/modules/**/commondir",
  "**/.git/objects/info/alternates",
  "**/.git/objects/info/http-alternates",
  "**/.git/modules/**/objects/info/alternates",
  "**/.git/modules/**/objects/info/http-alternates",
  "**/.git/branches/**",
  "**/.git/remotes/**",
  "**/.git/info/grafts",
  "**/.git/modules/**/config.worktree",
  "**/.git/modules/**/worktrees/*/gitdir",
  "**/.git/modules/**/worktrees/*/commondir",
  "**/.git/modules/**/branches/**",
  "**/.git/modules/**/remotes/**",
  "**/.git/modules/**/info/grafts",
  "**/.git/worktrees/*/modules/**/config.worktree",
  "**/.git/worktrees/*/modules/**/commondir",
  "**/.git/worktrees/*/modules/**/objects/info/alternates",
  "**/.git/worktrees/*/modules/**/objects/info/http-alternates",
  "**/.git/worktrees/*/modules/**/branches/**",
  "**/.git/worktrees/*/modules/**/remotes/**",
  "**/.git/worktrees/*/modules/**/info/grafts",
  "**/.husky/**",
  "**/lefthook.yml",
  "**/.lefthook.yml",
  "**/lefthook.yaml",
  "**/.lefthook.yaml",
  "**/.pre-commit-config.yaml",
  "**/.claude/settings.json",
  "**/.claude/settings.local.json",
  "**/.vscode/**",
  "**/.codex/config.toml",
  "**/.codex/hooks.json",
  "**/.codex/rules/**",
]

/**
 * The `Edit` deny rules of each place where a written file runs code
 * later. The driver calls it once, at its start: the real path of a link on
 * the way is read then, before a thread can point that link elsewhere.
 * Each path goes through `rulePath`. A file or a folder that does not exist
 * yet gets its rule too, so the agent cannot make it. It throws
 * `LaterRunPathRefused` for a path that a rule cannot pin.
 */
export function denyLaterRun(home = homedir(), env: Env = process.env) {
  const files: string[] = []
  const folders: string[] = []
  const configHome = env.XDG_CONFIG_HOME || join(home, ".config")
  const configHomes = unique([configHome, join(home, ".config")])
  const dataHomes = unique([
    ...absolute([env.XDG_DATA_HOME]),
    join(home, ".local", "share"),
  ])

  // Claude Code: its hooks, plugins and MCP servers run in its next
  // session, the owner's own sessions too, with no sandbox.
  for (const folder of unique([join(home, ".claude"), env.CLAUDE_CONFIG_DIR])) {
    files.push(...CLAUDE_FILES.map((name) => join(folder, name)))
    folders.push(...CLAUDE_FOLDERS.map((name) => join(folder, name)))
    files.push(join(folder, ".claude.json"))
  }
  files.push(join(home, ".claude.json"))

  // Codex: the MCP commands and hooks of its config and the rules of its
  // `rules` folder run in its next session, the owner's own too.
  for (const folder of unique([join(home, ".codex"), env.CODEX_HOME])) {
    files.push(...CODEX_FILES.map((name) => join(folder, name)))
    folders.push(join(folder, "rules"))
  }

  // The shell: each start or end of a shell runs these, the Terminal of the
  // owner and each `zsh -c` too.
  for (const folder of unique([home, env.ZDOTDIR])) {
    files.push(...ZSH_FILES.map((name) => join(folder, name)))
  }
  files.push(...BASH_FILES.map((name) => join(home, name)))
  folders.push(join(home, ".bashrc.d"))
  folders.push(...configHomes.map((folder) => join(folder, "fish")))
  files.push(...X_FILES.map((name) => join(home, name)))

  // macOS loads each plist of the launch agents folder at login and runs
  // its program, the plist of the runner too. A key in `authorized_keys`
  // lets someone sign in, and `ProxyCommand` in `config` runs at the next
  // `ssh`. The logs of the runner run nothing, but the owner reads them
  // after an incident. On Linux the systemd user manager loads each unit
  // and drop-in of the `systemd` folders of the config home, the data home
  // and `$XDG_RUNTIME_DIR` (the runner's unit too), and reads
  // `environment.d`. The D-Bus session bus runs the `Exec=` of a service
  // file in `dbus-1/services` on demand. A desktop session runs each entry
  // of `autostart`, and an X session runs the X files at login.
  folders.push(defaultAgentsFolder(home))
  folders.push(join(home, ".ssh"))
  folders.push(
    env.TILLER_RUNNER_LOGS ?? defaultLogFolder(home, process.platform, env),
  )
  for (const name of ["systemd", "environment.d", "autostart"]) {
    folders.push(...configHomes.map((folder) => join(folder, name)))
  }
  for (const name of ["systemd", "dbus-1"]) {
    folders.push(...dataHomes.map((folder) => join(folder, name)))
  }
  const uid = process.platform === "linux" ? process.getuid?.() : undefined
  const runtimeDirs = unique([
    ...absolute([env.XDG_RUNTIME_DIR]),
    uid === undefined ? undefined : `/run/user/${uid}`,
  ])
  folders.push(...runtimeDirs.map((folder) => join(folder, "systemd")))

  // The global and system git config: `core.hooksPath`, `core.fsmonitor`,
  // `core.pager` or a `!` alias runs a command in each checkout. Git reads
  // a relative path in these variables from the cwd of each git, so no rule
  // can pin it (a gap of runner spec 5.9).
  files.push(join(home, ".gitconfig"))
  files.push(...absolute([env.GIT_CONFIG_GLOBAL, env.GIT_CONFIG_SYSTEM]))
  folders.push(...configHomes.map((folder) => join(folder, "git")))

  // The config of `gh`: an alias or a pager runs a command in the shell of
  // the owner. An agent can still read it, so its own `gh` works, but it
  // cannot sign in or switch the account.
  folders.push(...configHomes.map((folder) => join(folder, "gh")))
  folders.push(ownerGhFolder(home, env))

  // The rule of a folder does not hold a file that is a link out of it, as
  // dotfiles often make these: the target gets a rule too. No rule for a
  // file that is missing: on Linux the sandbox puts a device in its place,
  // and `gh` cannot read that.
  const linkable = [
    ...configHomes.map((folder) => join(folder, "git", "config")),
    ...unique([
      ...configHomes.map((folder) => join(folder, "gh")),
      ownerGhFolder(home, env),
    ]).flatMap((folder) => [
      join(folder, "config.yml"),
      join(folder, "hosts.yml"),
    ]),
  ]

  for (const path of [...files, ...folders].map((path) => resolvePath(path))) {
    if (globAbove(path)) throw new LaterRunPathRefused(path)
  }
  // After the check: the rule of the folder already holds these paths, so a
  // glob character in the name of the folder is no reason to refuse them.
  files.push(...linkable.filter((path) => existsSync(path)))
  return unique([
    ...rulesOf(files, folders),
    ...ANY_DEPTH.map((pattern) => `Edit(//${pattern})`),
  ])
}

/**
 * A place of `denyLaterRun` that a rule cannot pin. A glob character in a
 * folder above the last one leaves that folder free to move, as for the
 * data folder (`DataFolderRefused`).
 */
export class LaterRunPathRefused extends Error {
  constructor(path: string) {
    super(
      `The path ${path} has one of * ? [ ] \\ in a folder above its last one, so the deny rule of a Claude thread cannot hold it. Rename that folder, or set the variable that names it to a folder with no such character.`,
    )
    this.name = "LaterRunPathRefused"
  }
}

/** The most includes in a row that the read of the global git config follows. */
const MAX_INCLUDE_DEPTH = 5
/** The most config files that the read of the global git config opens. */
const MAX_INCLUDE_FILES = 20

/** The time that the read of the git config includes takes at most. */
const INCLUDE_READ_MS = 10_000
/**
 * The largest config file that the include read opens: the tail of git's
 * output that the runner keeps (`OUTPUT_TAIL_BYTES` of the git module).
 */
const MAX_CONFIG_BYTES = 65_536
/** The largest `.git` file or `commondir` file that the walk reads. */
const MAX_POINTER_BYTES = 4096

/**
 * The exact `Edit` rules of the checkout that holds `cwd`, of the system
 * git config, and of each file that the global, system, repository or
 * worktree git config includes. The driver reads them once, as it starts,
 * with the runner's git:
 * - A linked worktree's `.git` file names its git folder, and `commondir`
 *   names the shared one. A thread that points either at a folder of its
 *   own makes git run that folder's `core.fsmonitor` at the next
 *   `git status`.
 * - The shared `config` and `hooks`, and the `config.worktree` of the work
 *   tree. A pattern at any depth does not hold a rename of the `.git`
 *   folder above it, but the sandbox refuses to move a folder above an
 *   exact rule (live run of Claude Code 2.1.332).
 * - The system config runs code as the global config does
 *   (`git var GIT_CONFIG_SYSTEM`). Homebrew's belongs to the owner.
 * - A file that `include.path` or `includeIf.<condition>.path` names runs
 *   code as the config that names it does.
 * - Each `.git` below the top of the work tree, and the `.git` of each
 *   submodule that `.gitmodules` names, by its exact path too. A thread that
 *   points the `.git` file of a submodule at a folder of its own makes the
 *   superproject's `git status` run that folder's `core.fsmonitor`. The
 *   exact rule also stops a move of the submodule folder. The `.git` at the
 *   top gets no such rule, as git writes inside it at each commit. A
 *   submodule path whose rule would be in a git folder of the checkout
 *   (`.`, `sub/..`, `.git/x`, or a link to one) gets none, with a warning.
 * - The folder that the `core.hooksPath` of the checkout names, as git
 *   reads it at a commit (`hooksPath`), and each value of the global and
 *   system configs and their includes, whatever the condition. A relative
 *   value counts in each submodule too. A value that git cannot read, that
 *   is empty or `%(prefix)/` gets no rule, with a warning. A folder that is
 *   too wide for a folder rule, as it holds a git folder of the checkout or
 *   the home folder (`.`, `.git`, `~`), is in a git folder but not in a hooks
 *   folder (`.git/objects`), or is the top of a work tree, gets a rule for
 *   each hook name only (`HOOK_NAMES`), with a warning.
 * Each `.git` entry from `cwd` up to `/` gets its rules from its own bytes
 * too (`walkGitEntries`), so a checkout that git cannot read still gets
 * them. A relative value also resolves against the folder of each `.git`
 * entry: git skips a broken one (its `HEAD` or `refs`) and goes on to the
 * next `.git` above it, and the hooks of an outer checkout run at its own
 * top. With no `.git` above `cwd`, a relative value resolves against
 * `cwd`, where a later `git init` puts the top. It rejects only when a
 * config that the read must open is there but the runner cannot read it,
 * as after `chmod 000` on the file or on a folder above it, or when git
 * fails on it. git stops at an include or a `.git/config` that it cannot
 * open, but not at a global config at mode 000. The read rejects there
 * too: a thread can make the file readable later, and the files that run
 * code are unknown.
 */
export async function readCheckoutDeny(
  cwd: string,
  home = homedir(),
  env: Env = process.env,
): Promise<string[]> {
  // The system config does not depend on the checkout. Git reads it from
  // `/`, so a checkout that git cannot read does not break this read.
  const [folders, system, ownHooks] = await Promise.all([
    gitFolders(cwd),
    systemConfig("/"),
    hooksPath(cwd),
  ])
  const systemFiles = unique([
    ...system.paths,
    ...absolute([env.GIT_CONFIG_SYSTEM]),
  ])
  if (!system.named) {
    console.warn(
      `git could not name its system config, so the deny rules name each path it may be: ${systemFiles.join(", ")}`,
    )
  }
  const walked = walkGitEntries(cwd)
  // The top of each work tree of the checkout: git's, and the folder of the
  // nearest `.git` entry, which git skips while that entry is broken.
  const tops = unique([
    ...(folders === null ? [] : [folders.top]),
    ...(walked.top === undefined ? [] : [walked.top]),
  ])
  // A file that the repository or worktree config includes runs code as
  // that config does, so each such config is a root of the include read.
  const repoConfigs = [
    ...walked.files,
    ...(folders === null
      ? []
      : [
          join(folders.common, "config"),
          join(folders.gitDir, "config.worktree"),
        ]),
  ].filter((file) => ["config", "config.worktree"].includes(basename(file)))
  const {
    files: includes,
    hooks: includeHooks,
    hidden,
  } = await readIncludes(
    [...gitConfigFiles(home, env), ...systemFiles, ...unique(repoConfigs)],
    home,
    tops,
  )
  if (hidden.length > 0) {
    throw new Error(
      `The runner cannot read these git config files, or git fails on them: ${unique(hidden).join(", ")}. So it does not know which files run code in the checkout of ${cwd}. Make them readable and valid, then restart the runner.`,
    )
  }
  const files = [...systemFiles, ...includes]
  const hooks: string[] = []
  files.push(...walked.files)
  hooks.push(...walked.hooks)
  if (folders !== null) {
    const dotGit = join(folders.top, ".git")
    if (isFile(dotGit)) files.push(dotGit)
    files.push(join(folders.common, "config"))
    files.push(join(folders.gitDir, "config.worktree"))
    files.push(join(folders.gitDir, "commondir"))
    files.push(join(folders.common, "commondir"))
    hooks.push(join(folders.common, "hooks"))
  }
  // The git folders of the checkout, as written and after each link, in
  // lower case: a Mac disk ignores case, so `.GIT/x` is in `.git`.
  const gitPlaces = (
    folders === null
      ? []
      : withReal([join(folders.top, ".git"), folders.gitDir, folders.common])
  ).map((path) => path.toLowerCase())
  const forms = (path: string) =>
    withReal([path]).map((form) => form.toLowerCase())
  // A rule on a path in a git folder blocks git's own writes there, such as
  // `.git/index.lock` at each `git add`.
  const inGit = (path: string) =>
    forms(path).some((form) =>
      gitPlaces.some((place) => form === place || form.startsWith(`${place}/`)),
    )
  // A folder rule (`<folder>/**`) on a git folder or a folder above it does
  // the same.
  const overGit = (path: string) =>
    forms(path).some((form) =>
      gitPlaces.some(
        (place) =>
          form === place || form === "/" || place.startsWith(`${form}/`),
      ),
    )
  // A folder rule on the home folder or a folder above it denies each write
  // there.
  const homeForms = withReal([home]).map((path) => path.toLowerCase())
  const overHome = (path: string) =>
    forms(path).some((form) =>
      homeForms.some(
        (place) =>
          form === place || form === "/" || place.startsWith(`${form}/`),
      ),
    )
  // The stock hooks folders, where a folder rule blocks no write of git.
  const hookPlaces = (
    folders === null
      ? []
      : withReal([join(folders.gitDir, "hooks"), join(folders.common, "hooks")])
  ).map((path) => path.toLowerCase())
  const inHooks = (path: string) =>
    forms(path).some((form) =>
      hookPlaces.some(
        (place) => form === place || form.startsWith(`${place}/`),
      ),
    )
  // The top of each submodule, as an absolute path.
  const submodules: string[] = []
  for (const top of tops) {
    const modules = await submodulePaths(top)
    const refused = [...modules.refused]
    for (const path of modules.paths) {
      // A link in the work tree can still lead into a git folder.
      if (inGit(join(top, path, ".git"))) refused.push(path)
      else submodules.push(join(top, path))
    }
    if (refused.length > 0) {
      console.warn(
        `The .gitmodules of ${top} names a submodule path that is not a folder inside the work tree, or is not UTF-8, so it gets no exact rule: ${refused.map((path) => JSON.stringify(path)).join(", ")}`,
      )
    }
  }
  files.push(...submodules.map((path) => join(path, ".git")))
  // A `.git` file or folder in any folder below the top, never the top one.
  const nested = withReal(tops).flatMap((path) => [
    `Edit(/${rulePath(path)}/*/**/.git)`,
    `Edit(/${rulePath(path)}/*/**/.git/**)`,
  ])
  // Each `core.hooksPath`: the one that git reads at a commit in the
  // checkout, expanded by git, and each one of the global and system
  // configs and their includes, as written. A relative path resolves
  // against the top of the work tree, of each checkout above it and of
  // each submodule, where a global value applies too. git-config(1),
  // core.hooksPath: "A relative path is taken as relative to the directory
  // where the hooks are run". githooks(5): "Before Git invokes a hook, it
  // changes its working directory to either $GIT_DIR in a bare repository
  // or the root of the working tree in a non-bare repository."
  const ownPath = ownHooks.read ? ownHooks.path : null
  const values = [...(ownPath === null ? [] : [ownPath]), ...includeHooks]
  // With no `.git` above `cwd`, a later `git init` puts the top at `cwd`.
  // A value of an outer checkout's config resolves against its own top,
  // even while the inner checkout is sound.
  const bases = unique([
    ...(tops.length > 0 ? tops : [resolvePath(cwd)]),
    ...walked.folders,
    ...submodules,
  ])
  const noRule: string[] = []
  const namesOnly: string[] = []
  const noWide: string[] = []
  const hookFolders: string[] = []
  // `unique` drops an empty value, which must still get its warning.
  for (const value of new Set(values)) {
    const shown = value === "" ? '""' : value
    const path = value.replace(/^:\(optional\)/, "")
    const why =
      path === ""
        ? "it is empty"
        : path.startsWith("%(prefix)/")
          ? "each git expands %(prefix)/ in its own way"
          : null
    const expanded =
      why !== null
        ? null
        : path.startsWith("~")
          ? includeTarget(path, "/", home)
          : path
    if (why !== null || expanded === null) {
      noRule.push(
        `${shown} (${why ?? "it names the home folder of another user"})`,
      )
      continue
    }
    // Each place with the top of the work tree it resolves against, if any.
    const places: [string, string | null][] = isAbsolute(expanded)
      ? [[expanded, null]]
      : bases.map((base) => [join(base, expanded), base])
    for (const [place, base] of places) {
      // A folder rule on the top of a work tree, or above it, denies the
      // whole work tree, such as `.` in a submodule.
      const whole =
        base !== null && (place === base || base.startsWith(`${place}/`))
      const wide =
        overGit(place) || (inGit(place) && !inHooks(place))
          ? "would block git in the checkout"
          : overHome(place)
            ? "would deny the whole home folder"
            : whole
              ? "would deny the whole work tree there"
              : null
      if (wide === null) {
        hookFolders.push(place)
        continue
      }
      // Git writes no file with a hook name, so these rules block no write
      // of git.
      files.push(...HOOK_NAMES.map((name) => join(place, name)))
      namesOnly.push(place)
      noWide.push(`${shown} (a rule on ${place} ${wide})`)
    }
  }
  hooks.push(...hookFolders)
  const hooksGap = ownHooks.read
    ? null
    : `core.hooksPath could not be read (${ownHooks.why}), so only the stock hooks folders are denied`
  if (folders === null && walked.files.length > 0) {
    const also = hooksGap === null ? "" : `, and ${hooksGap}`
    console.warn(
      `git could not read the checkout of ${cwd}, so its deny rules come from the .git entries above it${also}`,
    )
  } else if (hooksGap !== null) {
    console.warn(`For the checkout of ${cwd}, ${hooksGap}`)
  }
  if (noRule.length > 0) {
    console.warn(
      `For the checkout of ${cwd}, this core.hooksPath gets no rule: ${unique(noRule).join(", ")}`,
    )
  }
  if (noWide.length > 0) {
    console.warn(
      `For the checkout of ${cwd}, this core.hooksPath gets a rule only for each hook name of git 2.54.0, so a hook that a later git adds is open there: ${unique(noWide).join(", ")}`,
    )
  }
  // A glob character in a folder name above a rule leaves that folder free
  // to move. A folder rule is not exact, so the folder's own name counts.
  const loose = [
    ...submodules
      .map((path) => join(path, ".git"))
      .filter((path) => globAbove(path)),
    ...hookFolders.filter((folder) => globAbove(join(folder, "_"))),
    ...namesOnly.filter((place) => globAbove(join(place, "pre-commit"))),
  ]
  if (loose.length > 0) {
    console.warn(
      `These deny rules cannot hold a move of a folder above them, because a folder name has a glob character: ${unique(loose).join(", ")}`,
    )
  }
  return unique([...rulesOf(files, hooks), ...nested])
}

/** The global git config files, which git reads in each checkout. */
function gitConfigFiles(home: string, env: Env): string[] {
  const configHome = env.XDG_CONFIG_HOME || join(home, ".config")
  return unique([
    join(home, ".gitconfig"),
    join(configHome, "git", "config"),
    join(home, ".config", "git", "config"),
    ...absolute([env.GIT_CONFIG_GLOBAL]),
  ])
}

/**
 * Each file that the config files include, at most `MAX_INCLUDE_DEPTH`
 * includes deep, with at most `MAX_INCLUDE_FILES` files read, and in at
 * most `INCLUDE_READ_MS` in all. It always reads the roots. It reads an
 * included file only when its real path is in the home folder or under
 * `top`, the top of the checkout: a path outside both gets its rule but is
 * not opened. It opens only a regular file of
 * at most `MAX_CONFIG_BYTES`: a FIFO would hold git until its time limit,
 * and a larger output is cut. Each condition of `includeIf` counts as met.
 * It also gives each `core.hooksPath` of the files it reads, as written
 * (`hooks`), so a value under `includeIf "onbranch:..."` counts on every
 * branch. A file that is there but that the runner cannot read comes back
 * in `hidden`: one that it opens, or one in the home folder or under a top
 * in a folder that it cannot open. So does a file that git fails on. git
 * stops at such an include or `.git/config` too, but not at a global
 * config at mode 000: a thread can make that file readable later, with
 * values that no rule covers.
 */
async function readIncludes(
  roots: readonly string[],
  home: string,
  tops: readonly string[],
): Promise<{ files: string[]; hooks: string[]; hidden: string[] }> {
  const deadline = Date.now() + INCLUDE_READ_MS
  const open = [home, ...tops].map((folder) => realOf(resolvePath(folder)))
  const found = new Set<string>()
  const hooks: string[] = []
  const hidden: string[] = []
  const read = new Set<string>()
  let level = roots.map((root) => resolvePath(root))
  for (let depth = 0; depth < MAX_INCLUDE_DEPTH && level.length > 0; depth++) {
    const next: string[] = []
    for (const file of level) {
      const real = realOf(file)
      if (read.has(real) || read.size >= MAX_INCLUDE_FILES) continue
      const inOpen = open.some(
        (folder) => real === folder || real.startsWith(`${folder}/`),
      )
      if (depth > 0 && !inOpen) continue
      if (!isSmallFile(real, MAX_CONFIG_BYTES)) {
        if (inOpen && unreadable(real)) hidden.push(real)
        continue
      }
      // `git config --file` gives exit 1 with only a warning for a file
      // that it cannot open, as for no match, as at mode 000.
      if (unreadable(real)) {
        hidden.push(real)
        continue
      }
      const left = deadline - Date.now()
      if (left <= 0) return { files: [...found], hooks, hidden }
      read.add(real)
      // One file at a time, so the count bound holds.
      const values = await includePaths(file, left)
      if (!values.read) hidden.push(real)
      hooks.push(...values.hooks)
      for (const value of values.includes) {
        const target = includeTarget(value, file, home)
        if (target === null) continue
        found.add(target)
        next.push(target)
      }
    }
    level = next
  }
  return { files: [...found], hooks, hidden }
}

/**
 * The path that an include names, as git reads it: `~/` starts at the home
 * folder, `~user/` at the home folder of that user, and a relative path
 * starts at the folder of the file that holds the include. Null for the
 * home folder of another user, which the runner cannot write.
 */
function includeTarget(
  value: string,
  file: string,
  home: string,
): string | null {
  if (value === "~" || value.startsWith("~/")) {
    return join(home, value.slice(1))
  }
  if (value.startsWith("~")) {
    const slash = value.indexOf("/")
    const user = slash === -1 ? value.slice(1) : value.slice(1, slash)
    const own = ownUser()
    if (own === null || user !== own.username) return null
    return join(own.homedir, slash === -1 ? "" : value.slice(slash))
  }
  return resolvePath(dirname(file), value)
}

/** The user that the runner runs as, else null when the system has none. */
function ownUser(): { username: string; homedir: string } | null {
  try {
    const { username, homedir: folder } = userInfo()
    return { username, homedir: folder }
  } catch {
    return null
  }
}

/**
 * The rules of each `.git` entry from `cwd` up to `/`, read from its own
 * bytes and never with git, so that a checkout that git cannot read (a
 * broken `HEAD`) still gets them. A `.git` folder gets its `config`,
 * `commondir`, `config.worktree` and `hooks`. A `.git` file gets its own
 * rule, and the git folder that its `gitdir:` line names gets the same as
 * a `.git` folder. The shared folder that a `commondir` names gets its
 * `config`, `commondir` and `hooks`. It walks from the real path of `cwd`
 * too. `top` is the folder of the nearest entry: the top of the work tree
 * that git reads once that entry is sound again. `folders` holds the
 * folder of each entry.
 */
function walkGitEntries(cwd: string): {
  files: string[]
  hooks: string[]
  top: string | undefined
  folders: string[]
} {
  const files: string[] = []
  const hooks: string[] = []
  const folders: string[] = []
  let top: string | undefined
  const start = resolvePath(cwd)
  for (const from of unique([start, realOf(start)])) {
    for (let folder = from; ; folder = dirname(folder)) {
      const dotGit = join(folder, ".git")
      if (isFolder(dotGit)) {
        top ??= folder
        folders.push(folder)
        // No rule on the folder itself: git writes inside it at each commit.
        pinGitFolder(dotGit, files, hooks)
      } else if (isSmallFile(dotGit, MAX_POINTER_BYTES)) {
        top ??= folder
        folders.push(folder)
        files.push(dotGit)
        const line = readSmall(dotGit)
          ?.split("\n")
          .find((text) => text.startsWith("gitdir: "))
        const gitDir = line?.slice("gitdir: ".length).trim()
        if (gitDir) {
          pinGitFolder(resolvePath(folder, gitDir), files, hooks)
          // The kernel resolves a `..` after a link, and `resolvePath`
          // resolves it as text: `link/../x` opens the `x` beside the
          // target of `link`. So the folder that git opens gets its rules.
          const opened = openedPath(
            gitDir.startsWith("/") ? gitDir : `${folder}/${gitDir}`,
          )
          if (opened !== null) pinGitFolder(opened, files, hooks)
        }
      } else if (isLink(dotGit)) {
        // A link that names nothing yet, or loops: git cannot read it now,
        // and the rule keeps a thread from pointing it at a git folder. The
        // folder it names gets the rules too, so a thread cannot make it.
        files.push(dotGit)
        const end = deadEnd(dotGit)
        if (end !== null) pinGitFolder(end, files, hooks)
      }
      if (dirname(folder) === folder) break
    }
  }
  return {
    files: unique(files),
    hooks: unique(hooks),
    top,
    folders: unique(folders),
  }
}

/**
 * The real path of `path` as the kernel opens it, with each `..` after the
 * link that comes before it, else null when it does not exist.
 */
function openedPath(path: string): string | null {
  try {
    return realpathSync.native(path)
  } catch {
    return null
  }
}

/**
 * The path that a chain of links ends at when nothing is there yet, else
 * null: for a loop, or a chain that ends at a file of another kind.
 */
function deadEnd(link: string): string | null {
  let at = link
  for (let hop = 0; hop < 40; hop++) {
    let next: string
    try {
      next = resolvePath(dirname(at), readlinkSync(at))
    } catch {
      return null
    }
    try {
      if (!lstatSync(next).isSymbolicLink()) return null
    } catch {
      return next
    }
    at = next
  }
  return null
}

/** Whether the path itself is a link, whatever it names. */
function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

/** Adds the rules of one git folder and of the shared folder it names. */
function pinGitFolder(gitDir: string, files: string[], hooks: string[]) {
  files.push(join(gitDir, "config"))
  files.push(join(gitDir, "commondir"))
  files.push(join(gitDir, "config.worktree"))
  hooks.push(join(gitDir, "hooks"))
  const commonDir = readSmall(join(gitDir, "commondir"))?.trim()
  if (!commonDir) return
  // As for a gitdir line, the folder that git opens can differ from the
  // text when a link comes before a `..`, so both get the rules.
  const opened = openedPath(
    commonDir.startsWith("/") ? commonDir : `${gitDir}/${commonDir}`,
  )
  for (const common of unique([
    resolvePath(gitDir, commonDir),
    ...(opened === null ? [] : [opened]),
  ])) {
    files.push(join(common, "config"))
    files.push(join(common, "commondir"))
    hooks.push(join(common, "hooks"))
  }
}

/** The text of a regular file of at most `MAX_POINTER_BYTES`, else null. */
function readSmall(path: string): string | null {
  if (!isSmallFile(path, MAX_POINTER_BYTES)) return null
  try {
    return readFileSync(path, "utf8")
  } catch {
    return null
  }
}

/** Whether the path, through any link, is a regular file of at most `bytes`. */
function isSmallFile(path: string, bytes: number): boolean {
  try {
    const stat = statSync(path)
    return stat.isFile() && stat.size <= bytes
  } catch {
    return false
  }
}

/**
 * Whether the path is there but the runner cannot read it, as when a folder
 * above it has mode 000. A path that is not there is not hidden.
 */
function unreadable(path: string): boolean {
  try {
    accessSync(path, constants.R_OK)
    return false
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code !== "ENOENT" && code !== "ENOTDIR"
  }
}

/** Whether the path, through any link, is a folder. */
function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Whether the path is a file, not a folder or a link. */
function isFile(path: string): boolean {
  try {
    return lstatSync(path).isFile()
  } catch {
    return false
  }
}

/** The rules of each file and each folder, with their real paths. */
function rulesOf(files: readonly string[], folders: readonly string[]) {
  return [
    ...withReal(files).map((path) => `Edit(/${rulePath(path)})`),
    ...withReal(folders).map((path) => `Edit(/${rulePath(path)}/**)`),
  ]
}

/**
 * Each path as an absolute path, plus its real path when a link is on the
 * way: a `~/.zshrc` that links into a dotfiles checkout is written there.
 */
function withReal(paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    const absolute = resolvePath(path)
    const real = realOf(absolute)
    return real === absolute ? [absolute] : [absolute, real]
  })
}

/**
 * The real path of a path, through the nearest folder above it that
 * exists. A `~/.config` that links into a dotfiles checkout moves
 * `~/.config/fish` there before the agent makes it. A link whose target
 * does not exist yet is followed too: a write through it makes the target,
 * and the sandbox checks the target. At most 40 links in a row, as macOS
 * allows (`MAXSYMLINKS`).
 */
function realOf(path: string, links = 0): string {
  try {
    return realpathSync(path)
  } catch {
    // It does not exist yet, or a link on the way names nothing yet.
  }
  if (links < 40) {
    try {
      const target = readlinkSync(path)
      return realOf(resolvePath(dirname(path), target), links + 1)
    } catch {
      // Not a link.
    }
  }
  const parent = dirname(path)
  return parent === path ? path : join(realOf(parent, links), basename(path))
}

/** The absolute paths of the values: git reads a relative one from its cwd. */
function absolute(values: readonly (string | undefined)[]): string[] {
  return unique(values).filter((value) => isAbsolute(value))
}

/** The values with no `undefined` and no empty string, each once. */
function unique(values: readonly (string | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))]
}
