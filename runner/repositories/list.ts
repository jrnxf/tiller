// The repository list of the runner and the trust rule (runner spec 5.11).
// A hook or an MCP server of a repository runs code on the Mac on the first
// turn, and an SDK session shows no trust dialog of its own. So the runner
// keeps a mark for each folder that the owner trusted, and the thread host
// refuses `thread.create` in a folder with no mark.
//
// Only the socket takes a mark back, and only the socket and the door set one,
// the door while the owner lets it (rule 9): this module has no caller in the
// command path that sets one. Each path is compared at its real path, so a
// `..`, a link or a case change of the name cannot reach a folder outside a
// mark.
import { formatRepository, quotedName } from "@jrnxf/tiller/chat/protocol"
import { accessSync, constants, existsSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

import { claudeDefault } from "../drivers/claude/default-model"
import { originOf } from "../github/git"
import { readSetup, type SetupFile } from "../worktrees/setup"
import {
  canHoldMark,
  covers,
  type Approvals,
  type Ask,
  type Failure,
  failureText,
  ownPath,
  realFolder,
  realHome,
} from "./path"
import { isPrivate, privateText } from "./private-folders"
import { threadFolders, writerOf } from "./thread-folders"

import type {
  GitCommand,
  GitCommandApprove,
  GitCommandFile,
  Repository,
} from "@jrnxf/tiller/chat/protocol"

import type { ApprovedCommand, CommandPin } from "../store/approved-commands"
import type { StoredRepository, StoredWorktree, Store } from "../store/store"
import type { Setting } from "./git-config"

/** The folder is not an absolute path of a folder that exists on the Mac. */
export class FolderMissing extends Error {
  constructor(folder: string) {
    super(`${folder} is not a folder on the machine that runs the agents.`)
    this.name = "FolderMissing"
  }
}

/**
 * Why the add of a paired device stops. `missing`: not a folder that the
 * runner can open. `link`: the path leads to another folder, or the disk
 * spells it another way. `private`: `isPrivate`. `check`: any other part of
 * the trust rule. `stopped`: it may not add now. No path goes with one, as the
 * device must not learn a name that it did not send.
 */
export type DeviceRefusal = {
  refused:
    | "missing"
    | "link"
    | "home"
    | "temp"
    | "private"
    | "check"
    | "stopped"
}

/** The path with the home folder in place of a `~` at its start. */
function fromHome(folder: string): string {
  return folder === "~" || folder.startsWith("~/")
    ? join(realHome(), folder.slice(1))
    : folder
}

/** The runner may read the names in the folder and go into it. */
function canRead(folder: string): boolean {
  try {
    accessSync(folder, constants.R_OK | constants.X_OK)
    return true
  } catch {
    return false
  }
}

function exists(folder: string): boolean {
  try {
    return statSync(folder).isDirectory()
  } catch {
    return false
  }
}

/**
 * A mark on the folder would trust more than the owner meant: `/`, the home
 * folder or a folder above it, a folder that holds the temp folder, or a
 * folder that another user owns or each user can write (`canHoldMark`).
 * The text names the cause and the path that failed.
 */
export class FolderTooWide extends Error {
  constructor(folder: string, failure: Failure) {
    super(`${folder} cannot be trusted: ${failureText(failure)}`)
    this.name = "FolderTooWide"
  }
}

/** The folder can hold keys or the data of an app (`isPrivate`). */
export class FolderPrivate extends Error {
  constructor(real: string) {
    super(privateText(quotedName(real)))
    this.name = "FolderPrivate"
  }
}

/**
 * What the trust rule says about a folder: a mark covers it (with its real
 * path), no mark covers it, the agent of another thread can write the git
 * folder of its repository (with the real folder of that thread as
 * `writer`, each config key that names a path it can write, with its file,
 * as `settings`, or none, and the old remote file that names it as `file`),
 * a mark covers it but its repository has a shell setting that the owner
 * has not approved (with each shell setting and its state, as `settings`),
 * or it is not a folder on the Mac.
 */
export type Trust =
  | {
      kind: "trusted"
      folder: string
      /** Each shell setting of the repository, each one approved. */
      settings?: Ask[]
    }
  | {
      kind: "untrusted"
      failed?: Failure
      /**
       * No mark covers the folder, and none can: it can hold keys
       * (`isPrivate`). The path is the one that the caller gave.
       */
      private?: string
    }
  | {
      kind: "exposed"
      folder: string
      writer: string
      settings: Setting[]
      file?: string
    }
  | {
      kind: "commands"
      folder: string
      settings: Ask[]
    }
  | { kind: "missing" }

/**
 * The hash of an approval is not the hash of the setup script now: the file
 * changed after the owner saw it, or it is gone (runner issue 30).
 */
export class SetupChanged extends Error {
  constructor() {
    super(
      "The setup script changed, or it is gone. Read its steps again before you approve them.",
    )
    this.name = "SetupChanged"
  }
}

/**
 * The config no longer holds a text that the screen showed, so the owner
 * did not read what it holds now.
 */
export class CommandChanged extends Error {
  constructor() {
    super(
      "The git config changed after the screen read it. Read the commands again before you approve them.",
    )
    this.name = "CommandChanged"
  }
}

/** A shell setting that no approval can take (`Ask` state `blocked`). */
export class CommandBlocked extends Error {
  constructor(key: string) {
    super(
      `The git setting ${key} cannot be approved: git would run a file that the runner cannot pin. Remove it from the config.`,
    )
    this.name = "CommandBlocked"
  }
}

/**
 * True for the top folder of a checkout: its `.git` is the file of a worktree,
 * or a git folder with a `HEAD`. Git reads no other `.git`.
 */
function isCheckout(dir: string): boolean {
  const git = join(dir, ".git")
  try {
    const found = statSync(git, { throwIfNoEntry: false })
    return found?.isFile() === true || existsSync(join(git, "HEAD"))
  } catch {
    // `throwIfNoEntry` covers only a missing file. A folder that the runner
    // cannot read holds no checkout that it can use.
    return false
  }
}

/**
 * The checkout that holds a folder: the nearest folder at or above it with
 * a `.git`. The setup file lives there, so a row of a subfolder or of the
 * checkout itself shows the same script that a new worktree runs. The
 * folder itself when none is found.
 */
export function checkoutOf(folder: string): string {
  for (let dir = folder; ; dir = dirname(dir)) {
    if (isCheckout(dir)) return dir
    if (dirname(dir) === dir) return folder
  }
}

/** The setup of a folder, as the list shows it. */
function setupView(row: StoredRepository): Repository["setup"] {
  const setup = readSetup(checkoutOf(row.folder))
  if (setup === null || "error" in setup) return null
  return {
    hash: setup.hash,
    steps: setup.steps,
    approved: row.setupHash === setup.hash,
  }
}

/** The `owner/name` of the `origin` remote of a folder, or null. */
async function repositoryOf(folder: string): Promise<string | null> {
  try {
    const origin = await originOf(folder)
    return origin === null ? null : formatRepository(origin.repository)
  } catch {
    // Not a repository, or git failed: the list shows no repository.
    return null
  }
}

/** The models that the settings of a folder name, by agent. */
export function defaultsView(folder: string): Repository["defaults"] {
  try {
    const claude = claudeDefault(folder)
    return claude === null ? {} : { claude }
  } catch {
    // One folder with bad settings must not end the read of the others.
    return {}
  }
}

function view(row: StoredRepository): Repository {
  return {
    id: row.id,
    folder: row.folder,
    repository: row.repository,
    trusted: row.trustedAt !== null,
    addedAt: row.addedAt,
    trustedAt: row.trustedAt,
    exists: exists(row.folder),
    setup: setupView(row),
    defaults: defaultsView(row.folder),
  }
}

/**
 * The setup script of a main checkout for a new worktree (runner issue
 * 30): the file, and whether the owner approved its hash. Null with no
 * file. A file that the runner does not take gives its reason.
 */
export type SetupApproval =
  | { kind: "none" }
  | { kind: "invalid"; error: string }
  | { kind: "unapproved"; setup: SetupFile }
  | { kind: "approved"; setup: SetupFile }

export type Repositories = {
  /** The list, with `exists` from a `stat` of each folder now. */
  list(): Repository[]
  /**
   * Adds a folder that exists, at its real path, with the repository of
   * its `origin` remote. A `~` at the start is the home folder. The same
   * folder again changes only the mark. It throws `FolderMissing` for a path
   * that is not a folder, `FolderPrivate` for a folder that can hold keys, and
   * `FolderTooWide` for a folder that cannot hold a mark.
   */
  add(folder: string, trust: boolean): Promise<Repository>
  /**
   * Adds a folder with a mark for a paired device (rule 9), under the rule of
   * `add` and one more: the path names the folder itself. `may` answers right
   * before the write, with no wait between them: the owner can turn the switch
   * off, or remove the device, while git reads the folder.
   */
  addForDevice(
    folder: string,
    rule: { may: () => boolean },
  ): Promise<{ row: Repository } | DeviceRefusal>
  /**
   * Sets or takes back the mark of a row. Null for an unknown id. A new
   * mark throws as `add` does.
   */
  trust(id: string, trust: boolean): Repository | null
  /**
   * Approves the setup script of a row by its hash (runner issue 30). Only
   * the socket calls it (rule 9). Null for an unknown id. It throws
   * `SetupChanged` when `hash` is not the hash of the file now.
   */
  approveSetup(id: string, hash: string): Repository | null
  /** The setup script of a main checkout, and its approval. */
  setup(main: string): SetupApproval
  /** Takes a row off the list, with its mark. Its threads stay. */
  remove(id: string): boolean
  /**
   * Whether a mark on the folder or a folder above it covers it. A folder
   * of a worktree that the runner made takes the mark of its main checkout.
   */
  trusted(
    folder: string,
    own?: Pick<StoredWorktree, "main" | "folder"> | null,
  ): Trust
  /**
   * Puts the real path of a trusted folder that a thread starts in on the
   * list, with no mark of its own. A folder on the list stays as it is.
   */
  note(folder: string): Promise<void>
  /**
   * The `owner/name` of the `origin` remote of a folder now, or null for a
   * folder that is in no repository of GitHub.
   */
  nameOf(folder: string): Promise<string | null>
  /**
   * Reads the repository of each row that the runner never read, such as
   * the marks of the first start.
   */
  fill(): Promise<void>
  /**
   * Each shell setting of the repository of a folder, with its state
   * (runner spec 5.11). None when the folder is trusted, or when another
   * rule refuses it first. Only the socket calls it (rule 9).
   */
  commands(folder: string): { folder: string; commands: GitCommand[] }
  /**
   * Approves the texts that the screen showed, each in one config file
   * under one key, and pins each path of them that a thread can write. It
   * throws `CommandChanged` when the config of the folder no longer holds
   * one, and `CommandBlocked` for one that no approval can take: it then
   * writes nothing. Only the socket calls it (rule 9).
   */
  approveCommands(
    folder: string,
    commands: GitCommandApprove["commands"],
  ): { folder: string; commands: GitCommand[] }
  /** Each approval of the store. */
  approvals(): ApprovedCommand[]
  /**
   * Takes one approval back. The next check of a thread asks again. False
   * for an unknown id.
   */
  removeApproval(id: string): boolean
}

export type RepositoryOptions = {
  /** The data folder of the runner. No one can add it. */
  data: string
  /**
   * A mark went: the owner took it back, or took its row off the list. The
   * core stops the turn of each thread that no mark covers now, as Claude
   * Code reads the trust of a folder only at the start of a session.
   */
  onMarkGone?: () => void
}

/**
 * True when each watched path of the shell setting `ask` is now as the
 * screen read it (`files`), with the same kind and hash.
 */
function sameFiles(
  ask: Ask,
  files: readonly Pick<GitCommandFile, "path" | "kind" | "hash">[],
): boolean {
  const watched = ask.files.filter((file) => file.watched)
  return watched.every((file) =>
    files.some(
      (shown) =>
        shown.path === file.path &&
        shown.kind === file.kind &&
        shown.hash === file.hash,
    ),
  )
}

/** The trust of a folder whose shell settings are each approved. */
function trustedOf(folder: string, asks: Ask[] | undefined): Trust {
  return asks === undefined
    ? { kind: "trusted", folder }
    : { kind: "trusted", folder, settings: asks }
}

/**
 * The pins of the watched paths of a shell setting as they are now: the
 * hash of each file and the kind of each folder. An absent path pins
 * nothing: it passes while it stays absent.
 */
function pinsOf(ask: Ask): CommandPin[] {
  const pins: CommandPin[] = []
  for (const file of ask.files) {
    if (!file.watched) continue
    if (file.kind === "file" && file.hash !== null) {
      pins.push({ word: file.word, kind: "file", hash: file.hash })
    } else if (file.kind === "folder") {
      pins.push({ word: file.word, kind: "folder" })
    }
  }
  return pins
}

export function makeRepositories(
  store: Store,
  options: RepositoryOptions,
): Repositories {
  /**
   * The rule of each new mark, on each device. The home folder and a folder
   * above it hold keys too: `canHoldMark` refuses them, with a text that fits.
   */
  function refusesKeys(real: string): boolean {
    const home = realHome()
    const data = realFolder(options.data) ?? options.data
    return !covers(real, home) && isPrivate(real, home, data)
  }

  return {
    list: () => store.repositories().map(view),

    async add(folder, trust) {
      const real = realFolder(fromHome(folder))
      if (real === null) throw new FolderMissing(folder)
      if (refusesKeys(real)) throw new FolderPrivate(real)
      const failure = canHoldMark(real, { underHome: false })
      if (failure !== null) throw new FolderTooWide(folder, failure)
      const repository = await repositoryOf(real)
      return view(store.putRepository({ folder: real, repository, trust }))
    },

    async addForDevice(folder, { may }) {
      const named = fromHome(folder)
      const real = realFolder(named)
      if (real === null || !canRead(real)) return { refused: "missing" }
      // The owner read the path, not the folder that a link leads to.
      if (real !== resolve(named)) return { refused: "link" }
      if (covers(real, realHome())) return { refused: "home" }
      if (refusesKeys(real)) return { refused: "private" }
      const failure = canHoldMark(real, { underHome: false })
      if (failure !== null) {
        return { refused: failure.reason === "temp" ? "temp" : "check" }
      }
      const repository = await repositoryOf(real)
      if (!may()) return { refused: "stopped" }
      return {
        row: view(
          store.putRepository({ folder: real, repository, trust: true }),
        ),
      }
    },

    trust(id, trust) {
      if (trust) {
        // The same rule as `add`: the folder may have changed since the row
        // joined the list.
        const folder = store.repositories().find((one) => one.id === id)?.folder
        if (folder !== undefined) {
          // A folder that is now a link, or whose case changed, is not the
          // folder that the owner added.
          const real = realFolder(folder)
          if (real !== folder) throw new FolderMissing(folder)
          if (refusesKeys(real)) throw new FolderPrivate(real)
          const failure = canHoldMark(real, { underHome: false })
          if (failure !== null) throw new FolderTooWide(folder, failure)
        }
      }
      const row = store.trustRepository(id, trust)
      if (row !== null && !trust) options.onMarkGone?.()
      return row === null ? null : view(row)
    },

    approveSetup(id, hash) {
      const row = store.repositories().find((one) => one.id === id)
      if (row === undefined) return null
      const setup = readSetup(checkoutOf(row.folder))
      if (setup === null || "error" in setup || setup.hash !== hash) {
        throw new SetupChanged()
      }
      const approved = store.approveSetup(id, hash)
      return approved === null ? null : view(approved)
    },

    setup(main) {
      const setup = readSetup(main)
      if (setup === null) return { kind: "none" }
      if ("error" in setup) return { kind: "invalid", error: setup.error }
      // Any row of this checkout may hold the approval: the row of the
      // checkout, or of a folder inside it.
      const approved = store
        .repositories()
        .some(
          (one) =>
            one.setupHash === setup.hash && checkoutOf(one.folder) === main,
        )
      return approved
        ? { kind: "approved", setup }
        : { kind: "unapproved", setup }
    },

    remove(id) {
      const removed = store.deleteRepository(id)
      if (removed) options.onMarkGone?.()
      return removed
    },

    // `own` is the worktree of the thread that asks, before its row is in
    // the store: the create makes it before its step commits.
    trusted: (folder, own) => trustOf(folder, own),

    // The row comes first, and the read of git after it only updates it:
    // a row that the owner takes off the list during the read stays off.
    async note(folder) {
      const row = store.noteRepository(folder)
      if (row === null) return
      store.nameRepository(row.id, await repositoryOf(folder))
    },

    nameOf: repositoryOf,

    async fill() {
      for (const row of store.repositories()) {
        if (row.readAt !== null) continue
        store.nameRepository(row.id, await repositoryOf(row.folder))
      }
    },

    commands(folder) {
      const real = realFolder(folder) ?? folder
      return { folder: real, commands: listed(asksOf(folder)) }
    },

    approveCommands(folder, commands) {
      const asks = asksOf(folder)
      const chosen = commands.map((wanted) => {
        // The screen shows the real path of the file (`gitCommandSchema`).
        const found = asks.find(
          (one) =>
            one.key === wanted.key &&
            one.real === wanted.file &&
            one.value === wanted.value,
        )
        if (found === undefined || !sameFiles(found, wanted.files)) {
          throw new CommandChanged()
        }
        if (found.state === "blocked" || found.real === null) {
          throw new CommandBlocked(found.key)
        }
        return { ask: found, file: found.real }
      })
      for (const { ask, file } of chosen) {
        const held = asks
          .filter((one) => one.real === file && one.key === ask.key)
          .map((one) => one.value)
        store.approvedCommands.approve(
          { file, key: ask.key, value: ask.value },
          pinsOf(ask),
          held,
        )
      }
      return {
        folder: realFolder(folder) ?? folder,
        commands: listed(asksOf(folder)),
      }
    },

    approvals: () => store.approvedCommands.list(),

    removeApproval(id) {
      const removed = store.approvedCommands.remove(id)
      // A running turn keeps its session: it stops, as for a mark.
      if (removed) options.onMarkGone?.()
      return removed
    },
  }

  /** The approvals of the store, read once for each check. */
  function approvalsNow(): Approvals {
    const rows = store.approvedCommands.list()
    return (file, key, value) =>
      rows.find(
        (row) => row.file === file && row.key === key && row.value === value,
      )?.files ?? null
  }

  /** The shell settings of the repository of a folder, with their states. */
  function asksOf(folder: string): Ask[] {
    const trust = trustOf(folder, null)
    if (trust.kind === "commands") return trust.settings
    return trust.kind === "trusted" ? (trust.settings ?? []) : []
  }

  /** The shell settings as the screen shows them, with the older texts. */
  function listed(asks: readonly Ask[]): GitCommand[] {
    const rows = store.approvedCommands.list()
    return asks.map((one) => {
      const row = rows.find(
        (it) =>
          it.file === one.real && it.key === one.key && it.value === one.value,
      )
      return {
        key: one.key,
        file: one.real ?? one.file,
        value: one.value,
        state: one.state,
        approvedAt: row?.approvedAt ?? null,
        files: one.files.map(
          ({ word, path, kind, hash, watched, changed }) => ({
            word,
            path,
            kind,
            hash,
            watched,
            changed,
          }),
        ),
        placeholders: one.placeholders,
        unread: one.unread,
        before: rows
          .filter(
            (it) =>
              it.file === one.real &&
              it.key === one.key &&
              !asks.some(
                (held) =>
                  held.real === it.file &&
                  held.key === it.key &&
                  held.value === it.value,
              ),
          )
          .map((it) => it.value),
      }
    })
  }

  function trustOf(
    folder: string,
    own: Pick<StoredWorktree, "main" | "folder"> | null | undefined,
  ): Trust {
    const approved = approvalsNow()
    // A worktree that the runner made is trusted when its main checkout
    // is trusted (runner spec 5.12), and when the rule of a mark holds for
    // its own folders, as if a mark were on its top.
    const real = realFolder(folder)
    const path = real ?? folder
    const worktree =
      own !== undefined && own !== null && covers(own.folder, path)
        ? own
        : store.worktrees().find((row) => covers(row.folder, path))
    if (worktree !== undefined) return worktreeTrust(worktree, real, approved)
    return markTrust(folder, approved)
  }

  /** The trust rule of a folder that is in no worktree of the runner. */
  function markTrust(folder: string, approved: Approvals): Trust {
    const real = realFolder(folder)
    if (real === null) return { kind: "missing" }
    // Each folder from the thread's folder up to the mark, and each one
    // above the mark, must be the owner's alone, now: another user could
    // have opened one, or made one again, since the mark (`ownPath`). No
    // other thread may write its git folder: a thread can have started in
    // a folder above it since the last check. The folder of this thread
    // counts first, also before the thread exists (`thread.create`): its
    // own agent can write a git folder below it, as of a bare repository.
    const others = threadFolders(store).filter((folder) => folder !== real)
    const folders = [real, ...others]
    const writer = (path: string) => writerOf(folders, path)
    let exposed: {
      writer: string
      settings: Setting[]
      file?: string
    } | null = null
    // A mark that trusts the folder wins, then a thread that can write
    // its git folder, then a shell setting of its repository.
    let asks: Ask[] | null = null
    // The cause of the deepest mark that covers the folder and refuses it:
    // its check is the one nearest the folder.
    let failed: { cause: Failure; depth: number } | null = null
    for (const row of store.repositories()) {
      if (row.trustedAt === null) continue
      const owned = ownPath(real, row.folder, writer, approved)
      if (owned.own) return trustedOf(real, owned.asks)
      if (exposed === null && owned.writer !== null) {
        exposed = {
          writer: owned.writer,
          settings: owned.settings,
          ...(owned.file === undefined ? {} : { file: owned.file }),
        }
      }
      if (asks === null && owned.asks !== undefined) asks = owned.asks
      if (
        owned.failed !== undefined &&
        (failed === null || row.folder.length > failed.depth)
      ) {
        failed = { cause: owned.failed, depth: row.folder.length }
      }
    }
    if (exposed !== null) return { kind: "exposed", folder: real, ...exposed }
    if (asks !== null) return { kind: "commands", folder: real, settings: asks }
    if (failed !== null) return { kind: "untrusted", failed: failed.cause }
    return refusesKeys(real)
      ? { kind: "untrusted", private: folder }
      : { kind: "untrusted" }
  }

  /**
   * The trust rule of a folder of a worktree that the runner made. Before
   * the worktree exists, the rule of its main checkout decides, so a retry
   * of a first turn whose worktree failed passes the check and makes it.
   */
  function worktreeTrust(
    row: Pick<StoredWorktree, "main" | "folder">,
    real: string | null,
    approved: Approvals,
  ): Trust {
    const main = markTrust(row.main, approved)
    if (main.kind !== "trusted" || real === null) return main
    const others = threadFolders(store).filter((folder) => folder !== real)
    const owned = ownPath(
      real,
      row.folder,
      (path) => writerOf([real, ...others], path),
      approved,
    )
    if (owned.own) return trustedOf(real, owned.asks)
    if (owned.writer !== null) {
      return {
        kind: "exposed",
        folder: real,
        writer: owned.writer,
        settings: owned.settings,
        ...(owned.file === undefined ? {} : { file: owned.file }),
      }
    }
    if (owned.asks !== undefined)
      return { kind: "commands", folder: real, settings: owned.asks }
    return owned.failed === undefined
      ? { kind: "untrusted" }
      : { kind: "untrusted", failed: owned.failed }
  }
}
