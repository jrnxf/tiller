// The owner commit (owner git spec 5.2, issue 02): the runner commits the
// ticked paths of a place with the owner's name, and runs no program of the
// folder, but for the known limits below.
//
// - The commit is plumbing on a temporary index: `read-tree` of the checked
//   head, `update-index` of the ticked paths, `write-tree` and
//   `commit-tree`. Then `update-ref` moves the branch only if it is still at
//   the checked head, so a branch that moved is refused, never overwritten.
//   Plumbing runs no commit hook and reads no `commit.cleanup` or
//   `commit.template`. `commit-tree` reads no `commit.gpgSign`, and
//   `--no-gpg-sign` is a second guard. SAFE_CONFIG stops each hook of the
//   hooks folder, and `hooksOff` in `git()` of git.ts turns off each hook of
//   the config that its list call finds.
// - The repository is the folder's own: a `.git` folder, or a linked
//   worktree that its clone vouches for (`objectStore`, as for a push). The
//   later calls name it with `GIT_DIR` and `GIT_WORK_TREE`, so the `.git`
//   file of a linked worktree that changes after the check moves no read and
//   not the commit.
// - The name and email come from the global, then the system config, never
//   from the repo's config, which an agent can write. They go in the
//   environment keys, which win over an `author.name` of the repo.
// - `GIT_LITERAL_PATHSPECS=1` makes each path a plain name, so a ticked
//   `[id].tsx` is not a glob.
// - A path whose filter runs a `clean` or `process` command is refused, and
//   the `noFilters` keys turn off each driver for the calls that remain.
// - An untracked path that git ignores is refused, so a later push cannot
//   publish a file such as `.env`. The changes list never shows one, but a
//   command can name it. A tracked path commits, as with `git commit`.
//
// The known limits: an agent process can still add a filter driver between
// the filter check and `update-index` (as in the reads of changes.ts). It
// can also add a hook of the config between the list call and the real call
// of `git()`, and that hook can then run (see the limit of `hooksOff` in
// git.ts). In a regular clone, `GIT_DIR` names `<top>/.git`, a path in the
// folder. An agent process that swaps that `.git` folder for a link or
// another folder after the check still moves the later calls and the
// commit. Only a sandbox that keeps the top `.git` read-only stops it.

import {
  HIDDEN_CHAR,
  PLACE_FILES_CAP,
  REFUSAL,
  type Command,
  type Refusal,
  type ThreadPlace,
} from "@jrnxf/tiller/chat/protocol"
import { lstat, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  CHANGES_LIMIT_MS,
  filteredPaths,
  locate,
  noFilters,
  operationOf,
  ownBranch,
  refsOf,
  wirePath,
} from "../thread/changes"
import { git, GitError, objectStore } from "./git"

/** A refusal of a failed git step, with the sentence for the owner. */
function failed(message: string): Refusal {
  return { code: REFUSAL.gitFailed, message }
}

/**
 * Why a ticked path cannot go to git, or null. A path comes from the top of
 * the work tree, as the changes list it: never absolute, and with no `..`,
 * `.` or empty part. A name can start with `-`, so each git call takes the
 * names on stdin or after `--`.
 */
export function pathProblem(path: string): string | null {
  const outside = path.startsWith("/") || path.includes("\0")
  const parts = path.split("/")
  if (
    outside ||
    parts.some((part) => part === "" || part === "." || part === "..")
  ) {
    return `A ticked path is outside the work tree: ${shown(path)}.`
  }
  return null
}

/**
 * The bytes of a ticked path. The changes list sends a name that is not
 * UTF-8, starts with `"` or holds a byte below 0x20 or 0x7f, as git
 * quotes it (`"n\376"`, quote.c), and `update-index` takes the bytes of
 * the name. Null for a quoted path that breaks the quote syntax. It takes
 * forms that git never writes, such as `"abc"` or `"\141"`: the commit
 * refuses each path that `wirePath` would not send for its bytes, so a form
 * that no row of the changes list shows names no file.
 */
function pathBytes(path: string): Buffer | null {
  if (!path.startsWith('"')) return Buffer.from(path)
  const body =
    /^"((?:[\x20\x21\x23-\x5b\x5d-\x7e]|\\[0-3][0-7]{2}|\\[abtnvfr"\\])*)"$/.exec(
      path,
    )?.[1]
  if (body === undefined) return null
  const bytes: number[] = []
  for (const part of body.split(/(\\[0-3][0-7]{2}|\\.)/)) {
    if (!part.startsWith("\\")) {
      for (const char of part) bytes.push(char.charCodeAt(0))
      continue
    }
    if (part.length === 4) {
      bytes.push(Number.parseInt(part.slice(1), 8))
      continue
    }
    // `\a` to `\r` are the bytes 7 to 13, in this order.
    const at = "abtnvfr".indexOf(part.slice(1))
    bytes.push(at === -1 ? part.charCodeAt(1) : 7 + at)
  }
  return Buffer.from(bytes)
}

/** Each hidden character, with the `g` flag to find each one. */
const HIDDEN_CHARS = new RegExp(HIDDEN_CHAR.source, "gu")

/** A path for a message: each hidden character as `\uXXXX`. */
function shown(path: string): string {
  return path.replace(HIDDEN_CHARS, (char) =>
    Array.from(
      { length: char.length },
      (_, at) => `\\u${char.charCodeAt(at).toString(16).padStart(4, "0")}`,
    ).join(""),
  )
}

/** The text of a failed `update-index` that matches no known cause. */
const UPDATE_INDEX_FAILED =
  "A ticked path is a folder, or git cannot read it. Tick the files in a folder."

/**
 * The first folder above the ticked name `bytes` (one char for each byte)
 * in the work tree `top` for which `test` holds, as the changes list shows
 * it, or null.
 */
async function firstAbove(
  top: string,
  bytes: string,
  test: (at: Buffer) => Promise<boolean>,
): Promise<string | null> {
  const parts = bytes.split("/").slice(0, -1)
  for (let end = 1; end <= parts.length; end += 1) {
    const above = parts.slice(0, end).join("/")
    const at = Buffer.concat([
      Buffer.from(`${top}/`),
      Buffer.from(above, "latin1"),
    ])
    if (await test(at)) return shown(wirePath(above).path)
  }
  return null
}

/**
 * The sentence for a failed `update-index`, from its stderr (git 2.54, in
 * the C locale). Git names the path that it could not take in its last
 * line, and the cause in an `error:` line that holds the same path. Only
 * those whole lines count, so a name that holds the words of another cause
 * cannot pick it. A cause that matches no known line keeps the text of
 * before.
 */
async function updateIndexProblem(
  top: string,
  err: string,
  named: ReadonlyMap<string, string>,
): Promise<string> {
  const raw = /^fatal: Unable to process path (.*)$/m.exec(err)?.[1]
  // Git prints the bytes of the name, and the stderr is UTF-8 text, so two
  // names that are not UTF-8 can give the same text: then none is named.
  const matches = [...named.keys()].filter(
    (name) => Buffer.from(name, "latin1").toString() === raw,
  )
  const [bytes] = matches
  if (raw === undefined || bytes === undefined || matches.length > 1) {
    return UPDATE_INDEX_FAILED
  }
  const lines = err.split("\n")
  const path = shown(named.get(bytes) ?? bytes)
  if (
    lines.includes(`error: ${raw}: is a directory - add files inside instead`)
  ) {
    return `${path} is a folder. Tick the files in it.`
  }
  if (lines.includes(`error: '${raw}' is beyond a symbolic link`)) {
    const link = await firstAbove(top, bytes, async (at) =>
      lstat(at).then(
        (stat) => stat.isSymbolicLink(),
        () => false,
      ),
    )
    return link === null
      ? `${path} is beyond a link. Commit it from a terminal.`
      : `${path} is beyond ${link}, a link. Commit it from a terminal.`
  }
  if (
    lines.includes(`error: '${raw}' appears as both a file and as a directory`)
  ) {
    // A folder with its own `.git` is a submodule. Else a folder above the
    // path is a file in the commit that the temp index reads.
    const submodule = await firstAbove(top, bytes, async (at) =>
      lstat(Buffer.concat([at, Buffer.from("/.git")])).then(
        () => true,
        () => false,
      ),
    )
    return submodule === null
      ? `${path} is under a path that is a file in the last commit. Commit it from a terminal.`
      : `${path} is in the submodule ${submodule}. Commit it in the submodule from a terminal.`
  }
  if (lines.some((line) => line.startsWith(`error: open("${raw}"): `))) {
    return `git cannot read ${path}. Make it readable, then commit again.`
  }
  return UPDATE_INDEX_FAILED
}

/**
 * The ticked names (one char for each byte) that git cannot stat, as a
 * folder above them is closed (mode 000 or 644), and that the index of the
 * place lacks while HEAD holds them: staged removals, such as the source
 * of a `git mv` out of a closed folder. Any other name that git cannot stat
 * stays for `update-index`, which refuses it.
 */
async function stagedRemovals(
  top: string,
  head: string,
  named: ReadonlyMap<string, string>,
  env: Record<string, string>,
): Promise<string[]> {
  const closed: string[] = []
  for (const name of named.keys()) {
    const at = Buffer.concat([
      Buffer.from(`${top}/`),
      Buffer.from(name, "latin1"),
    ])
    const denied = await lstat(at).then(
      () => false,
      (error: unknown) =>
        error instanceof Error && "code" in error && error.code === "EACCES",
    )
    if (denied) closed.push(name)
  }
  if (closed.length === 0) return []
  // The index against HEAD only, which reads no work tree. A name past the
  // checks is valid UTF-8, so it goes as an argument.
  const paths = closed.map((name) => Buffer.from(name, "latin1").toString())
  const diff = await git(
    top,
    [
      "diff-index",
      "--cached",
      "--no-renames",
      "--name-status",
      "-z",
      head,
      "--",
      ...paths,
    ],
    { env },
  )
  if (diff.code !== 0) return []
  const parts = diff.out.split("\0")
  const removed = new Set<string>()
  for (let at = 0; at + 1 < parts.length; at += 2) {
    if (parts[at] === "D") removed.add(parts[at + 1] ?? "")
  }
  return closed.filter((_, at) => removed.has(paths[at] ?? ""))
}

/**
 * The first of `names` (one char for each byte) that is on the disk, that
 * git ignores and that the index of the place does not hold, or null.
 */
async function ignoredPath(
  top: string,
  names: readonly string[],
  env: Record<string, string>,
): Promise<string | null> {
  const present: string[] = []
  for (const name of names) {
    const at = Buffer.concat([
      Buffer.from(`${top}/`),
      Buffer.from(name, "latin1"),
    ])
    // A path that is gone is a removal, which publishes nothing.
    const gone = await lstat(at).then(
      () => false,
      () => true,
    )
    if (!gone) present.push(name)
  }
  if (present.length === 0) return null
  // `check-ignore` takes no literal pathspecs. A name after `./` has no
  // magic, and it reads no glob.
  const checked = await git(top, ["check-ignore", "-z", "--stdin"], {
    env: { ...env, GIT_LITERAL_PATHSPECS: "0" },
    input: Buffer.from(present.map((name) => `./${name}\0`).join(""), "latin1"),
  })
  // 1: git ignores none.
  if (checked.code === 1) return null
  if (checked.code !== 0) throw new GitError("git check-ignore failed.")
  // The output is UTF-8 text, so a name that is not UTF-8 is matched as text.
  const [first] = checked.out.split("\0")
  return (
    present.find(
      (name) => `./${Buffer.from(name, "latin1").toString()}` === first,
    ) ??
    first ??
    null
  )
}

/**
 * The message as `git commit -F` cleans it (`git stripspace`): no space at
 * the end of a line, no blank line at either end, no two blank lines in a
 * row, and a new line at the end. It is empty when only space is left.
 */
export function cleanMessage(text: string): string {
  const kept: string[] = []
  for (const line of text.split("\n")) {
    const bare = line.replace(/[ \t\r]+$/, "")
    if (bare === "" && (kept.length === 0 || kept.at(-1) === "")) continue
    kept.push(bare)
  }
  while (kept.at(-1) === "") kept.pop()
  return kept.length === 0 ? "" : `${kept.join("\n")}\n`
}

/**
 * The longest subject in the reflog entry, in bytes. `git commit` writes
 * the whole subject, but `update-ref` takes it as one argument, and Linux
 * refuses an argument of 131,072 bytes or more.
 */
const REFLOG_SUBJECT_BYTES = 65_536

/** The subject, cut at a whole character to `REFLOG_SUBJECT_BYTES`. */
function reflogSubject(subject: string): string {
  let bytes = 0
  let end = 0
  for (const char of subject) {
    bytes += Buffer.byteLength(char)
    if (bytes > REFLOG_SUBJECT_BYTES) break
    end += char.length
  }
  return subject.slice(0, end)
}

/** The first value of a key in the global, then the system config. */
async function ownerValue(
  folder: string,
  key: string,
  env: Record<string, string>,
): Promise<string | null> {
  for (const scope of ["--global", "--system"]) {
    const found = await git(
      folder,
      ["config", scope, "--includes", "--get", key],
      { env },
    )
    const value = found.out.trim()
    if (found.code === 0 && value !== "") return value
  }
  return null
}

/**
 * Makes an owner commit of the ticked paths of the place. It gives null when
 * the commit landed, and a refusal otherwise. It never throws: a throw would
 * stop the host.
 */
export async function ownerCommit(
  command: Extract<Command, { type: "git.commit" }>,
  place: ThreadPlace,
): Promise<Refusal | null> {
  try {
    return await commit(command, place)
  } catch (error) {
    return failed(
      error instanceof GitError
        ? error.message
        : "The owner commit failed. Look at the changes again.",
    )
  }
}

async function commit(
  command: Extract<Command, { type: "git.commit" }>,
  place: ThreadPlace,
): Promise<Refusal | null> {
  const { folder } = place
  if (folder === undefined) return failed("This thread has no folder.")
  const paths = [...new Set(command.paths)]
  for (const path of paths) {
    const problem = pathProblem(path)
    if (problem !== null) return failed(problem)
  }
  if (paths.length > PLACE_FILES_CAP) {
    return failed(`Tick at most ${PLACE_FILES_CAP} files.`)
  }

  const signal = AbortSignal.timeout(CHANGES_LIMIT_MS)
  const tree = await locate(folder, signal)
  if (tree === null) {
    return failed("The folder of this thread is in no git work tree.")
  }
  const { top } = tree
  const vouched = await objectStore(
    top,
    `${tree.gitDir}\n${tree.commonDir}\n`,
  ).catch(() => null)
  if (vouched === null) {
    return failed(
      "Use a regular clone or a linked git worktree for this folder.",
    )
  }
  const repository = { GIT_DIR: tree.gitDir, GIT_WORK_TREE: top }
  const head = await git(
    top,
    ["rev-parse", "-q", "--verify", "HEAD^{commit}"],
    { env: repository },
  )
  if (head.code !== 0 || head.out.trim() !== command.head) {
    return {
      code: REFUSAL.headMoved,
      message: "The branch moved since you looked. Look at the changes again.",
    }
  }
  // `commit-tree` gives the commit one parent, so a merge would lose its
  // other side.
  const operation = await operationOf(tree.gitDir)
  if (operation !== null) {
    return failed(
      `A ${operation} is in progress. Finish it from a terminal first.`,
    )
  }
  const { base, current } = await refsOf(top, signal, repository)
  // HEAD can name any ref under `refs/`: the commit moves only a branch.
  if (
    current === null ||
    !current.startsWith("refs/heads/") ||
    !ownBranch(base, current)
  ) {
    return {
      code: REFUSAL.headMoved,
      message:
        "HEAD is on the base branch or detached, so the runner does not commit here.",
    }
  }
  // Each ticked name by its bytes (one char for each byte), to its path.
  const named = new Map<string, string>()
  for (const path of paths) {
    const bytes = pathBytes(path)
    // `wirePath` gives a 0 byte back as `"\000"`: `pathProblem` refuses it.
    if (
      bytes === null ||
      wirePath(bytes.toString("latin1")).path !== path ||
      pathProblem(bytes.toString("latin1")) !== null
    ) {
      return failed(`A ticked path is not a name: ${shown(path)}.`)
    }
    named.set(bytes.toString("latin1"), path)
  }
  const { config, drivers } = await noFilters(top, signal, repository)
  const [filtered] = await filteredPaths(
    top,
    [...named.keys()],
    drivers,
    signal,
    repository,
    true,
  )
  if (filtered !== undefined) {
    return {
      code: REFUSAL.cleanFilter,
      message: `${shown(named.get(filtered) ?? filtered)} uses a git filter. Commit it from a terminal.`,
    }
  }

  const name = await ownerValue(top, "user.name", repository)
  const email = await ownerValue(top, "user.email", repository)
  if (name === null || email === null) {
    return failed(
      "Set user.name and user.email in your global git config, then commit again.",
    )
  }

  const env = {
    ...config,
    ...repository,
    GIT_LITERAL_PATHSPECS: "1",
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
  }
  const message = cleanMessage(command.message)
  const subject = message.split("\n")[0] ?? ""
  if (subject === "") return failed("The message is empty.")
  const scratch = await mkdtemp(join(tmpdir(), "owner-commit-"))
  try {
    const index = { ...env, GIT_INDEX_FILE: join(scratch, "index") }
    const read = await git(top, ["read-tree", command.head], { env: index })
    if (read.code !== 0) return failed("git read-tree failed.")
    // A staged removal in a folder that git cannot search leaves the index
    // with no stat, as `git commit` and `git commit -- <path>` take it.
    const removals = await stagedRemovals(top, command.head, named, env)
    const kept = [...named.keys()].filter((name) => !removals.includes(name))
    // A missing path leaves the index, a new one joins it. A folder that is
    // not a submodule fails: git takes no folder in `update-index`.
    for (const [flags, names] of [
      [["--add", "--remove"], kept],
      [["--force-remove"], removals],
    ] as const) {
      if (names.length === 0) continue
      const updated = await git(
        top,
        ["update-index", ...flags, "-z", "--stdin"],
        {
          env: index,
          input: Buffer.from(
            names.map((name) => `${name}\0`).join(""),
            "latin1",
          ),
        },
      )
      if (updated.code !== 0) {
        return failed(await updateIndexProblem(top, updated.err, named))
      }
    }
    const ignored = await ignoredPath(top, kept, env)
    if (ignored !== null) {
      return failed(
        `Git ignores ${shown(named.get(ignored) ?? ignored)}, so the runner does not commit it. To commit it, run git add -f on it in a terminal first.`,
      )
    }
    const written = await git(top, ["write-tree"], { env: index })
    const before = await git(top, ["rev-parse", `${command.head}^{tree}`], {
      env,
    })
    if (written.code !== 0 || before.code !== 0) {
      return failed("git write-tree failed.")
    }
    if (written.out.trim() === before.out.trim()) {
      return failed("No ticked file has a change to commit.")
    }
    const made = await git(
      top,
      [
        "commit-tree",
        "--no-gpg-sign",
        written.out.trim(),
        "-p",
        command.head,
        "-F",
        "-",
      ],
      { env, input: message },
    )
    if (made.code !== 0) return failed("git commit-tree failed.")
    const moved = await git(
      top,
      [
        "update-ref",
        "-m",
        `commit: ${reflogSubject(subject)}`,
        current,
        made.out.trim(),
        command.head,
      ],
      { env },
    ).catch(async (error: unknown) => {
      if (!(error instanceof GitError)) throw error
      // A time limit can stop `update-ref` after it wrote the ref: then the
      // commit landed, and the owner must not commit it again.
      const now = await git(top, ["rev-parse", "--verify", "-q", current], {
        env,
      }).catch(() => null)
      if (now?.out.trim() === made.out.trim()) return error
      throw error
    })
    if (moved instanceof GitError) {
      return failed(
        `The commit landed, but git stopped before it finished. ${moved.message} Run git status in a terminal.`,
      )
    }
    if (moved.code !== 0) {
      // The new commit stays with no ref. `git gc` prunes it once it is
      // older than `gc.pruneExpire`, two weeks by default.
      return {
        code: REFUSAL.headMoved,
        message:
          "The branch moved since you looked. Look at the changes again.",
      }
    }
    // The index takes the committed files, as `git commit --only` does.
    // The names go by their bytes on stdin, as `update-index` takes them.
    // The branch moved already, so each failure of this step, a throw too
    // (a time limit, a config that an agent broke), says the commit landed.
    const reset = await git(
      top,
      [
        "reset",
        "-q",
        made.out.trim(),
        "--pathspec-from-file=-",
        "--pathspec-file-nul",
      ],
      {
        env,
        input: Buffer.from(
          [...named.keys()].map((name) => `${name}\0`).join(""),
          "latin1",
        ),
      },
    ).catch((error: unknown) => {
      if (error instanceof GitError) return error
      throw error
    })
    if (reset instanceof GitError || reset.code !== 0) {
      const why = reset instanceof GitError ? ` ${reset.message}` : ""
      return failed(
        `The commit landed, but git could not update the index afterward.${why} Run git status in a terminal.`,
      )
    }
    return null
  } finally {
    // A failed removal leaves a temp folder, and must not replace the result.
    await rm(scratch, { recursive: true, force: true }).catch(() => {})
  }
}
