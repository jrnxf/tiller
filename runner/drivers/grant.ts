// The name of a lasting grant: what "Always allow `git push` here" allows.
// A grant is a security boundary, so the text of the button and the calls
// that it lets through come from the one function below. It reads a command
// only when each shell reads it the same way: one program with plain words.
// The one addition is a push that ends in ` 2>&1`, which agents write often.
// When in doubt it gives no name, and the owner gets the question again.
import { realpathSync } from "node:fs"
import { isAbsolute, resolve } from "node:path"

import { realHome } from "../repositories/path"
import { short, textOf } from "./shown"

import type { ApprovalGrant } from "@jrnxf/tiller/chat/protocol"

/** The longest command, or tool with its server, that a button names whole. */
export const NAME_MAX = 80

// One word, up to the next space: bare, or in quotes with nothing in it
// that a shell expands. Bare words take no `;`, `&`, `|`, `<`, `>`, `$`,
// backtick, `~`, glob, brace, bracket, `#`, backslash or line break, and
// quoted ones take printable ASCII only.
const WORD =
  /(?:([\w.,:@%+=/-]+)|'([\x20-\x26\x28-\x5B\x5D-\x7E]*)'|"([\x20\x23\x25-\x5B\x5D-\x5F\x61-\x7E]*)")(?: +|$)/y

type Word = { text: string; bare: boolean }

/** The words of a plain command, or null for each other command. */
function wordsOf(command: string): Word[] | null {
  const text = command.replace(/^ +/, "")
  const words: Word[] = []
  WORD.lastIndex = 0
  while (WORD.lastIndex < text.length) {
    const found = WORD.exec(text)
    if (found === null) return null
    const [, bare, single, double] = found
    // zsh reads `=name` as the path of a program.
    if (bare?.startsWith("=")) return null
    words.push({
      text: bare ?? single ?? double ?? "",
      bare: bare !== undefined,
    })
  }
  return words
}

// Programs that change the shell or run their words as a command, so the
// name says less than what runs.
const NOT_NAMED = new Set([
  ".",
  "alias",
  "builtin",
  "cd",
  "command",
  "eval",
  "exec",
  "export",
  "popd",
  "pushd",
  "set",
  "source",
  "trap",
  "unalias",
  "unset",
])

const pushFlags = new Set([
  "-u",
  "--set-upstream",
  "-q",
  "--quiet",
  "-v",
  "--verbose",
  "--porcelain",
  "--progress",
  "-n",
  "--dry-run",
])
const addFlags = new Set(["-A", "--all", "-u", "--update", "-v", "--verbose"])
const commitFlags = new Set(["-a", "--all", "-q", "--quiet"])
const messageFlags = new Set(["-m", "-am", "--message"])

/**
 * The commands that a button names with no arguments, each with the
 * arguments that the name covers. Another argument can do more than the name
 * says: `git push --receive-pack=…` runs a program, `--force` and `:branch`
 * remove work, and a remote that is a path runs the hooks of that folder.
 */
const named: Record<string, (args: readonly string[]) => boolean> = {
  "git push": (args) => {
    const [remote = "origin", ...refs] = args.filter(
      (arg) => !pushFlags.has(arg),
    )
    return remote === "origin" && refs.every((ref) => /^\w[\w./-]*$/.test(ref))
  },
  "git add": (args) =>
    args.every((arg) => addFlags.has(arg) || /^[^-]/.test(arg)),
  "git commit": ([...left]) => {
    for (let arg = left.shift(); arg !== undefined; arg = left.shift()) {
      if (messageFlags.has(arg)) left.shift()
      else if (!commitFlags.has(arg)) return false
    }
    return true
  },
}

/** The words of a command that a name can stand for, or null. */
function namedWords(command: string): Word[] | null {
  const words = wordsOf(command)
  const program = words?.[0]?.text ?? ""
  // An assignment (`A=1 git push`) is no program.
  return /^[\w./-]+$/.test(program) && !NOT_NAMED.has(program) ? words : null
}

/** The short name that covers a plain command, such as `git push`, or null. */
function shortName(command: string): string | null {
  const [program, verb, ...rest] = namedWords(command) ?? []
  if (program === undefined || verb === undefined) return null
  const name = `${program.text} ${verb.text}`
  const covers = Object.hasOwn(named, name) ? named[name] : undefined
  return covers?.(rest.map((word) => word.text)) ? name : null
}

// It sends the errors of a program to its output: it writes no file and
// starts nothing.
const MERGED = " 2>&1"

/**
 * The push before an ending of exactly ` 2>&1`, or null for each other
 * command. What is left goes through the same reader as a push with no
 * ending, so a second redirect or a separator before it gives null.
 */
function mergedPush(command: string): string | null {
  if (!command.endsWith(MERGED)) return null
  const push = command.slice(0, -MERGED.length)
  return shortName(push) === "git push" ? push : null
}

/**
 * The whole command as the name of a grant that allows this command and no
 * other, or null when a button cannot name it.
 */
export function wholeName(command: string): string | null {
  const push = mergedPush(command)
  const words = namedWords(push ?? command)
  // Quotes can hold a whole script (`sh -c '…'`), so a button names none.
  if (words === null || !words.every((word) => word.bare)) return null
  const whole =
    words.map((word) => word.text).join(" ") + (push === null ? "" : MERGED)
  return whole.length <= NAME_MAX ? whole : null
}

/**
 * What a lasting grant of this command names, or null when no button can
 * name it: `git push` for a push with common arguments, else the command
 * itself, whole. Two commands with one name are one grant, so `git push` and
 * `git push 2>&1` cover each other.
 */
export function grantName(command: string): string | null {
  return shortName(mergedPush(command) ?? command) ?? wholeName(command)
}

/**
 * Where a command that a grant can name pushes: `here` for a push in the
 * folder of the call, `unknown` for one that can push another repository or
 * run other hooks (`git -C ../b push`, `git push --recurse-submodules=…`), or
 * that another program starts (`timeout 60 git push`), else null.
 */
export function pushPlace(command: string): "here" | "unknown" | null {
  const found = namedWords(mergedPush(command) ?? command) ?? []
  const words = found.map((word) => word.text)
  const at = words.findIndex((word) => /(?:^|\/)git$/i.test(word))
  if (at === -1) return null
  const [verb = "", ...rest] = words.slice(at + 1)
  if (verb !== "push") {
    return verb.startsWith("-") && rest.includes("push") ? "unknown" : null
  }
  // Git takes a short form of an option, such as `--recurse`.
  const recurses = rest.some((word) => word.startsWith("--recu"))
  return at > 0 || recurses ? "unknown" : "here"
}

/** The button of a grant. It ends with the thread, or before it. */
export const grantLabel = (name: string) => `Always allow \`${name}\` here`

/**
 * The path of a folder with each link followed, or as it is when it cannot
 * be read. A grant is for this folder, so a link that moves takes none along.
 */
export function realFolder(folder: string): string {
  try {
    return realpathSync.native(folder)
  } catch {
    return resolve(folder)
  }
}

// The longest folder that a card names. The line stays in view above the
// buttons. It cuts a long path there, and a press shows it whole, so a longer
// one would then cover the command on a phone.
const FOLDER_MAX = 100

// Blanks that make two paths look the same: any but a plain space, two in a
// row, and one at the end of a name.
const ODD_BLANKS = /[^\S ]| {2}| (?:\/|$)|\/ /

/**
 * What a card says about the reach of its lasting grant: when it ends, and
 * the folder that it holds for when that is not `own`, the folder of the
 * thread. The folder is the real one of the call, never a text of the agent.
 * Null when the card cannot show that folder whole and as it is: the button
 * says "here", so it then has no meaning, and the card offers no grant.
 */
export function grantReach(
  ends: string,
  runsIn: string | null | undefined,
  own: string,
): ApprovalGrant | null {
  if (!runsIn || !isAbsolute(runsIn)) return null
  const real = realFolder(runsIn)
  if (real === realFolder(own)) return { ends }
  const home = realHome()
  const folder =
    real === home || real.startsWith(`${home}/`)
      ? `~${real.slice(home.length)}`
      : real
  const whole =
    folder.length <= FOLDER_MAX &&
    textOf(short(folder)) === folder &&
    !ODD_BLANKS.test(folder)
  return whole ? { ends, folder } : null
}
