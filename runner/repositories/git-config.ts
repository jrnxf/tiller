// The repository that git finds from a folder, and the paths that its config
// names (runner spec 5.11): each config file that git reads, each file that
// an `include.path` names, `core.hooksPath`, and each program that a
// command of the config names by its path. An `includeIf` is unsafe. The trust
// rule of `path.ts` checks each one, because another user who can write one
// of them can make git run a command. The global and system config are not
// read: they are the owner's own setup, not the repository's. The parse of
// the text of `git config` is pure, so a test reads fixed text.
import { spawnSync } from "node:child_process"
import { statSync } from "node:fs"
import { join } from "node:path"

import { ownerTool, trustedFile, trustedPath } from "../system/tools"

/**
 * The paths of the config of one repository, as git names them: each one is
 * absolute, or relative to the folder where git runs. A relative path keeps
 * its `..` parts, because a `..` after a link goes to the folder above the
 * target of the link. `programs` gives the program of each command of a
 * known tool (`commandPaths`) that names it by its path, and each path of
 * an `ext::` address. `asks` gives each shell setting: a command that is
 * not one of the known tool shapes, with its key, its file, its text and
 * each path that the reader finds in it (`addCommand`). Those paths are
 * not in `programs`: the trust rule checks them at each use of an approval
 * of the owner.
 * `tools` gives the setting of each program of a known tool by its path
 * (`commandPaths`), so that the trust rule can check where it is.
 * `unsafe` is true when the config holds an `includeIf`, whose file git may
 * take later, when an include path or `core.hooksPath` starts with
 * `~name`, `%(` or `:(`, which git expands or strips to a path that the
 * rule does not know, when an `ext::` address holds a word that the rule
 * cannot read, when the base of an `insteadOf` is the start of `ext::`,
 * which makes an `ext::` address from the rest of a remote address, when
 * the config sets `protocol.allow` or `protocol.ext.allow` to a value
 * other than `never`, which lets git run an `ext::` address from any key
 * that names a remote, and when a `remote.<name>.vcs` holds a `/`, which
 * makes git run `git-remote-<vcs>` as a path. `commands` is true when the config holds a command: a key
 * whose value git runs, or an `ext::` address, whose words git runs.
 * `keys` gives each key that names each path, with the config file that
 * sets it (`Setting`), in config order. A key is as git spells it: the
 * section and the name in lower case, and a quoted subsection as the config
 * spells it (`core.hookspath`, `filter.LFSx.clean`). Git folds an old-style
 * subsection (`[filter.LFSx]`) to lower case, and the key follows git.
 * `remotes` gives each local repository that a remote of the config names
 * (`localPath`), absolute or relative to the root of the work tree, and
 * `legacy` gives the old remote file that names a remote with no key.
 */
export type ConfigPaths = {
  files: string[]
  hooks: string[]
  programs: string[]
  asks: ShellSetting[]
  tools: Map<string, CommandSetting[]>
  unsafe: boolean
  commands: boolean
  keys: Map<string, Setting[]>
  remotes: string[]
  legacy: Map<string, string>
}

/**
 * A key of the config, and the absolute path of the config file that sets
 * it, as `git config --show-origin` gives it: `git config --file <file>
 * --unset-all <key>` removes it.
 */
export type Setting = { key: string; file: string }

/**
 * A setting of a command key, with `value`, the command as the config file
 * holds it.
 */
export type CommandSetting = Setting & { value: string }

/**
 * A shell setting (`ConfigPaths.asks`): its key, file and text, `paths`,
 * each path that the reader finds in its words (`addCommand`), absolute or
 * relative to the folder where the command runs, `unread`, true when the
 * reader cannot know each path (a `$`, a backtick), `placeholders`, each
 * placeholder that git fills with a file of the work tree (`%f`), and
 * `blocked`, true when git puts that file in the place of the program,
 * where no approval can pin it.
 */
export type ShellSetting = CommandSetting & {
  paths: string[]
  /**
   * The words of `paths` that the command runs: a program named by its
   * path, and a script that an interpreter runs (`runShape`).
   */
  runs: string[]
  /**
   * True when a program of the command reads code from the folder where it
   * runs, with no word that names the file (`make`, `npm`, `python3 -c`).
   */
  cwdCode: boolean
  unread: boolean
  placeholders: string[]
  blocked: boolean
}

/**
 * The keys whose value is a command that git runs (git-config(1)): a
 * monitor, an editor, a pager, a proxy, a helper, a filter, a driver, a
 * tool, a key command, a remote program, a mail program, a tunnel, a web
 * server or a hook of the config (`hook.<name>.command`, which git runs as
 * a hook, and the hook of `git gc`).
 */
const COMMAND_KEY = new RegExp(
  "^(" +
    [
      "core\\.(fsmonitor|sshcommand|editor|pager|askpass|gitproxy|alternaterefscommand)",
      "sequence\\.editor",
      "pager\\..+",
      "interactive\\.difffilter",
      "gpg(\\..+)?\\.program",
      "gpg\\.ssh\\.defaultkeycommand",
      "diff\\.external",
      "(filter|diff|merge)\\..+\\.(clean|smudge|process|textconv|command|driver)",
      "(difftool|mergetool|man|browser|guitool)\\..+\\.(cmd|path)",
      "credential(\\..+)?\\.helper",
      "remote\\..+\\.(uploadpack|receivepack)",
      "trailer\\..+\\.(command|cmd)",
      "tar\\..+\\.command",
      "sendemail\\.(.+\\.)?(smtpserver|sendmailcmd|tocmd|cccmd|headercmd)",
      "uploadpack\\.packobjectshook",
      "hook\\..+\\.command",
      "gc\\.(recenthook|recentobjectshook)",
      "imap\\.tunnel",
      "instaweb\\.httpd",
      "svn(-remote\\..+)?\\.authorsprog",
      "lfs\\.extension\\..+\\.(clean|smudge)",
      "lfs\\.customtransfer\\..+\\.path",
    ].join("|") +
    ")$",
  "s",
)

/**
 * The keys of an alias. Each alias of a repository config counts as a
 * command, with a `!` or with none.
 */
const ALIAS_KEY = /^alias\..+$/s

/**
 * The keys whose value runs as a shell command only when it starts with
 * `!`: the update mode of a submodule.
 */
const BANG_KEY = /^submodule\..+\.update$/s

/** The keys whose value git runs as one path, with no shell (git 2.54). */
const PATH_KEY =
  /^(core\.(askpass|gitproxy)|gpg(\..+)?\.program|(difftool|mergetool|browser|man)\..+\.path|sendemail\.(.+\.)?smtpserver|svn\.authorsprog)$/s

/**
 * The keys whose value is a remote address: an `ext::` address is a command
 * that git runs (git-remote-ext(1)).
 */
const URL_KEY = /^remote\..+\.(url|pushurl)$/s

/** The prefix of an address of the `ext` transport. */
const EXT = "ext::"

/** The most times that a quoted word is split again (`sh -c '...'`). */
const MAX_DEPTH = 8

/**
 * A value of `core.fsmonitor` that git reads as a switch, not as a command:
 * a boolean, `0`, or a whole number of at most 9 digits that does not start
 * with `0`. Each other value counts as a command.
 */
const SWITCH = /^(true|false|yes|no|on|off|[+-]?(0|[1-9]\d{0,8}))$/i

/** One word of a command: `word` as the shell reads it, `raw` as written. */
type Word = { word: string; raw: string }

/**
 * The words of a command, when the shell reads it as plain words: split at
 * a space and a tab, with single quotes, double quotes and a backslash read
 * as the shell reads them. Null for each other command: one with a `$`, a
 * backtick, a line break or a NUL anywhere, one with one of `;&|()<>`, a
 * glob or a brace outside quotes, a `#` at the start of a word, a `~` other
 * than a `~/` at the start of a word, a quote that does not close, or a
 * backslash at the end.
 */
function literalWords(command: string): Word[] | null {
  if (/[$`\r\n\0]/.test(command)) return null
  const words: Word[] = []
  let word = ""
  let start = -1
  let quote: string | null = null
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at] ?? ""
    const next = command[at + 1] ?? ""
    if (quote === "'") {
      if (char === quote) quote = null
      else word += char
    } else if (quote === '"') {
      if (char === quote) quote = null
      else if (char === "\\" && (next === '"' || next === "\\")) {
        word += next
        at += 1
      } else word += char
    } else if (char === " " || char === "\t") {
      if (start >= 0) words.push({ word, raw: command.slice(start, at) })
      word = ""
      start = -1
    } else {
      if (start < 0) {
        if (char === "#" || (char === "~" && next !== "/")) return null
        start = at
      } else if (char === "~") return null
      if (/[;&|()<>*?[\]{}]/.test(char)) return null
      if (char === "'" || char === '"') quote = char
      else if (char === "\\") {
        if (at + 1 >= command.length) return null
        word += next
        at += 1
      } else word += char
    }
  }
  if (quote !== null) return null
  if (start >= 0) words.push({ word, raw: command.slice(start) })
  return words
}

/**
 * A tool whose own commands count as safe: the program word, the word after
 * it for each key that the tool writes (by section and name, `filter.clean`),
 * and each word that the tool writes after that one. Only the program word
 * may be quoted.
 */
type Tool = {
  program: (word: string) => boolean
  second: Readonly<Record<string, string>>
  later: RegExp
}

/**
 * The commands that git-lfs and git-crypt write to the config of a
 * repository. git-lfs writes its plain name under the keys of a filter.
 * git-crypt writes its own path in double quotes under the keys of a filter
 * and the text converter of a diff, with the name of a key after a
 * `--key-name=`.
 */
const TOOLS: readonly Tool[] = [
  {
    program: (word) => word === "git-lfs",
    second: {
      "filter.clean": "clean",
      "filter.smudge": "smudge",
      "filter.process": "filter-process",
    },
    later: /^(--skip|--|%f)$/,
  },
  {
    program: (word) =>
      word.endsWith("/git-crypt") &&
      !word.includes("%") &&
      trustedFile(word) !== null,
    second: {
      "filter.smudge": "smudge",
      "filter.clean": "clean",
      "diff.textconv": "diff",
    },
    later: /^--key-name=[A-Za-z0-9_-]+$/,
  },
]

/**
 * The words of a command as the shell splits them: at a space, a tab, a
 * newline and each of ``;&|()<>` ``, with the quotes and the backslashes
 * removed.
 */
function wordsOf(
  command: string,
  comments = false,
  globs?: Set<number>,
): string[] {
  const text = command.replace(/^[ \t\n]+|[ \t\n]+$/g, "")
  const words: string[] = []
  let word = ""
  let quote: string | null = null
  let quoted = false
  // The word holds `*`, `?` or `[...]` outside quotes, so the shell can
  // expand it. A `[` with no `]` after it is no glob (`[ -n x ]`).
  let loose = false
  let bracket = false
  const push = () => {
    if (word === "") return
    if (loose) globs?.add(words.length)
    words.push(word)
  }
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? ""
    if (quote !== null) {
      if (char === quote) quote = null
      else if (char === "\\" && quote === '"' && text[at + 1] === "\n") {
        at += 1
      } else if (
        char === "\\" &&
        quote === '"' &&
        /[$`"\\\n]/.test(text[at + 1] ?? "")
      ) {
        at += 1
        word += text[at] ?? ""
      } else word += char
    } else if (char === '"' || char === "'") {
      quote = char
      quoted = true
    } else if (comments && char === "#" && word === "" && !quoted) {
      while (at + 1 < text.length && text[at + 1] !== "\n") at += 1
    } else if (char === "\\" && text[at + 1] === "\n") {
      at += 1
    } else if (char === "\\" && at + 1 < text.length) {
      at += 1
      word += text[at] ?? ""
    } else if (/[ \t\n;&|()<>`]/.test(char)) {
      push()
      word = ""
      quoted = false
      loose = false
      bracket = false
    } else {
      if (/[*?]/.test(char) || (char === "]" && bracket)) loose = true
      if (char === "[") bracket = true
      word += char
    }
  }
  push()
  return words
}

/**
 * The words of an `ext::` command: git splits it at each space, with no
 * shell. `%%` is a `%`, and `%S`, `%s`, `%G` and `%V` are filled in by git.
 * Null when a word holds an escaped space (`% `), whose path the rule does
 * not rebuild.
 */
function extWordsOf(command: string): string[] | null {
  const words = command.split(" ").filter((word) => word !== "")
  if (words.some((word) => /(^|[^%])(%%)*%$/.test(word))) return null
  return words.map((word) => word.replaceAll("%%", "%"))
}

/**
 * The words that git runs from the value of the key `key` with no shell, as
 * git splits them: the value as one path for a `PATH_KEY` key (a proxy up
 * to the host part), and the words of a key that git splits itself. None
 * for a key that git runs with a shell.
 */
function plainWordsOf(key: string, value: string): string[] {
  if (key === "core.gitproxy") return [value.split(" for ")[0] ?? ""]
  if (PATH_KEY.test(key)) return [value]
  if (key === "instaweb.httpd") return value.split(/[ \t\n]+/)
  if (key !== "gpg.ssh.defaultkeycommand") return []
  const words: string[] = []
  let word = ""
  let quote: string | null = null
  for (let at = 0; at < value.length; at += 1) {
    const char = value[at] ?? ""
    if (quote === null && /[ \t\n\r]/.test(char)) {
      words.push(word)
      word = ""
    } else if (quote === null && (char === '"' || char === "'")) {
      quote = char
    } else if (char === quote) {
      quote = null
    } else {
      if (char === "\\" && quote !== "'") at += 1
      word += value[at] ?? ""
    }
  }
  words.push(word)
  return words
}

/**
 * Adds the paths that the words of a command name to `programs`: each word
 * that holds a `/` (or starts with `~/`), as the program or as a script that
 * a program runs (`sh /srv/x.sh`, `env /srv/x`, `true;/srv/x`), and the part
 * of a word after each `=` (`-oProxyCommand=/srv/x`). A word with a space
 * came from quotes, and a shell can run it again (`sh -c 'exec /srv/x'`), so
 * its words count too, and the check of a `$` is on those words. A word
 * that starts with `-` also names the path after its option letters
 * (`env -S/srv/x`, `ssh -F/srv/x`). A word with no `/` is a program that
 * the shell finds on the PATH, or a plain argument. False when a word holds
 * a path that the rule cannot know: a `$` or a backtick in a word with a
 * `/`, or a `~name`, also after a `:` (`PATH=/a:~bob/bin`).
 */
function addPrograms(
  words: string[],
  home: string,
  programs: Set<string>,
  depth = 0,
): boolean {
  for (const word of words) {
    // A word with a blank, a shell operator, a quote or a backslash is split
    // again, and its own words get the check of a `$`: `sh -c './bin/x "$@"'
    // --` runs `./bin/x`. As one word it is a path that no shell expands.
    const split = /[ \t\n;&|()<>'"\\]/.test(word)
    if (/^~[^/]/.test(word)) return false
    if (split) {
      if (depth >= MAX_DEPTH) return false
      const parts = new Set([...wordsOf(word), ...wordsOf(word, true)])
      if (!addPrograms([...parts], home, programs, depth + 1)) return false
    }
    // The shell expands a glob or a brace to paths that the rule does not
    // read (`/tm?/x`, `.{.,}/x`), and a word that starts with `.` can make
    // `..` with no `/` (`cd .?`, `cd .$E.`).
    else if (
      (word.includes("/") || word.startsWith(".")) &&
      /[$*?[{]/.test(word)
    ) {
      return false
    }
    const paths = pathsOf(word)
    if (paths === null) return false
    for (const path of paths) {
      if (!split && (/[$`]/.test(path) || /(^|:)~[^/]/.test(path))) {
        return false
      }
      programs.add(expandHome(path, home))
      // A shell does not expand a quoted `~`, and the rule reads the word
      // with its quotes removed, so the path also counts from the folder
      // where the command runs.
      if (path.startsWith("~/")) programs.add(path)
    }
  }
  return true
}

/**
 * The paths that one word can name: the word, the part after each `=`
 * (`-oProxyCommand=/srv/x`) and each item of a list there, and in a word
 * that starts with `-`, the part after each letter before the first `/`
 * (`-S/srv/x`, `-vF/srv/x`), when no `=` comes first. Only a part with a
 * `/` names a path. Null when the word sets the search path with a folder
 * that is not absolute, as that folder depends on where the command runs.
 */
function pathsOf(word: string): string[] | null {
  const path = /^PATH\+?=(.*)$/s.exec(word)?.[1]
  if (path?.split(":").some((folder) => !/^~?\//.test(folder))) return null
  const parts = word.split("=")
  const paths = new Set(parts.map((_, at) => parts.slice(at).join("=")))
  for (const tail of [...paths].slice(1)) {
    for (const item of tail.split(":")) paths.add(item)
  }
  // A git in the command drops the leading mark of its own alias.
  for (const part of paths) {
    if (part.startsWith("!")) paths.add(part.slice(1))
  }
  const stop = word.search(/[/=]/)
  if (word.startsWith("-") && word[stop] === "/") {
    for (let at = 1; at <= stop; at += 1) paths.add(word.slice(at))
  }
  return [...paths].filter((path) => path.includes("/"))
}

/**
 * Adds the paths that the command `command` names to `programs` (`addPrograms`).
 * False when the rule cannot know them: a backslash at the end of a line
 * joins two lines into one word, the output of a backtick can be any path,
 * and a `$` other than `$#` and `$?` (which are only digits) can make a
 * path with no `/` in sight: `$(...)`, `${IFS}`, `${PWD%${PWD#?}}` (a `/`
 * under dash too), a `$'\x2f'` of bash, and a positional parameter, which
 * the command can set from `~` and which git fills with a work-tree file
 * for a diff program.
 */
function addCommand(
  command: string,
  home: string,
  programs: Set<string>,
): boolean {
  if (/\\\r?\n/.test(command) || /`/.test(command)) return false
  if (/\$(?![#?])/.test(command)) return false
  // Git drops a leading `!` of an alias, a submodule update and a credential
  // helper, and keeps it for each other key, so both readings count.
  const text = command.trimStart()
  const bang = text.startsWith("!") ? wordsOf(text.slice(1)) : []
  return addPrograms([...wordsOf(command), ...bang], home, programs)
}

/**
 * Adds the path of the program of the command `command` of the key `key`
 * to `programs` when the command is one of the known tool shapes (`TOOLS`):
 * plain words (`literalWords`), the program of a tool, the word that the
 * tool writes for this key, and then only words that the tool writes, with
 * no quote. git-lfs names no path: the shell finds it on the `PATH`. The
 * path of git-crypt is one word, also with a space in it, and must be a
 * file that no agent can write (`trustedFile`): the path as written and its
 * real path both get the check. False for each other command: a shell
 * setting.
 */
function commandPaths(
  key: string,
  command: string,
  programs: Set<string>,
): boolean {
  const [program, second, ...later] = literalWords(command) ?? []
  if (program === undefined || second === undefined) return false
  const first = key.indexOf(".")
  const last = key.lastIndexOf(".")
  if (first === last) return false
  const slot = `${key.slice(0, first)}.${key.slice(last + 1)}`
  const tool = TOOLS.find(
    (one) => one.program(program.word) && one.second[slot] === second.raw,
  )
  if (tool === undefined) return false
  const plain = later.every(
    (one) => one.raw === one.word && tool.later.test(one.word),
  )
  if (!plain) return false
  if (program.word.includes("/")) {
    programs.add(program.word)
    programs.add(trustedFile(program.word) ?? program.word)
  }
  return true
}

/**
 * The keys whose command git gives a file of the work tree through a
 * placeholder: `%f` of a filter and of a git-lfs extension, and each one of
 * a merge driver (`%O`, `%A`, `%B`, `%L`, `%P`, `%S`, `%X`, `%Y`).
 */
const PLACEHOLDER_KEY =
  /^(filter\..+\.(clean|smudge)|merge\..+\.driver|lfs\.extension\..+\.(clean|smudge))$/s

/** True when a word holds a placeholder: a `%` and a letter, not `%%`. */
function placeholderIn(word: string): boolean {
  return /%[A-Za-z]/.test(word.replaceAll("%%", ""))
}

/** Each placeholder of the command of a `PLACEHOLDER_KEY` key, once. */
function placeholdersOf(key: string, command: string): string[] {
  if (!PLACEHOLDER_KEY.test(key)) return []
  return [...new Set(command.replaceAll("%%", "").match(/%[A-Za-z]/g) ?? [])]
}

/** The words that a shell skips before the program of a command. */
const BEFORE_PROGRAM = new Set([
  "!",
  "if",
  "then",
  "else",
  "elif",
  "while",
  "until",
  "do",
  "coproc",
])

/**
 * Walks the shell text `text` as a shell reads its quotes, and calls `each`
 * with each piece of it and the quote it is in: `'`, `"`, `\` for a
 * character after a backslash, or null outside quotes. A backslash outside
 * quotes, and one before `$`, a backtick, `"`, `\` or a line break inside
 * double quotes, goes in one piece with the next character, as in
 * `wordsOf`. A quote mark that opens or closes a quote counts as outside.
 * A `#` that starts a word outside quotes starts a comment up to the line
 * break, which the walk drops, so a quote mark in it opens no quote.
 */
function walkShell(
  text: string,
  each: (piece: string, quote: string | null, at: number) => void,
): void {
  let quote: string | null = null
  // True where a word can start: a `#` there starts a comment.
  let start = true
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? ""
    const next = text[at + 1] ?? ""
    if (quote === "'") {
      if (char === "'") quote = null
      each(char, quote, at)
      start = false
    } else if (quote === '"') {
      if (char === "\\" && /[$`"\\\n]/.test(next)) {
        each(char + next, '"', at)
        at += 1
      } else {
        if (char === '"') quote = null
        each(char, quote, at)
      }
      start = false
    } else if (char === "\\" && at + 1 < text.length) {
      each(char + next, "\\", at)
      at += 1
      // The shell drops a backslash and a line break, so a word can still
      // start after them. An escaped space is part of a word.
      if (next !== "\n") start = false
    } else if (char === "#" && start) {
      while (at + 1 < text.length && text[at + 1] !== "\n") at += 1
    } else {
      each(char, null, at)
      if (char === "'" || char === '"') quote = char
      start = /^[ \t\n;&|()]$/.test(char)
    }
  }
}

/**
 * The simple commands of a shell command: its text split at each `;`, `&`,
 * `|`, `(`, `)`, `{`, `}` and line break outside quotes, with a leading `!`
 * dropped. It splits at more places than a shell does, which only asks the
 * owner for less.
 */
function simpleCommands(command: string): string[] {
  const parts: string[] = []
  let part = ""
  // The braces of a parameter (`${1}`) stay in their word.
  let parameter = 0
  // The piece before, when it is outside quotes.
  let before = ""
  walkShell(command, (piece, quote, at) => {
    const after = before
    before = quote === null ? piece : ""
    if (quote === null && /^[|&]$/.test(piece) && /^[<>]$/.test(after)) {
      // `>|`, `>&` and `<&` are redirects, which `redirects` reads.
      part += piece
    } else if (quote === null && piece === "{" && command[at - 1] === "$") {
      parameter += 1
      part += piece
    } else if (quote === null && piece === "}" && parameter > 0) {
      parameter -= 1
      part += piece
    } else if (quote === null && /^[;&|(){}\n]$/.test(piece)) {
      parts.push(part)
      part = ""
    } else part += piece
  })
  parts.push(part)
  return parts.map((one) => one.replace(/^[ \t\n]*!?/, ""))
}

/**
 * True when a brace outside quotes is part of a word (`x{,}.sh`), which the
 * shell expands into more words. The braces of a function body (`f() {
 * git log; }`) stand alone.
 */
function braced(text: string): boolean {
  let found = false
  // The braces of a parameter (`${1}`) count in `expands`.
  let parameter = 0
  walkShell(text, (piece, quote, at) => {
    if (quote !== null) return
    if (piece === "{" && text[at - 1] === "$") parameter += 1
    else if (piece === "}" && parameter > 0) parameter -= 1
    else if (piece === "{" && /^[^ \t\n]/.test(text.slice(at + 1))) {
      found = true
    } else if (piece === "}" && /[^ \t\n;]$/.test(text.slice(0, at))) {
      found = true
    }
  })
  return found
}

/**
 * True when the shell changes the words of `text` in a way that the rule
 * does not follow: a `$` or a backtick outside single quotes. `$#` and
 * `$?` are only digits. With `positional`, the parameters that git fills
 * with the words the owner types after an alias (`$@`, `$*`, `$1`, `${2}`)
 * do not count either.
 */
function expands(text: string, positional: boolean): boolean {
  let found = false
  walkShell(text, (piece, quote, at) => {
    if (quote === "'" || quote === "\\") return
    if (piece === "`") found = true
    if (piece !== "$") return
    const rest = text.slice(at + 1)
    if (/^[#?]/.test(rest)) return
    if (positional && /^([@*1-9]|\{[1-9]\})/.test(rest)) return
    found = true
  })
  return found
}

/**
 * A name with an optional version (`python3.12`, `bash5`), in any case: the
 * Mac disk finds `RSCRIPT` as `Rscript`, and the rule reads names in lower
 * case.
 */
const versioned = (names: string) =>
  new RegExp(String.raw`^(${names})([0-9][0-9.]*)?$`, "i")

/** The shells: their `-c` code is a command the rule reads again. */
const SHELL = versioned("sh|bash|zsh|dash|ksh|mksh|ash|fish|csh|tcsh")

/**
 * The interpreters: a word after one names a script, and code after `-c`,
 * `-e`, `-m` or `-p` can load any file from the folder where it runs.
 */
const INTERPRETER = versioned(
  "python|pypy|node|nodejs|perl|ruby|php|lua|luajit|tclsh|wish|osascript|Rscript|java|pwsh|expect|source|\\.",
)

/**
 * The programs that read code or a task list from the folder where they
 * run, with no word that names the file: `make` reads the `Makefile`,
 * `npm` and `bun` the `package.json`, `cargo` a `build.rs`, `pytest` a
 * `conftest.py`, `pre-commit` its hooks, `php` and `lua` a module, `java` a
 * class and `Rscript` an `.Rprofile`. Any tool that is not on the list is
 * not covered (runner spec 5.11).
 */
const CWD_TOOL = versioned(
  [
    "make|gmake|bmake|just|ninja|cmake|meson|bazel|bazelisk|buck2|nix|earthly",
    "npm|npx|pnpm|pnpx|yarn|bun|bunx|deno|tsx|ts-node|zx|tsc|turbo|nx|lerna",
    "jest|vitest|mocha|ava|playwright|cypress|prettier|eslint|oxlint|biome",
    "pre-commit|prek|lefthook|husky|lint-staged|commitlint",
    "cargo|go|zig|rake|rails|rspec|bundle|gradle|gradlew|mvn|ant|sbt|lein",
    "uv|uvx|poetry|pipenv|pip|pdm|hatch|rye|tox|nox|pytest|py\\.test|invoke",
    "composer|phpunit|mix|elixir|rebar3|dotnet|swift|stack|cabal",
    "mise|direnv|task|terraform|tofu|pulumi|docker|docker-compose|podman",
    "ansible-playbook|vagrant|php|lua|luajit|java|Rscript|R",
  ].join("|"),
)

/**
 * Options of a program: `short`, the letters of its short options, which
 * can share one word with other letters (`-nf x`), and `long`, the names of
 * its long options, which getopt and git also take cut short
 * (`--compress-prog`).
 */
type Options = { short?: string; long?: string[] }

/**
 * The option at `later[at]`: `kind` names the set of `sets` it is in, with
 * its value, the rest of the word (`-fx`, `--file=x`) or the next word
 * (`-f x`, `--file x`), and `skip` is 1 when the value is the next word. A
 * long option counts by any start of its name, as getopt and git take it.
 * Each letter of a group of short options counts (`-nf x`). The kind is
 * "flag" for an option of `flags`, which takes no value, "unknown" for any
 * other option, and "operand" for a word that is not an option. With
 * `flags`, the reader is strict: a letter it does not know ends the group
 * as "unknown", as that letter can take the rest of the word as its value
 * (`sed -ie p` is `-i` with the suffix `e`).
 */
function optionOf(
  later: string[],
  at: number,
  sets: [string, Options][],
  flags?: Options,
): { kind: string; value: string; skip: number } {
  const word = later[at] ?? ""
  const next = later[at + 1] ?? ""
  if (!/^-./s.test(word)) return { kind: "operand", value: "", skip: 0 }
  const long = /^--([^=]+)(=(.*))?$/s.exec(word)
  if (long !== null) {
    const name = long[1] ?? ""
    for (const [kind, options] of sets) {
      if (!(options.long ?? []).some((one) => one.startsWith(name))) continue
      return long[2] === undefined
        ? { kind, value: next, skip: 1 }
        : { kind, value: long[3] ?? "", skip: 0 }
    }
    const flag = (flags?.long ?? []).some((one) => one.startsWith(name))
    return { kind: flag ? "flag" : "unknown", value: "", skip: 0 }
  }
  let kind = "flag"
  for (let letter = 1; letter < word.length; letter += 1) {
    const char = word[letter] ?? ""
    const set = sets.find(([, options]) => (options.short ?? "").includes(char))
    if (set !== undefined) {
      const rest = word.slice(letter + 1)
      return rest === ""
        ? { kind: set[0], value: next, skip: 1 }
        : { kind: set[0], value: rest, skip: 0 }
    }
    if ((flags?.short ?? "").includes(char)) continue
    if (flags !== undefined) return { kind: "unknown", value: "", skip: 0 }
    kind = "unknown"
  }
  return { kind, value: "", skip: 0 }
}

// A bracket expression of a pattern (`[0-9]`, `[^]a]`, `[[:alpha:]]`)
// holds no delimiter, `[` or backslash here: sed reads a delimiter in it
// as part of it (`s/[/]/x/`), so the rule does not take such a pattern.
const sedBracket = (delimiter: string) =>
  String.raw`\[\^?\]?(?:\[:[a-z]+:\]|(?!${delimiter})[^\][\\\n])*\]`
const sedPattern = (delimiter: string) =>
  String.raw`(?:\\[\s\S]|${sedBracket(delimiter)}|(?!${delimiter})(?!\[)[^\\\n])*`
const sedPlain = (delimiter: string) =>
  String.raw`(?:\\[\s\S]|(?!${delimiter})[^\\\n])*`
const SED_ADDRESS = String.raw`(?:[0-9]+(?:~[0-9]+)?|\$|/${sedPattern("/")}/[IM]*)`
const SED_STEP = new RegExp(
  String.raw`[ \t\n;]*(?:${SED_ADDRESS}(?:[ \t]*,[ \t]*(?:${SED_ADDRESS}|[+~][0-9]+))?[ \t]*!?[ \t]*)?` +
    String.raw`(?:s([/|#,:@%])${sedPattern("\\1")}\1${sedPlain("\\1")}\1[gpiImM0-9]*` +
    String.raw`|y([/|#,:@%])${sedPlain("\\2")}\2${sedPlain("\\2")}\2` +
    String.raw`|[dDgGhHlnNpPxz={}]|[qQ][0-9]*|[btT][ \t]*[A-Za-z0-9_]*|:[A-Za-z0-9_]+)`,
  "y",
)

/**
 * True when the `sed` script `script` holds only commands that read and
 * print: no `e` (it runs a command), no `w` or `W` (they write a file), no
 * `r`, `a`, `i` or `c`, whose text runs to the end of the line, and no
 * address or delimiter that the rule does not read (`\%x%`).
 */
function sedReadsOnly(script: string): boolean {
  let at = 0
  while (at < script.length) {
    SED_STEP.lastIndex = at
    const match = SED_STEP.exec(script)
    if (match === null) return /^[ \t\n;]*$/.test(script.slice(at))
    at += match[0].length
  }
  return true
}

/** An option value that reads code from the input of the program. */
const STDIN = /^(-|\/dev\/stdin|\/dev\/fd\/.*|\/proc\/.*)$/s

/**
 * The programs that read the words after them as data and run none of
 * them (runner spec 5.11). `runs`: their options that take a file of code
 * (`awk -f`, `less --lesskey-src`). `blocks`: their options that run a
 * program or write a file (`rg --pre`, `sort --compress-program`, `sort
 * -o`), and `blockWord`, a word that does. `code`: the options that take
 * their code, which is also their first word with no such option, and a
 * test of that code that finds a command in it (`awk 'BEGIN { system("x")
 * }'`) or a write to a file (`sed 'w x'`), which can be a file that runs.
 */
type DataProgram = {
  runs?: Options
  blocks?: Options
  blockWord?: RegExp
  code?: { options: Options; runs: (code: string) => boolean }
  /**
   * With `strict`, the program takes only the options of `runs`, `code`,
   * `values` (which take a value that holds no code) and `flags` (which take
   * none), and any other option blocks: an option the rule does not know
   * can take the next word, which then is not the code (`awk -v n=1 'x'`).
   */
  strict?: boolean
  values?: Options
  flags?: Options
  /** The most operands: `uniq` writes its second one. */
  operands?: number
  /** The ends that the program adds to the name of a file it runs. */
  ends?: string[]
}
const SED: DataProgram = {
  runs: { short: "f", long: ["file"] },
  code: {
    options: { short: "e", long: ["expression"] },
    runs: (code) => !sedReadsOnly(code),
  },
  strict: true,
  flags: {
    short: "nErsuz",
    long: [
      "quiet",
      "silent",
      "regexp-extended",
      "separate",
      "unbuffered",
      "null-data",
      "posix",
      "debug",
      "sandbox",
    ],
  },
}
const AWK: DataProgram = {
  runs: {
    short: "fiEl",
    long: ["file", "include", "exec", "load"],
  },
  code: {
    options: { short: "e", long: ["source"] },
    // `system`, a pipe, a gawk directive (`@include`, `@f()`) and a print to
    // a file (`print > "x"`) run a command or write a file.
    runs: (code) => /system|[|@]|>(?!=)/.test(code),
  },
  strict: true,
  values: { short: "Fv", long: ["field-separator", "assign"] },
  // gawk looks for `x.awk` after `-f x`, and `x.so` after `-l x`.
  ends: [".awk", ".so", ".dylib"],
}
const LESS: DataProgram = {
  runs: { short: "k", long: ["lesskey-file", "lesskey-src"] },
  // `-o` and `-O` write a log file, and `--lesskey-content` holds the
  // text of a lesskey file, which can set `LESSOPEN`.
  blocks: { short: "oO", long: ["log-file", "LOG-FILE", "lesskey-content"] },
  blockWord: /^\+.*[!|#]/,
}
const DATA_PROGRAM = new Map<string, DataProgram>([
  ...[
    "cat",
    "tac",
    "head",
    "tail",
    "grep",
    "egrep",
    "fgrep",
    "wc",
    "cut",
    "tr",
    "rev",
    "column",
    "fold",
    "fmt",
    "nl",
    "diff",
    "cmp",
    "comm",
    "echo",
    "ls",
    "basename",
    "dirname",
    "true",
    "false",
    "jq",
    "date",
    "sleep",
    "pbcopy",
    "pbpaste",
  ].map((name): [string, DataProgram] => [name, {}]),
  ["sort", { blocks: { short: "o", long: ["compress-program", "output"] } }],
  ["rg", { blocks: { long: ["pre", "hostname-bin"] } }],
  // `printf -v` sets a variable, as `PATH`, and bash reads the index of
  // the array in `test -v 'a[$(x)]'` as code.
  ["printf", { blocks: { short: "v" } }],
  ["test", { blocks: { short: "v" } }],
  ["[", { blocks: { short: "v" } }],
  [
    "uniq",
    {
      strict: true,
      operands: 1,
      flags: {
        short: "cdDiuz",
        long: [
          "count",
          "repeated",
          "all-repeated",
          "ignore-case",
          "unique",
          "zero-terminated",
        ],
      },
      values: {
        short: "fsw",
        long: ["skip-fields", "skip-chars", "check-chars", "group"],
      },
    },
  ],
  ["less", LESS],
  ["more", LESS],
  ["sed", SED],
  ["gsed", SED],
  ["awk", AWK],
  ["gawk", AWK],
  ["mawk", AWK],
  ["nawk", AWK],
])

/**
 * The long options of `git` that run a command the rule does not read, in
 * any subcommand: `--exec-path`, `--upload-pack`, a filter of
 * `filter-branch`, the hooks of `clone --template`, a setting of `clone
 * --config`.
 */
const GIT_LONG_RUNS = [
  "config",
  "config-env",
  "exec",
  "exec-path",
  "extcmd",
  "upload-pack",
  "receive-pack",
  "tree-filter",
  "index-filter",
  "msg-filter",
  "env-filter",
  "parent-filter",
  "commit-filter",
  "tag-name-filter",
  "template",
  "smtp-server",
  "sendmail-cmd",
  "to-cmd",
  "cc-cmd",
  "header-cmd",
  "access-hook",
  "open-files-in-pager",
  "output",
]

/**
 * The subcommands of `git` that read and change the repository and run no
 * command of their words. Each other one blocks: `config` sets a command,
 * `checkout-index --prefix`, `apply` and `mv` write files where they run
 * (git 2.54 moves a file into `.git/hooks` with an error and exit code 0),
 * `instaweb` runs a server, and an alias of the config is its own setting.
 */
const GIT_DATA = new Set([
  "add",
  "annotate",
  "bisect",
  "blame",
  "branch",
  "cat-file",
  "checkout",
  "cherry",
  "cherry-pick",
  "clean",
  "clone",
  "commit",
  "count-objects",
  "describe",
  "diff",
  "difftool",
  "fetch",
  "fsck",
  "gc",
  "grep",
  "help",
  "log",
  "ls-files",
  "ls-remote",
  "ls-tree",
  "merge",
  "merge-base",
  "mergetool",
  "notes",
  "pull",
  "push",
  "range-diff",
  "rebase",
  "reflog",
  "remote",
  "reset",
  "restore",
  "rev-list",
  "rev-parse",
  "revert",
  "rm",
  "shortlog",
  "show",
  "show-branch",
  "show-ref",
  "stash",
  "status",
  "submodule",
  "switch",
  "tag",
  "var",
  "version",
  "whatchanged",
  "worktree",
])

/** The global options of `git` that take the next word as their value. */
const GIT_GLOBAL_VALUE: Options = {
  short: "cC",
  long: [
    "namespace",
    "super-prefix",
    "attr-source",
    "list-cmds",
    "config-env",
    "exec-path",
    "git-dir",
    "work-tree",
  ],
}

/**
 * The words of one subcommand of `git` that run a command: `rebase -x`,
 * `difftool -x`, `clone -u`, `grep -O`, `submodule foreach`, `bisect run`
 * and `bisect view`, and a remote that `git remote add` names.
 */
const GIT_SUBCOMMAND_RUNS: Record<string, Options | RegExp> = {
  rebase: { short: "x" },
  difftool: { short: "x" },
  clone: { short: "uc" },
  grep: { short: "O" },
  submodule: /^foreach$/,
  bisect: /^(run|view|visualize)$/,
  // A remote that the command adds is in no config that the check read.
  remote: /^(add|set-url)$/,
}

/**
 * The options of one subcommand of `git` whose value names a program that
 * git finds by its name: a merge strategy (`git-merge-<name>`) or a tool
 * of `difftool`. A value with a `/` names a file of the work tree.
 */
const GIT_SUBCOMMAND_PROGRAM: Record<
  string,
  { program: Options; values: Options }
> = {
  rebase: {
    program: { short: "s", long: ["strategy"] },
    values: { short: "Xx", long: ["strategy-option", "exec", "onto"] },
  },
  pull: {
    program: { short: "s", long: ["strategy"] },
    values: { short: "X", long: ["strategy-option"] },
  },
  merge: {
    program: { short: "s", long: ["strategy"] },
    values: { short: "XmF", long: ["strategy-option", "message", "file"] },
  },
  "cherry-pick": {
    program: { long: ["strategy"] },
    values: { short: "Xm", long: ["strategy-option", "mainline"] },
  },
  revert: {
    program: { long: ["strategy"] },
    values: { short: "Xm", long: ["strategy-option", "mainline"] },
  },
  difftool: {
    program: { short: "t", long: ["tool"] },
    values: { short: "x", long: ["extcmd"] },
  },
  mergetool: { program: { short: "t", long: ["tool"] }, values: {} },
}

/**
 * The builtins of a shell that change how a later command runs, in a way
 * the rule does not follow: an alias, a path for a name (`hash -p`), a
 * builtin from a file (`enable -f`), a command at a signal (`trap`), a
 * variable from the input (`read PATH`) or a shell option (`set`), and the
 * builtins whose words bash reads as arithmetic, with the index of an
 * array as code (`let`, `unset`, `[[`), and those that read a string again
 * as code (`compgen -W`, `fc -s`).
 */
const SHELL_CHANGE =
  /^(alias|hash|enable|trap|bind|complete|read|mapfile|readarray|getopts|set|shopt|let|unset|wait|compgen|history|fc|\[\[)$/

/** The builtins of a shell that set the environment from their words. */
const SHELL_SET = /^(export|declare|typeset|readonly|local)$/

/** The long options of a shell that take no value. */
const SHELL_LONG =
  /^--(norc|noprofile|posix|login|noediting|verbose|version|help|restricted)$/

/**
 * The programs that run their later words as a command (`nice sh run.sh`,
 * `env -i ./x`, `busybox sh x`): `values`, the options that take a value,
 * `flags`, those that take none, and `skip`, the count of words before the
 * command. Any other option blocks, as it can take the next word, which is
 * then not the command (`env -iu cat ./x` runs `./x`).
 */
const WRAPPER = new Map<
  string,
  { values?: Options; flags?: Options; moves?: Options; skip?: number }
>([
  // `exec -c` and `env -i` clear `PATH`, and a shell with no `PATH` looks
  // in the folder where it runs. `env -P` and `env -u` set or clear it too.
  ["exec", { values: { short: "a" }, flags: { short: "l" } }],
  ["command", { flags: { short: "pvV" } }],
  ["builtin", {}],
  ["nohup", {}],
  ["setsid", { flags: { short: "cfw", long: ["ctty", "fork", "wait"] } }],
  ["unbuffer", { flags: { short: "p" } }],
  ["busybox", {}],
  [
    "xcrun",
    {
      values: { long: ["sdk", "toolchain"] },
      flags: {
        short: "rvlnk",
        long: ["run", "verbose", "log", "no-cache", "kill-cache"],
      },
    },
  ],
  [
    "time",
    {
      values: { short: "of", long: ["output", "format"] },
      flags: {
        short: "apvql",
        long: ["append", "portability", "verbose", "quiet"],
      },
    },
  ],
  [
    "env",
    {
      values: { short: "a", long: ["argv0"] },
      moves: { short: "C", long: ["chdir"] },
      flags: { short: "0v", long: ["null", "debug"] },
    },
  ],
  ["nice", { values: { short: "n", long: ["adjustment"] } }],
  ["arch", { values: { long: ["arch"] } }],
  ["caffeinate", { values: { short: "wt" }, flags: { short: "disum" } }],
  ["stdbuf", { values: { short: "ioe", long: ["input", "output", "error"] } }],
  [
    "ionice",
    {
      values: { short: "cnp", long: ["class", "classdata", "pid"] },
      flags: { short: "t", long: ["ignore"] },
    },
  ],
  ...["timeout", "gtimeout"].map(
    (name): [string, { values: Options; flags: Options; skip: number }] => [
      name,
      {
        values: { short: "sk", long: ["signal", "kill-after"] },
        flags: {
          short: "v",
          long: ["preserve-status", "foreground", "verbose"],
        },
        skip: 1,
      },
    ],
  ),
])

/**
 * The programs that run a command the text does not hold: from their input
 * (`xargs`, `parallel`), as another user (`sudo`, `doas`, `su`), from a
 * string (`watch`, `flock -c`), or in a profile (`sandbox-exec`), the
 * wrappers whose options the rule does not read (`chrt`), and the programs
 * that write files whose names the text does not hold (`tar -x`, `patch`)
 * or that a later path follows to another place (`ln`), and the programs
 * that read their input or a file as code (`m4`, `ed`, `sqlite3`), which
 * can be the data of git (`filter.x.clean = m4`, `git show x | ed`).
 */
const RUNS_UNSEEN =
  /^(xargs|parallel|sudo|doas|su|runuser|pkexec|script|flock|watch|sandbox-exec|chrt|taskset|g?tar|bsdtar|cpio|pax|unzip|unar|ditto|7zz?a?|g?patch|ln|rsync|m4|ed|red|ex|sqlite3|duckdb|dc|bc|gdb|lldb|gnuplot|mysql|psql|mailx?|s?ftp|lftp|jshell|ghci|octave|julia)$/

/** A path into a git folder, where a file can be a hook (`.git/hooks/x`). */
const GIT_FOLDER = /(^|\/)\.git(\/|$)/i

/**
 * True when a part of the glob `word` can match `.git` (`.gi?/hooks`). A
 * part that starts with `*` or `?` does not match a name that starts with
 * `.`, but one that starts with `[` counts.
 */
function globNamesGit(word: string): boolean {
  return word.split("/").some((part) => {
    if (/^[*?]/.test(part)) return false
    let pattern = ""
    for (let at = 0; at < part.length; at += 1) {
      const char = part[at] ?? ""
      const end = part.indexOf("]", at + 2)
      if (char === "*") pattern += ".*"
      else if (char === "?") pattern += "."
      else if (char === "[" && end > 0) {
        pattern += "."
        at = end
      } else pattern += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    }
    return new RegExp(`^${pattern}$`, "i").test(".git")
  })
}

/**
 * The options of an interpreter or a shell that load more code from a
 * folder or a file the rule does not see as a script.
 */
const LOAD_OPTION =
  /^(-[IMr].*|--require(=.*)?|--import(=.*)?|--loader(=.*)?|--experimental-loader(=.*)?|--preload(=.*)?|--rcfile(=.*)?|--init-file(=.*)?|--init-command(=.*)?|--command(=.*)?|-cp|-classpath|--class-path(=.*)?)$/

/**
 * The options that make a command run in another folder, so a relative path
 * of the text would count from a folder that the check does not know.
 */
const MOVE_WORD =
  /^(cd|pushd|popd|chdir|-C.*|--git-dir(=.*)?|--work-tree(=.*)?|--bare|--mirror|--separate-git-dir(=.*)?|--directory(=.*)?|--ch(d|di|dir)?(=.*)?|-exec|-execdir|-ok|-okdir)$/

/** An environment word: a name, then `=` or `+=`. */
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)\+?=(.*)$/s

/**
 * True when an environment word `word` before a program changes only how
 * output looks: a locale, a time zone, a terminal size, a color switch,
 * plain `less` flags or a pager of the `PATH` that reads no code. Any other
 * name can load code (`BASH_ENV`, `PYTHONPATH`, `NODE_OPTIONS`,
 * `GIT_CONFIG_GLOBAL`, `HOME`, `PATH`).
 */
function plainEnv(word: string): boolean {
  const [, name = "", value = ""] = ASSIGNMENT.exec(word) ?? []
  if (/^(GIT_PAGER|PAGER)$/.test(name)) return /^(cat|less|more|)$/.test(value)
  // `-k` reads a lesskey file, which can set `LESSOPEN`, and `-o` writes.
  if (name === "LESS") return /^-?[A-NP-Za-jl-np-z]*$/.test(value)
  return (
    /^(LANG|LC_[A-Z]+|TZ|TERM|COLUMNS|LINES|NO_COLOR|FORCE_COLOR|CLICOLOR|CLICOLOR_FORCE)$/.test(
      name,
    ) && !/[/$`\s]/.test(value)
  )
}

/** The keys whose program git gives the file of the work tree as its last word. */
const APPENDS_FILE =
  /^(diff\..+\.(textconv|command)|diff\.external|trailer\..+\.cmd)$/s

/**
 * A simple command with each redirect taken out: `words`, the words left,
 * `inputs`, the file of each `<` redirect, and `outputs`, the file of each
 * `>` redirect.
 */
function redirects(part: string): {
  words: string[]
  globs: Set<number>
  inputs: string[]
  outputs: string[]
} {
  let text = ""
  const inputs: string[] = []
  const outputs: string[] = []
  // After `<` or `>`: "op" until the file starts, then "file".
  let state = "none" as "none" | "op" | "file"
  let op = ""
  let spaced = false
  let file = ""
  const end = () => {
    // `2>&1` and `>&-` copy or close a file descriptor. `>&x` writes `x`.
    if (op.includes("&") && /^([0-9]+|-)$/.test(file)) {
      // No file.
    } else if (op.includes(">")) outputs.push(...wordsOf(file))
    else inputs.push(...wordsOf(file))
    state = "none"
    file = ""
  }
  walkShell(part, (piece, quote) => {
    const plain = quote === null
    if (state === "op") {
      // `>>`, `>|`, `>&`, `<&` and `<>` (which writes too).
      if (plain && !spaced && /^[<>&|]$/.test(piece)) {
        op += piece
        return
      }
      if (plain && /^[ \t]$/.test(piece)) {
        spaced = true
        return
      }
      state = "file"
    }
    if (state === "file") {
      if (!plain || !/^[\s<>]$/.test(piece)) {
        file += piece
        return
      }
      end()
    }
    if (!plain || (piece !== "<" && piece !== ">")) {
      text += piece
      return
    }
    // The digits of a file descriptor before the redirect go with it.
    text = `${text.replace(/(^|[ \t\n])[0-9]+$/, "$1")} `
    state = "op"
    op = piece
    spaced = false
  })
  if (state === "file") end()
  const globs = new Set<number>()
  return { words: wordsOf(text, false, globs), globs, inputs, outputs }
}

/** A file that a write may go to: a device of the terminal. */
const WRITE_OK = /^\/dev\/(null|stdout|stderr|tty)$/

/**
 * The words of an alias with no `!`, as git splits them (`split_cmdline`):
 * at each blank outside quotes, with `'` and `"` quotes and a backslash
 * outside single quotes. Null for a quote with no end, which git refuses.
 */
/** A blank of `isspace`, which splits an alias with no `!`. */
const blank = (char: string) => /^[ \t\n\r]$/.test(char)

function gitWords(text: string): string[] | null {
  const words: string[] = []
  let word = ""
  let quote = ""
  for (let at = 0; at < text.length; at += 1) {
    let char = text[at] ?? ""
    if (quote === "" && blank(char)) {
      words.push(word)
      word = ""
      while (blank(text[at + 1] ?? "")) at += 1
    } else if (quote === "" && (char === "'" || char === '"')) quote = char
    else if (char === quote) quote = ""
    else {
      if (char === "\\" && quote !== "'") {
        at += 1
        if (at >= text.length) return null
        char = text[at] ?? ""
      }
      word += char
    }
  }
  if (quote !== "") return null
  words.push(word)
  return words
}

/** A word that the shell turns into file names: `*`, `?` or `[...]`. */
const GLOB = /[*?]|\[[\s\S]*\]/

/** The value of an option word (`--file=x`), or null. */
function valueOf(word: string): string | null {
  return /^--?[^=]+=(.*)$/s.exec(word)?.[1] ?? null
}

/**
 * How the command `command` of the key `key` runs files (runner spec
 * 5.11). `runs`: each word that may name a file the command runs. A word
 * after a data program (`DATA_PROGRAM`: `git`, `cat`, `grep`) is data, but
 * a file of code that an option of one takes runs. Each word after any
 * other program may be a file it runs: the program, a script, an option
 * value, a `<` file, and each word of a quoted word with a space in it
 * (`sqlite3 db ".read x.sql"`). The rule reads past each wrapper (`nice`,
 * `env`) and into the `-c` code of a shell. `cwdCode`: a program reads code
 * from the folder where it runs with no word that names it (`make`, code
 * after `python3 -c`). `blocked`: no approval can take the command, as the
 * rule cannot know what it runs: a `$` or a backtick that the shell expands
 * (but the words that git gives an alias, after a data program), a brace
 * or a glob that the shell turns into more words, an environment word that
 * can load code (`BASH_ENV=x`), a process substitution or a here-document,
 * a placeholder that git fills with a file of the work tree in a place that
 * runs or after code (`%f`, `sh %f`, `sh -c '...' %f`), an interpreter that
 * reads its code from a pipe, an option that loads more code (`perl
 * -Ilib`), a `git` option that runs a command (`git -c`, `rebase -x`), a
 * program that runs a command from its input or as another user (`xargs`,
 * `sudo`), or a move to another folder (`cd`, `git -C`), from which each
 * relative path of the text counts.
 */
function runShape(
  key: string,
  command: string,
): { runs: Set<string>; cwdCode: boolean; blocked: boolean } {
  const runs = new Set<string>()
  let cwdCode = false
  let blocked = false
  const placeholders = PLACEHOLDER_KEY.test(key) || APPENDS_FILE.test(key)
  const alias = ALIAS_KEY.test(key)
  // The text reads the words after an alias (`$1`, `"$@"`).
  const positional = /\$\{?[1-9@*]/.test(command)
  // The functions that the text defines (`f() { ... }`, `function f`),
  // found outside quotes in each text that the rule reads, as `-c` code too.
  // Bash takes almost any word as the name of one (`a.b`), so a name that
  // is not plain blocks.
  const functions = new Set<string>()
  const define = (text: string) => {
    let bare = ""
    walkShell(text, (piece, quote) => {
      bare += quote === null ? piece : " ".repeat(piece.length)
    })
    for (const match of bare.matchAll(
      /(?:^!?|[\s;&|(){}])(?:function[ \t]+)?([^\s;&|()<>'"`]+)[ \t]*\([ \t]*\)|function[ \t]+([^\s;&|()<>'"`]+)/g,
    )) {
      const name = match[1] ?? match[2] ?? ""
      if (!/^[A-Za-z_][\w-]*$/.test(name)) blocked = true
      functions.add(name)
    }
  }
  const run = (word: string) => {
    if (word === "") return
    if (STDIN.test(word)) blocked = true
    if (placeholders && placeholderIn(word)) blocked = true
    if (/[ \t\n]/.test(word)) {
      // A quoted word: the shell expands none of it. It can be one file
      // name, and the program can still read a file name in it.
      runs.add(word)
      for (const one of word.split(/[ \t\n"'=,;:()<>|&{}]+/)) {
        if (one !== "") runs.add(one)
      }
      return
    }
    // A glob, and a home folder of another user (`~root/x`), name a file
    // that the rule does not know.
    if (GLOB.test(word) || /^~(?!\/)/.test(word)) blocked = true
    runs.add(word)
  }
  const read = (text: string, depth: number) => {
    // A shell in a shell in a shell: the rule stops reading.
    if (depth > 4 || /[<>]\(|<</.test(text) || braced(text)) {
      blocked = true
      return
    }
    // Bash and zsh run a `$(...)` or a backtick in the index of an array
    // wherever they read a word as a number (`shift 'a[$(x)]'`, `test x
    // -eq 'a[$(x)]'`, `declare`, `((`), also in single quotes.
    if (/\[[\s\S]*(\$\(|`)/.test(text)) blocked = true
    // Bash reads a name as a number in `((`, and in the index of an array
    // that a word sets (`b[_]=1`): `_` holds the last word of the command
    // before, which a glob can fill with a file name `x[$(cmd)]`.
    if (/\(\(/.test(text)) blocked = true
    define(text)
    for (const part of simpleCommands(text)) {
      const { words, globs, inputs, outputs } = redirects(part)
      if (words.some((word) => MOVE_WORD.test(word))) blocked = true
      if (words.some((word) => /^[A-Za-z_]\w*\[[\s\S]*\]\+?=/.test(word))) {
        blocked = true
      }
      // A git folder holds the hooks, so a command that names a path in one
      // can write a file that git runs later.
      if (
        [...words, ...inputs, ...outputs].some((word) => GIT_FOLDER.test(word))
      ) {
        blocked = true
      }
      if ([...globs].some((at) => globNamesGit(words[at] ?? ""))) blocked = true
      // A glob outside quotes that can make a word that starts with `-`
      // makes an option of a file name (`rg x *` with a file `--pre=sh`),
      // also after a `--`, which can be the value of an option (`-e --`).
      if ([...globs].some((at) => /^[-*?[]/.test(words[at] ?? ""))) {
        blocked = true
      }
      // A file that the command writes can be one that runs later (a hook
      // of the git folder), with the content of a file a thread wrote.
      if (outputs.some((file) => !WRITE_OK.test(file))) blocked = true
      const placeholder =
        placeholders && placeholderIn(part.replaceAll("%%", ""))
      let at = words.findIndex((word) => !BEFORE_PROGRAM.has(word))
      for (; at >= 0 && ASSIGNMENT.test(words[at] ?? ""); at += 1) {
        if (!plainEnv(words[at] ?? "")) blocked = true
      }
      if (at < 0 || at >= words.length) {
        if (expands(part, false)) blocked = true
        continue
      }
      // A wrapper runs the command in its later words (`nice -n 5 sh x`).
      // The disk of a Mac finds a program in any case (`BASH` runs `bash`).
      let name = ((words[at] ?? "").split("/").at(-1) ?? "").toLowerCase()
      for (let wrapper = WRAPPER.get(name); wrapper !== undefined;) {
        if (
          name === "env" &&
          words.some((word) => /^(-S|--split)/.test(word))
        ) {
          blocked = true
        }
        const used = words[at] ?? ""
        if (used.includes("/") || used.startsWith("~")) run(used)
        let next = at + 1
        let skip = wrapper.skip ?? 0
        let options = true
        for (; next < words.length; next += 1) {
          const word = words[next] ?? ""
          if (options && word === "--") options = false
          // `nice -10` is `nice -n 10`, and `arch -arm64` picks a CPU.
          else if (options && name === "nice" && /^--?[0-9]+$/.test(word)) {
            continue
          } else if (
            options &&
            name === "arch" &&
            /^-(arm64e?|x86_64h?|i386|32|64)$/.test(word)
          ) {
            continue
          } else if (options && word === "-arch" && name === "arch") next += 1
          // `env -` is `env -i`.
          else if (options && word === "-") blocked = true
          else if (options && /^-./s.test(word)) {
            const option = optionOf(
              words,
              next,
              [
                ["moves", wrapper.moves ?? {}],
                ["value", wrapper.values ?? {}],
              ],
              wrapper.flags ?? {},
            )
            // `env -vC sub` runs the command in another folder.
            if (option.kind === "unknown" || option.kind === "moves") {
              blocked = true
            }
            next += option.skip
          } else if (ASSIGNMENT.test(word)) {
            if (!plainEnv(word)) blocked = true
          } else if (skip > 0) skip -= 1
          else break
        }
        at = next
        name = ((words[at] ?? "").split("/").at(-1) ?? "").toLowerCase()
        wrapper = WRAPPER.get(name)
      }
      const program = words[at]
      if (program === undefined) continue
      const later = words.slice(at + 1)
      const data = name === "git" ? null : DATA_PROGRAM.get(name)
      const reads = name === "git" || data !== undefined
      if (expands(part, alias && reads)) blocked = true
      // A program with no `/` comes from the `PATH`, which only the owner
      // can write. One with a `/` is a file the command runs.
      if (placeholders && placeholderIn(program)) blocked = true
      if (program.includes("/") || program.startsWith("~")) run(program)
      if (RUNS_UNSEEN.test(name) || SHELL_CHANGE.test(name)) blocked = true
      if (CWD_TOOL.test(name)) cwdCode = true
      // An editor reads its input as keys (`git show x | vim`, `vim <x`, a
      // pager or a filter, where git gives it data), and an option can make
      // it read commands or load a script (`-es`, `-S x`, `+cmd`). Options
      // that only open files (`-f`, `-d`, `-O`) pass, in an editor key or
      // an alias.
      if (
        /^([gmern]?vim?|[gnr]?view|[gn]?vimdiff)$/.test(name) &&
        (/[|<]/.test(text) ||
          !/^(alias\.|(core|sequence)\.editor$|(diff|merge)tool\.)/i.test(
            key,
          ) ||
          later.some(
            (word) =>
              /^[-+]/.test(word) &&
              !/^-(-nofork|-noplugin|[fdoOpRnbMmNZ]+[0-9]*)$/.test(word),
          ))
      ) {
        blocked = true
      }
      // A function of the text gets the words of its call as `$1` and `$@`,
      // which count only when git gives them, from the words after the alias.
      if (functions.has(name) && later.length > 0 && positional) blocked = true
      // A builtin that sets a variable: a name in lower case is one no
      // program reads, `export` and `readonly` keep the value of a name, and
      // any other takes a plain value (`declare -i` would read it as a
      // number, `local PATH` clears the `PATH`).
      if (SHELL_SET.test(name)) {
        const flags =
          name === "export" ? "np" : name === "readonly" ? "p" : "xrgp"
        for (const word of later) {
          if (/^-./s.test(word)) {
            if (
              !word
                .slice(1)
                .split("")
                .every((one) => flags.includes(one))
            ) {
              blocked = true
            }
          } else if (/^[a-z_][a-z0-9_]*(\+?=[\s\S]*)?$/.test(word)) {
            // A variable of the text.
          } else if (/^(export|readonly)$/.test(name) && /^\w+$/.test(word)) {
            // The variable keeps its value.
          } else if (!ASSIGNMENT.test(word) || !plainEnv(word)) blocked = true
        }
        continue
      }
      // A loop sets its variable to each word (`for PATH in ''`).
      if (name === "for" || name === "select") {
        if (!/^[a-z_][a-z0-9_]*$/.test(later[0] ?? "")) blocked = true
      }
      if (name === "tee") {
        const end = later.indexOf("--")
        const files = later.filter(
          (word, at) => (end >= 0 && at > end) || !/^-./s.test(word),
        )
        if (files.some((word) => !WRITE_OK.test(word))) blocked = true
        continue
      }
      if (name === "git") {
        git(later)
        continue
      }
      if (data !== undefined && data !== null) {
        dataProgram(
          data,
          later,
          new Set(
            [...globs].map((one) => one - at - 1).filter((one) => one >= 0),
          ),
        )
        continue
      }
      if (name === "eval") {
        if (placeholder) blocked = true
        read(later.join(" "), depth + 1)
        continue
      }
      if (SHELL.test(name)) {
        shell(name, later, inputs, placeholder, depth)
        continue
      }
      if (INTERPRETER.test(name)) {
        interpreter(later, inputs, placeholder)
        // `node tools/run` runs `tools/run.js` when there is no such file.
        if (name.startsWith("node")) {
          for (const word of later.filter((one) => !one.startsWith("-"))) {
            for (const end of [".js", ".mjs", ".cjs", ".json", ".node"]) {
              run(`${word}${end}`)
            }
          }
        }
        continue
      }
      // Any other program can run a file that its words name. A word that
      // git fills from the work tree is its data (`tool %O %A %B`). It can
      // also run a later word as a command (`op run -- make`), so each part
      // of a word can be a file it runs, and a tool that reads code from the
      // folder, an interpreter and a program that runs an unseen command
      // count in any part.
      for (const input of inputs) run(input)
      for (const word of later) {
        // The program can give a word to a shell (`hyperfine 'tools/a\c'`,
        // `tmux new-window 'vim $(git diff --name-only)'`). A word that the
        // shell would change, by a quote, an escape, a brace or a command,
        // is read as code too. A plain `$1` or `${name}` the rule reads
        // already.
        if (/[`\\'"{]|\$\(/.test(word.replace(/\$\{[\w@*#]+\}/g, ""))) {
          read(word, depth + 1)
        }
        const value = valueOf(word)
        if (value !== null) run(value)
        else if (!word.startsWith("-") && !placeholderIn(word)) run(word)
        // A value after a letter of a short option (`ssh -Fssh_config`),
        // which can follow other letters and digits (`ssh -4Fcfg`). A value
        // after `=` is read above.
        if (/^-[A-Za-z0-9]/.test(word) && !word.includes("=")) {
          for (
            let letter = 2;
            letter < word.length && /[A-Za-z0-9]/.test(word[letter - 1] ?? "");
            letter += 1
          ) {
            const slice = word.slice(letter)
            if (!slice.startsWith("-") && !placeholderIn(word)) run(slice)
          }
        }
        for (const one of word.split(/[ \t\n"'=,;:()<>|&{}]+/)) {
          if (!one.startsWith("-") && !placeholderIn(one)) run(one)
          // The rest of an address names no program (`https://x/ftp`
          // splits at the `:` into `https` and `//x/ftp`).
          if (one.startsWith("//")) continue
          const base = (one.split("/").at(-1) ?? "").toLowerCase()
          if (CWD_TOOL.test(base) || INTERPRETER.test(base)) cwdCode = true
          if (SHELL.test(base)) cwdCode = true
          if (RUNS_UNSEEN.test(base) || SHELL_CHANGE.test(base)) blocked = true
        }
      }
    }
  }
  /**
   * The words of `git` after its name: data, in a subcommand of `GIT_DATA`,
   * but some options run.
   */
  const git = (later: string[]) => {
    let sub = ""
    let after: string[] = []
    for (let at = 0; at < later.length; at += 1) {
      const word = later[at] ?? ""
      if (word.startsWith("-c")) blocked = true
      if (
        optionOf(later, at, [["runs", { long: GIT_LONG_RUNS }]]).kind === "runs"
      ) {
        blocked = true
      }
      if (sub !== "") continue
      if (!word.startsWith("-")) {
        sub = word
        after = later.slice(at + 1)
        continue
      }
      // A global option can take the next word (`--namespace x`).
      const global = optionOf(later, at, [["value", GIT_GLOBAL_VALUE]])
      if (global.kind === "value") at += global.skip
    }
    if (sub !== "" && !GIT_DATA.has(sub)) blocked = true
    // A push to a repository on the disk runs its hooks, with its config.
    if (sub === "push") {
      const target = (word: string) => {
        const file = word.replace(/^file:\/\/(localhost)?(?=\/)/, "")
        if (file.startsWith("file:")) blocked = true
        // Git takes the first of these that is a repository.
        for (const way of [
          file,
          `${file}/.git`,
          `${file}.git/.git`,
          `${file}.git`,
        ]) {
          run(way)
        }
      }
      for (let at = 0; at < after.length; at += 1) {
        const option = optionOf(after, at, [
          ["repo", { long: ["repo"] }],
          ["value", { short: "o", long: ["push-option"] }],
        ])
        if (option.kind === "repo") target(option.value)
        if (option.kind === "operand") target(after[at] ?? "")
        else at += option.skip
      }
    }
    // `git mergetool` is a shell script that takes any word that starts
    // with `--tool` as the tool (`--tools=../x`).
    if (sub === "mergetool" || sub === "difftool") {
      for (let at = 0; at < after.length; at += 1) {
        const word = after[at] ?? ""
        if (!word.startsWith("--tool")) continue
        const value = word.includes("=") ? word : (after[at + 1] ?? "")
        if (value.includes("/")) {
          blocked = true
        }
      }
    }
    // A strategy or a tool with a `/` is a file of the work tree.
    const program = GIT_SUBCOMMAND_PROGRAM[sub]
    if (program !== undefined) {
      for (let at = 0; at < after.length; at += 1) {
        // `-Xours` and `-m 1` take a value, which is not the program.
        const option = optionOf(after, at, [
          ["program", program.program],
          ["value", program.values],
        ])
        if (option.kind === "program" && option.value.includes("/")) {
          blocked = true
        }
        at += option.skip
      }
    }
    const runs = GIT_SUBCOMMAND_RUNS[sub]
    if (runs instanceof RegExp) {
      if (after.some((word) => runs.test(word))) blocked = true
    } else if (runs !== undefined) {
      for (let at = 0; at < after.length; at += 1) {
        if (optionOf(after, at, [["runs", runs]]).kind === "runs") {
          blocked = true
        }
      }
    }
  }
  /** The words of a data program after its name. */
  const dataProgram = (
    data: DataProgram,
    later: string[],
    globs: Set<number>,
  ) => {
    // A glob can make the code of the program from a file name.
    if (data.code !== undefined && globs.size > 0) blocked = true
    let codeOption = false
    const operands: string[] = []
    const sets: [string, Options][] = [
      ["runs", data.runs ?? {}],
      ["code", data.code?.options ?? {}],
      ["blocks", data.blocks ?? {}],
      ["value", data.values ?? {}],
    ]
    let options = true
    for (let at = 0; at < later.length; at += 1) {
      const word = later[at] ?? ""
      if (data.blockWord?.test(word) === true) blocked = true
      if (options && word === "--") {
        options = false
        continue
      }
      const option = options
        ? optionOf(
            later,
            at,
            sets,
            data.strict === true ? (data.flags ?? {}) : undefined,
          )
        : { kind: "operand", value: "", skip: 0 }
      // macOS `awk` and `sed` stop reading options at the first operand,
      // which is then the code, and GNU ones read on.
      if (
        operands.length > 0 &&
        !codeOption &&
        data.code !== undefined &&
        (option.kind === "runs" || option.kind === "code")
      ) {
        blocked = true
      }
      if (option.kind === "operand") operands.push(word)
      else if (option.kind === "blocks") blocked = true
      else if (option.kind === "unknown" && data.strict === true) blocked = true
      else if (option.kind === "runs") {
        codeOption = true
        run(option.value)
        for (const end of data.ends ?? []) run(`${option.value}${end}`)
      } else if (option.kind === "code") {
        codeOption = true
        if (data.code?.runs(option.value) === true) blocked = true
      }
      at += option.skip
    }
    // With no option that gives the code, the first operand is the code.
    const code =
      codeOption || data.code === undefined ? undefined : operands.shift()
    if (code !== undefined && data.code?.runs(code) === true) blocked = true
    if (operands.length > (data.operands ?? Infinity)) blocked = true
  }
  /**
   * The words of a shell after its name: its options, then its script or
   * its `-c` code, which is the first word after the options, wherever the
   * `c` is (`bash -c -e 'x'`).
   */
  const shell = (
    name: string,
    later: string[],
    inputs: string[],
    placeholder: boolean,
    depth: number,
  ) => {
    let command = false
    let at = 0
    for (; at < later.length; at += 1) {
      const word = later[at] ?? ""
      if (word === "--") {
        at += 1
        break
      }
      // `-` and `sh -s` read the code from the input.
      if (word === "-") blocked = true
      if (!/^[-+]./s.test(word)) break
      if (LOAD_OPTION.test(word)) blocked = true
      // A long option can take the next word (`zsh --emulate sh`).
      if (word.startsWith("--")) {
        if (!SHELL_LONG.test(word)) blocked = true
        continue
      }
      for (const char of word.slice(1)) {
        if (char === "c") command = true
        // `sh -s` reads the code from the input, and fish takes a value
        // after most of its letters (`fish -C`).
        else if (char === "s" || name.startsWith("fish")) blocked = true
        // `-o` and `-O` take the name of a shell option.
        else if (char === "o" || char === "O") at += 1
      }
    }
    const operands = later.slice(at)
    if (command) {
      // The code is in the text: the rule reads it again. Each later word
      // can be a file that the code runs (`sh -c '. "$0"' x`).
      if (placeholder) blocked = true
      const code = operands[0] ?? ""
      // The rule reads `$1` and `"$@"` as the words git gives after an
      // alias, but here the text fills them, and `$0` too.
      if (operands.length > 2 && /\$\{?[1-9@*]/.test(code)) blocked = true
      if (operands.length > 1 && /\$\{?0/.test(code)) blocked = true
      // zsh and fish read the code in their own way (`x(e:'cmd':)`).
      if (/^(zsh|fish|csh|tcsh)/.test(name)) blocked = true
      read(code, depth + 1)
      // `$0` is only a name when the code does not read it (`sh -c '...' -`).
      for (const word of operands.slice(2)) run(word)
      return
    }
    // A script that starts with `-` runs after `--`, and the placeholder
    // of `sh ./script %f` is data only with no option before the script.
    if ((operands[0] ?? "").startsWith("-")) blocked = true
    if (placeholder && at > 0) blocked = true
    script(operands, inputs, placeholder)
  }
  /** The words of an interpreter after its name. */
  const interpreter = (
    later: string[],
    inputs: string[],
    placeholder: boolean,
  ) => {
    if (later.includes("-")) blocked = true
    if (later.some((word) => LOAD_OPTION.test(word))) blocked = true
    // An option can read code from the folder where it runs in a way the
    // rule does not list (`node --run build`, `ruby -S rake`).
    if (later.some((word) => /^-./s.test(word))) cwdCode = true
    const code = later.findIndex((word) =>
      /^(-[a-zA-Z]*[cemEp]|--eval|--command|--module|--print)$/.test(word),
    )
    if (code < 0) {
      script(later, inputs, placeholder)
      return
    }
    // The code is in the text, and it can load any file of the folder where
    // it runs (`python3 -c`, `-m`, `node -e`, `ruby -e 'load "x"'`).
    if (placeholder) blocked = true
    cwdCode = true
    const option = later[code] ?? ""
    if (option.endsWith("m") || option === "--module") {
      const module = (later[code + 1] ?? "").replaceAll(".", "/")
      run(`${module}.py`)
      run(module)
    }
    for (const word of later.slice(code + 2)) {
      if (!word.startsWith("-")) run(word)
    }
  }
  /** The words after a shell or an interpreter with no code in the text. */
  const script = (later: string[], inputs: string[], placeholder: boolean) => {
    const plain = later.filter((word) => !word.startsWith("-"))
    if (plain.length === 0 && inputs.length === 0) {
      // No script and no redirect: the code comes from a pipe.
      blocked = true
      return
    }
    for (const input of inputs) run(input)
    const first = later[0] ?? ""
    // Only `sh ./script %f`, with no option before the script, gives the
    // file of a placeholder to the script as data.
    if (placeholder && (first.startsWith("-") || placeholderIn(first))) {
      blocked = true
    }
    // An option can take the next word, so each word may be the script,
    // and the script can run each word after it.
    for (const word of plain) {
      if (word === first || !placeholderIn(word)) run(word)
    }
  }
  // Git runs an alias with no `!` as git, with words that it splits with no
  // shell: no comment, no `;` and no line break end a command.
  if (alias && !command.trimStart().startsWith("!")) {
    const words = gitWords(command)
    if (
      words === null ||
      words.some((word) => MOVE_WORD.test(word) || GIT_FOLDER.test(word))
    ) {
      blocked = true
    } else git(words)
    return { runs, cwdCode, blocked }
  }
  read(APPENDS_FILE.test(key) ? `${command} %f` : command, 0)
  return { runs, cwdCode, blocked }
}

/** A path that git reads from a config value: `~/` is the home folder. */
function expandHome(value: string, home: string): string {
  return value.startsWith("~/") ? `${home}/${value.slice(2)}` : value
}

/**
 * True when git reads a path value of the config as the rule does: git also
 * expands `~name/` (the home folder of a user) and `%(prefix)/` (the
 * folder of git itself), and strips a leading `:(optional)`, which the
 * rule does not.
 */
function knownPath(value: string): boolean {
  return !/^~(?!\/)/.test(value) && !/^[%:]\(/.test(value)
}

/** The folder part of a path, with no `..` removed. */
function folderOf(path: string): string {
  const at = path.lastIndexOf("/")
  if (at < 0) return "."
  return at === 0 ? "/" : path.slice(0, at)
}

/**
 * The keys whose value names a remote: its address and its push address,
 * and the remote of a branch or of each push, which git takes as an address
 * when it is not the name of a remote.
 */
const REMOTE_KEY =
  /^(remote\..+\.(url|pushurl)|branch\..+\.(remote|pushremote)|remote\.pushdefault)$/s

/**
 * The path of the local repository that a remote address names, or null
 * for an address of the network or of a remote helper (`<name>::`). Git
 * takes an address with no `:`, or with a `/` before its first `:`, as a
 * path from the root of the work tree, and expands `~` and `~/`. Git
 * decodes each `%xx` of a `file://` address first, and then takes the path
 * from the first `/` after its host (`parse_connect_url`). False when the
 * rule cannot know the path: a `~name`, a `%xx` that is not UTF-8, and a
 * `file://` address with a `[` (a host that git reads another way) or a
 * `%00` (which git keeps as it is).
 */
export function localPath(
  address: string,
  home: string,
): string | null | false {
  if (/^[a-z][a-z0-9+.-]*::/i.test(address)) return null
  const at = address.indexOf("://")
  if (at >= 0) {
    if (address.slice(0, at) !== "file") return null
    let rest: string
    try {
      rest = decodeURIComponent(
        address.slice(at + 3).replaceAll(/%(?![0-9a-f]{2})/gi, "%25"),
      )
    } catch {
      return false
    }
    if (rest.includes("[") || address.includes("%00")) return false
    const slash = rest.indexOf("/")
    return slash < 0 ? null : rest.slice(slash)
  }
  const colon = address.indexOf(":")
  const slash = address.indexOf("/")
  if (colon >= 0 && (slash < 0 || slash > colon)) return null
  if (/^~[^/]/.test(address)) return false
  if (address === "~") return home
  return expandHome(address, home)
}

/**
 * The paths that the output of `git config --includes --show-origin --null
 * --list` names. Each record is `file:<origin>`, a NUL, then the key, a
 * newline and the value, and a NUL. An include path is relative to the file
 * that holds it. `core.hooksPath` is relative to the work tree. An origin
 * that is not a file (`command line:`) names no path. Each address of an
 * old remote file of the git folder (`legacy`, with its file) counts too.
 */
export function configPaths(
  text: string,
  home: string,
  legacy: readonly (readonly [string, string])[] = [],
): ConfigPaths {
  const fields = text.split("\0")
  const files = new Set<string>()
  const hooks = new Set<string>()
  const programs = new Set<string>()
  const asks: ShellSetting[] = []
  const tools = new Map<string, CommandSetting[]>()
  const keys = new Map<string, Setting[]>()
  const remotes = new Set<string>()
  // Each address with the key that names it and the config file that sets
  // the key, or with the old remote file.
  const addresses: [string, Setting | string][] = legacy.map(
    ([address, file]) => [address, file],
  )
  const legacyFiles = new Map<string, string>()
  const rewrites: [string, string, Setting][] = []
  const keyOf = (paths: Iterable<string>, key: string, file: string) => {
    for (const path of paths) {
      const list = keys.get(path) ?? []
      if (!list.some((one) => one.key === key && one.file === file)) {
        list.push({ key, file })
      }
      keys.set(path, list)
    }
  }
  let unsafe = false
  let commands = false
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const origin = fields[at] ?? ""
    const entry = fields[at + 1] ?? ""
    if (!origin.startsWith("file:")) continue
    const file = origin.slice("file:".length)
    files.add(file)
    const cut = entry.indexOf("\n")
    // Git gives the section and the name in lower case, and a quoted
    // subsection (`url.<base>.insteadOf`) as the config spells it. Git folds
    // an old-style subsection (`[filter.LFSx]`) to lower case.
    // The rule matches `key`, and `keys` keeps `named`, the spelling that
    // `git config --unset` takes.
    const named = cut < 0 ? entry : entry.slice(0, cut)
    const key = named.toLowerCase()
    const value = cut < 0 ? "" : entry.slice(cut + 1)
    const base = /^url\.(.*)\.(insteadof|pushinsteadof)$/is.exec(named)?.[1]
    const ext = base?.startsWith(EXT)
      ? base
      : URL_KEY.test(key) && value.startsWith(EXT)
        ? value
        : null
    // Git runs an `ext::` address only when the config allows the `ext`
    // transport. An allow in the repository lets an `ext::` address of any
    // key run (`branch.<name>.remote`, an `insteadOf` that adds `ext::`).
    // Git stops on a value that it does not know, and on no value.
    if (
      (key === "protocol.allow" || key === "protocol.ext.allow") &&
      value !== "never"
    ) {
      unsafe = true
      continue
    }
    // A base that is the start of `ext::` (`ext`, `e`, an empty one) makes
    // an `ext::` address from the rest of the address of a remote, which may
    // be in another file, so the rule does not know its words.
    if (base !== undefined && EXT.startsWith(base) && base !== EXT) {
      unsafe = true
      commands = true
      continue
    }
    if (ext !== null) {
      // The paths of this entry alone, so the key names no earlier program.
      const mine = new Set<string>()
      const words = extWordsOf(ext.slice(EXT.length))
      if (words === null || !addPrograms(words, home, mine)) unsafe = true
      for (const path of mine) programs.add(path)
      keyOf(mine, named, file)
      commands = true
      continue
    }
    // A push to a local repository runs its hooks. Git rewrites an address
    // that starts with the value of an `insteadOf` (an empty one matches
    // each address) to start with its base.
    if (REMOTE_KEY.test(key)) addresses.push([value, { key: named, file }])
    if (base !== undefined) rewrites.push([base, value, { key: named, file }])
    if (value === "") continue
    // Git runs `git-remote-<vcs>` for a remote with a `vcs`, and a name with
    // a `/` runs as a path from the work tree, which the rule does not read.
    if (/^remote\..+\.vcs$/s.test(key) && value.includes("/")) {
      unsafe = true
      commands = true
      continue
    }
    // Git takes an `includeIf` file only when its condition holds, and it
    // lists the keys of the file only then. The branch (`onbranch:`), the
    // remotes (`hasconfig:`) and the path of the agent's folder (`gitdir:`
    // through a link) can differ at the agent's git call, so the rule cannot
    // know that the file stays out.
    if (/^includeif\..+\.path$/s.test(key)) {
      unsafe = true
      continue
    }
    if (
      (key === "include.path" || key === "core.hookspath") &&
      !knownPath(value)
    ) {
      unsafe = true
      continue
    }
    const path = expandHome(value, home)
    if (key === "include.path") {
      const included = path.startsWith("/") ? path : `${folderOf(file)}/${path}`
      files.add(included)
      keyOf([included], named, file)
    } else if (key === "core.hookspath") {
      hooks.add(path)
      keyOf([path], named, file)
    } else if (
      COMMAND_KEY.test(key) ||
      ALIAS_KEY.test(key) ||
      (BANG_KEY.test(key) && value.trimStart().startsWith("!"))
    ) {
      // Git reads a switch value of `core.fsmonitor` and runs nothing.
      if (key === "core.fsmonitor" && SWITCH.test(value)) continue
      const mine = new Set<string>()
      // The paths of a shell setting go with its ask, not to `programs`:
      // the trust rule checks them after the owner's approval, and pins
      // each one that a thread can write (`path.ts`).
      const shell = !commandPaths(key, value, mine)
      if (!shell) {
        for (const path of mine) {
          const settings = tools.get(path) ?? []
          tools.set(path, [...settings, { key: named, file, value }])
        }
      }
      const unread = shell && !addCommand(value, home, mine)
      // Git expands `~/` in some of these keys only, so each path counts
      // with and without it.
      for (const word of plainWordsOf(key, value)) {
        const paths = pathsOf(word)
        if (paths === null) unsafe = true
        for (const path of paths ?? []) {
          mine.add(path).add(expandHome(path, home))
        }
      }
      // Git runs a helper with no mark that is not an absolute path as a
      // command of its own, which reads a name with a folder in it from the
      // folder where git runs.
      if (
        /^credential(\..+)?\.helper$/s.test(key) &&
        !/^[!/]/.test(value) &&
        (!addCommand(`git-credential-${value}`, home, mine) ||
          (wordsOf(value)[0] ?? "").includes("/"))
      ) {
        unsafe = true
      }
      if (shell) {
        const shape = runShape(key, value)
        const runs = new Set<string>()
        for (const word of shape.runs) {
          runs.add(word).add(expandHome(word, home))
          mine.add(word).add(expandHome(word, home))
        }
        asks.push({
          key: named,
          file,
          value,
          paths: [...mine],
          runs: [...mine].filter((word) => runs.has(word)),
          cwdCode: shape.cwdCode,
          unread,
          placeholders: placeholdersOf(key, value),
          blocked: shape.blocked,
        })
      } else {
        for (const path of mine) programs.add(path)
        keyOf(mine, named, file)
      }
      commands = true
    }
  }
  // Each address counts as it is and with each rewrite, and so does each
  // base, as the rest of an address may come from another config. A
  // rewritten address names the key of the rewrite: without that line, git
  // takes the address as it is, which counts on its own.
  const candidates: [string, Setting | string][] = [
    ...addresses.flatMap(([address, by]) => [
      [address, by] as [string, Setting | string],
      ...rewrites
        .filter(([, prefix]) => address.startsWith(prefix))
        .map(([base, prefix, rewrite]): [string, Setting] => [
          base + address.slice(prefix.length),
          rewrite,
        ]),
    ]),
    ...rewrites.map(([base, , rewrite]): [string, Setting] => [base, rewrite]),
  ]
  for (const [address, by] of candidates) {
    const path = localPath(address, home)
    if (path === false) unsafe = true
    else if (path !== null) {
      remotes.add(path)
      if (typeof by !== "string") keyOf([path], by.key, by.file)
      else if (!legacyFiles.has(path)) legacyFiles.set(path, by)
    }
  }
  return {
    files: [...files],
    hooks: [...hooks],
    programs: [...programs],
    asks,
    tools,
    unsafe,
    commands,
    keys,
    remotes: [...remotes],
    legacy: legacyFiles,
  }
}

/**
 * The environment of each git call of the rule: the trusted folders of the
 * `PATH` (`trustedPath`), no system or global config, which belong to the
 * owner and not to the repository, and no prompt.
 */
function gitEnv(more: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: trustedPath(),
    HOME: process.env.HOME ?? "",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
    ...more,
  }
}

const UTF8 = new TextDecoder("utf-8", { fatal: true })

/**
 * The output of one git call in the folder `folder`, or its error when git
 * fails or runs too long. The git is the owner's (`ownerTool`), as for each
 * other git call of the runner: one that an agent put on the `PATH` would
 * run as the runner.
 */
function git(
  folder: string,
  args: string[],
  more: Record<string, string> = {},
): { ok: true; out: string } | { ok: false; err: string } {
  try {
    const run = spawnSync(
      ownerTool("git"),
      ["-c", "core.fsmonitor=false", ...args],
      {
        cwd: folder,
        env: gitEnv(more),
        // A FIFO at a config path blocks the read. A check that waits longer
        // fails closed.
        timeout: 2_000,
        // The list of a large index is more than the 1MB default: 50k files
        // give about 3.5MB.
        maxBuffer: 256 * 1024 * 1024,
      },
    )
    // A path that is not valid UTF-8 fails the call: a lossy read would put
    // a stand-in in each bad byte, and the check would find nothing there.
    if (run.status === 0) return { ok: true, out: UTF8.decode(run.stdout) }
    return { ok: false, err: run.stderr?.toString("utf8") ?? "" }
  } catch {
    return { ok: false, err: "" }
  }
}

/**
 * The repository that git finds from a folder: `gitDir`, the git folder of
 * the work tree, `common`, the folder with the shared config and hooks, and
 * `top`, the root of the work tree, or null in a bare repository. Each is
 * absolute, as git names it.
 */
export type Repository = { top: string | null; gitDir: string; common: string }

/** The error of git when its search finds no repository. */
const NOT_FOUND =
  /^fatal: not a git repository \(or any (of the parent directories|parent up to mount point)/

/**
 * The repository that git finds from the folder `folder` (`Repository`), as
 * the agent's git does: git looks in the folder and in each folder above it,
 * and goes past a `.git` that is not a repository. "none" when git finds no
 * repository. Null when git fails, or when the folder is inside the git
 * folder of a work tree, where git runs with no work tree.
 */
export function findRepository(folder: string): Repository | "none" | null {
  const asked = [
    "rev-parse",
    "--path-format=absolute",
    "--is-bare-repository",
    "--is-inside-git-dir",
    "--git-dir",
    "--git-common-dir",
  ]
  // One call answers for a work tree. With no work tree (a bare repository,
  // or inside a git folder), `--show-toplevel` fails, and the call below
  // asks again without it.
  const one = git(folder, [...asked, "--show-toplevel"])
  if (one.ok) {
    const [bare, inside, gitDir, common, top] = one.out.split("\n")
    if (bare === "false" && inside === "false" && gitDir && common && top) {
      return { top, gitDir, common }
    }
  } else if (NOT_FOUND.test(one.err)) {
    return "none"
  }
  const found = git(folder, asked)
  if (!found.ok) {
    // Only the search that found nothing is "none": a `.git` file that names
    // a missing folder fails too, and another user could make that folder.
    return NOT_FOUND.test(found.err) ? "none" : null
  }
  const [bare, inside, gitDir, common] = found.out.split("\n")
  if (gitDir === undefined || common === undefined) return null
  if (gitDir === "" || common === "") return null
  if (bare === "true") return { top: null, gitDir, common }
  if (inside !== "false") return null
  const top = git(folder, ["rev-parse", "--show-toplevel"])
  if (!top.ok) return null
  const path = top.out.replace(/\n$/, "")
  return path === "" ? null : { top: path, gitDir, common }
}

/**
 * The value of `core.worktree` in the config of the git folder `common`, as
 * git reads it there, "" when the key is not set, or null when git fails.
 * The config of a linked worktree does not hold the `config.worktree` file
 * of the main work tree, so the call reads the common git folder itself.
 */
export function configWorkTree(common: string): string | null {
  const run = git(common, [
    "--git-dir=.",
    "config",
    "--default",
    "",
    "--get",
    "core.worktree",
  ])
  return run.ok ? run.out.replace(/\n$/, "") : null
}

/**
 * The submodule paths of the last read of each repository, by its work tree
 * and git folder, with the identity of the index that the read saw.
 */
const gitlinks = new Map<string, { index: string; paths: string[] }>()

/**
 * The identity of the index file in the git folder `gitDir`: its device,
 * inode, size, and change and modify times in ns. Git writes a new index
 * to a lock file and renames it over the old one, and any write in place
 * moves the change time, which no user can set. So the same identity means
 * the same index, and the same submodules. Null when there is no index.
 */
function indexIdentity(gitDir: string): string | null {
  try {
    const stat = statSync(join(gitDir, "index"), { bigint: true })
    if (!stat.isFile()) return null
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
  } catch {
    return null
  }
}

/**
 * The paths of the submodules in the index of the repository whose git
 * folder is `gitDir`, relative to the root of its work tree `top`, or null
 * when git fails. A `git status` goes into each one that is there and runs
 * the monitor of its own config.
 *
 * The read lists every entry of the index: 50k files take about 20ms and
 * 3.5MB. The trust check runs at each turn, so an index that has not
 * changed since the last read gives the same paths again (`indexIdentity`).
 * The identity is read before git runs: an index that changes during the
 * read gets a new identity, so the next check reads it again.
 */
export function submodulePaths(top: string, gitDir: string): string[] | null {
  const key = `${top}\0${gitDir}`
  const index = indexIdentity(gitDir)
  const known = gitlinks.get(key)
  if (index !== null && known?.index === index) return [...known.paths]
  const run = git(top, ["ls-files", "--stage", "-z"], { GIT_DIR: gitDir })
  if (!run.ok) return null
  const paths = new Set<string>()
  for (const line of run.out.split("\0")) {
    const tab = line.indexOf("\t")
    if (line.startsWith("160000 ") && tab > 0) paths.add(line.slice(tab + 1))
  }
  const found = [...paths]
  if (index === null) gitlinks.delete(key)
  else gitlinks.set(key, { index, paths: found })
  return [...found]
}

/**
 * The text of the config of the repository whose git folder is `gitDir`,
 * with git run in the folder `folder`, or null when git fails. It reads only
 * the files of the repository (`gitEnv`). With `GIT_DIR`, git names each
 * file at an absolute path. `git config` runs no hook, and
 * `core.fsmonitor=false` keeps it from starting a monitor.
 */
export function readConfig(folder: string, gitDir: string): string | null {
  const run = git(
    folder,
    ["config", "--includes", "--show-origin", "--null", "--list"],
    { GIT_DIR: gitDir },
  )
  return run.ok ? run.out : null
}
