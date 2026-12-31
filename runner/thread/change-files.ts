// The change reader never asks Git to compare a file on disk. Even a raw
// diff-index can use a clean filter when the index timestamp is ambiguous.
import { PLACE_FILES_CAP, type PlaceFile } from "@jrnxf/tiller/chat/protocol"
// Bun 1.4 loads an undefined default from the package's ESM shim.
import sequences = require("@jest/diff-sequences")
import { constants, type Stats } from "node:fs"
import { lstat, open, readlink, stat } from "node:fs/promises"
import { join, resolve } from "node:path"
import { scheduler } from "node:timers/promises"

export type Git = (args: string[], input?: string | Buffer) => Promise<string>
export type Blob = { mode: string; id: string }
type Entry = Blob & { useIndex: boolean }
export type Candidate = {
  path: string
  index?: Entry
  head?: Blob
  base?: Blob
  staged: boolean
  committed: boolean
  other: boolean
}
type Count = { added: number; removed: number; binary?: true; uncounted?: true }
type Result = { head?: PlaceFile; branch?: PlaceFile }
type IndexEntry = {
  path: string
  full: Buffer
  index: Entry
  conflict: boolean
  mtime: number
  ctime: number
  ino: number
  size: number
}
export type FileMemo = {
  rows: Map<string, { key: string; result: Result }>
  index?: { key: string; entries: IndexEntry[] }
}

/** The most bytes of one side that the runner compares. */
export const LIMIT = 8 * 1024 * 1024
const BUDGET = 32 * 1024 * 1024
const UNCOUNTED = { added: 0, removed: 0, uncounted: true } as const
export const EMPTY = Buffer.alloc(0)
export const LINK = "120000"
export const GITLINK = "160000"

/** A name is no pattern. An inherited setting of another kind fails git. */
export const LITERAL = {
  GIT_LITERAL_PATHSPECS: "1",
  GIT_GLOB_PATHSPECS: "0",
  GIT_NOGLOB_PATHSPECS: "0",
  GIT_ICASE_PATHSPECS: "0",
}

// The old side of each change. An absent value is a new path. With
// --no-renames each record has exactly one NUL-terminated name.
function oldSides(raw: string) {
  const paths = new Map<string, Blob | undefined>()
  const parts = raw.split("\0")
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [mode, , id] = (parts[i] ?? "").slice(1).split(" ")
    const path = parts[i + 1]
    if (!mode || !id || !path) throw new Error("Invalid git diff record.")
    paths.set(path, mode === "000000" ? undefined : { mode, id })
  }
  return paths
}

function fullPath(top: string, path: string) {
  return Buffer.concat([Buffer.from(top + "/"), Buffer.from(path, "latin1")])
}

function validPath(path: string) {
  if (
    path
      .split("/")
      .some(
        (part) =>
          part === "" ||
          part === "." ||
          part === ".." ||
          part.toLowerCase() === ".git",
      )
  ) {
    throw new Error("Invalid path in the git index.")
  }
}

function fileMode(
  info: Stats,
  indexed: Blob | undefined,
  filemode: boolean,
  symlinks: boolean,
) {
  if (
    info.isSymbolicLink() ||
    (!symlinks && indexed?.mode === LINK && info.isFile())
  )
    return LINK
  if (info.isDirectory() && indexed?.mode === GITLINK) return GITLINK
  if (!filemode) return indexed?.mode === "100755" ? "100755" : "100644"
  return (info.mode & 0o100) !== 0 ? "100755" : "100644"
}

// --debug has no stable format. Anchor at the end of the NUL-terminated
// name and reject an unfamiliar record instead of quietly losing paths.
const INDEX_ENTRY =
  /([A-Za-z]) (\d{6}) ([0-9a-f]+) ([0-3])\t([^\0]+)\0  ctime: (\d+):(\d+)\n  mtime: (\d+):(\d+)\n  dev: \d+\tino: (\d+)\n  uid: \d+\tgid: \d+\n  size: (\d+)\tflags: [0-9a-f]+\n/y

function flag(value: string | undefined, fallback: boolean) {
  return value === undefined ? fallback : !/^(?:false|off|no|0|)$/i.test(value)
}

/** The index of a work tree. */
export function indexPath(top: string, gitDir: string) {
  return resolve(top, process.env.GIT_INDEX_FILE ?? join(gitDir, "index"))
}

async function readIndex(
  top: string,
  gitDir: string,
  git: Git,
  memo: FileMemo,
  signal: AbortSignal,
  only: readonly string[],
) {
  // A concurrent replacement must never give an old listing a newer
  // cutoff. Only reuse a snapshot outside the timestamp grain of a write.
  const path = indexPath(top, gitDir)
  const info = await stat(path, { bigint: true }).catch(() => null)
  const indexTime = info
    ? Number(info.mtimeNs / 1_000_000n) +
      Number(info.mtimeNs % 1_000_000n) / 1e6
    : 0
  const key =
    info && Number(info.ctimeMs) < Date.now() - 1000
      ? JSON.stringify([
          top,
          path,
          String(info.dev),
          String(info.ino),
          String(info.size),
          String(info.mtimeNs),
          String(info.ctimeNs),
        ])
      : null
  if (memo.index?.key === key) return { indexTime, entries: memo.index.entries }
  const listed = await git([
    "ls-files",
    "--stage",
    "--debug",
    "-v",
    "-z",
    ...only,
  ])
  const entries: IndexEntry[] = []
  const entry = new RegExp(INDEX_ENTRY)
  let n = 0
  while (entry.lastIndex < listed.length) {
    if (++n % 512 === 0) {
      await scheduler.yield()
      signal.throwIfAborted()
    }
    const match = entry.exec(listed)
    if (match === null) throw new Error("Unknown git ls-files record.")
    const [
      ,
      tag = "",
      mode = "",
      id = "",
      stage,
      path = "",
      cs,
      cn,
      ms,
      mn,
      ino,
      size,
    ] = match
    validPath(path)
    const skip = tag.toUpperCase() === "S" || tag === tag.toLowerCase()
    const index = { mode, id, useIndex: skip }
    entries.push({
      path,
      full: fullPath(top, path),
      index,
      conflict: stage !== "0",
      mtime: Number(ms) * 1000 + Number(mn) / 1e6,
      ctime: Number(cs) * 1000 + Number(cn) / 1e6,
      ino: Number(ino),
      size: Number(size),
    })
  }
  memo.index = key ? { key, entries } : undefined
  return { indexTime, entries }
}

async function candidates(
  indexTime: number,
  entries: IndexEntry[],
  staged: ReturnType<typeof oldSides>,
  committed: ReturnType<typeof oldSides>,
  others: string,
  settings: Map<string, string>,
  signal: AbortSignal,
) {
  const other = new Set(
    others.split("\0").filter((path) => path && !path.endsWith("/")),
  )
  const paths = new Map<string, Candidate>()
  const filemode = flag(settings.get("core.filemode"), true)
  const symlinks = flag(settings.get("core.symlinks"), true)
  const trust = flag(settings.get("core.trustctime"), true)
  function add(path: string, index?: Entry) {
    const head = staged.has(path) ? staged.get(path) : index
    paths.set(path, {
      path,
      index,
      head,
      base: committed.has(path) ? committed.get(path) : head,
      staged: staged.has(path),
      committed: committed.has(path),
      other: other.has(path),
    })
  }
  async function check({
    path,
    full,
    index,
    conflict,
    mtime,
    ctime,
    ino,
    size,
  }: IndexEntry) {
    const changed = staged.has(path) || committed.has(path)
    if (conflict || index.mode === GITLINK || (index.useIndex && changed)) {
      add(path, index)
      return
    }
    if (index.useIndex) return
    // Compare at the precision Git recorded. With no ctime check, also
    // recheck edits in the second of the index write.
    if (
      mtime < indexTime &&
      (trust || Math.floor(mtime / 1000) < Math.floor(indexTime / 1000))
    ) {
      try {
        const info = await lstat(full)
        if (
          (info.isFile() || info.isSymbolicLink()) &&
          info.size === size &&
          info.ino >>> 0 === ino &&
          info.mtimeMs === mtime &&
          (!trust || info.ctimeMs === ctime) &&
          fileMode(info, index, filemode, symlinks) === index.mode
        ) {
          if (changed) add(path, { ...index, useIndex: true })
          return
        }
      } catch {
        // Missing and inaccessible files are resolved below.
      }
    }
    add(path, index)
  }
  // Bound the file-system queue and let other runner work proceed.
  for (let i = 0; i < entries.length; i += 512) {
    signal.throwIfAborted()
    await Promise.all(entries.slice(i, i + 512).map(check))
  }
  for (const path of [...staged.keys(), ...committed.keys(), ...other]) {
    if (paths.has(path)) continue
    validPath(path)
    add(path)
  }
  return [...paths.values()].toSorted((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )
}

// Git falls back to the legacy crlf attribute when text is unspecified.
function textAction(value: string | undefined) {
  if (value === "input") return "set"
  if (value === "set" || value === "unset" || value === "auto") return value
  return undefined
}

export type Attributes = {
  text: string
  eol: string
  diff: string
  filter: string
}
export async function attributes(git: Git, files: Candidate[]) {
  const attrs = new Map<string, Attributes>()
  if (files.length === 0) return attrs
  const input = Buffer.from(
    files.map((file) => file.path + "\0").join(""),
    "latin1",
  )
  const fields = (
    await git(
      ["check-attr", "-z", "--stdin", "text", "eol", "diff", "filter", "crlf"],
      input,
    )
  ).split("\0")
  for (let i = 0; i + 14 < fields.length; i += 15) {
    attrs.set(fields[i] ?? "", {
      text:
        textAction(fields[i + 2]) ??
        textAction(fields[i + 14]) ??
        "unspecified",
      eol: fields[i + 5] ?? "",
      diff: fields[i + 8] ?? "",
      filter: fields[i + 11] ?? "",
    })
  }
  return attrs
}

// Ask sizes first. A missing object in a partial clone fails the read
// without a fetch. No gitlink is a blob in the parent object store.
export async function blobSizes(git: Git, ids: Set<string>) {
  const sizes = new Map<string, number>()
  if (ids.size === 0) return sizes
  const list = await git(
    ["cat-file", "--batch-check"],
    [...ids].join("\n") + "\n",
  )
  for (const line of list.trimEnd().split("\n")) {
    const [id, type, length] = line.split(" ")
    if (
      !id ||
      type !== "blob" ||
      !ids.has(id) ||
      !Number.isSafeInteger(Number(length))
    )
      throw new Error("Git could not read a local blob.")
    sizes.set(id, Number(length))
  }
  return sizes
}

export async function blobs(git: Git, ids: Set<string>) {
  const data = new Map<string, Buffer>()
  if (ids.size === 0) return data
  const wanted = [...ids]
  const raw = await git(["cat-file", "--batch"], wanted.join("\n") + "\n")
  let at = 0
  for (const id of wanted) {
    const end = raw.indexOf("\n", at)
    const [name, type, length] = raw.slice(at, end).split(" ")
    const next = end + 1 + Number(length)
    if (name !== id || type !== "blob" || end < 0 || raw[next] !== "\n")
      throw new Error("Git could not read a local blob.")
    data.set(id, Buffer.from(raw.slice(end + 1, next), "latin1"))
    at = next + 1
  }
  return data
}

export function stamp(info: Stats) {
  return [
    info.dev,
    info.ino,
    info.mode,
    info.size,
    info.mtimeMs,
    info.ctimeMs,
  ].join(":")
}

// Never read through a link in a parent folder. On Darwin O_NOFOLLOW_ANY
// rejects every link component. Linux names the open file by descriptor.
// Check identity and timestamps again after the bounded read.
async function contents(
  path: Buffer,
  info: Stats,
  signal: AbortSignal,
  hash?: Bun.CryptoHasher,
) {
  if (info.isSymbolicLink()) {
    const target = await readlink(path, { encoding: "buffer" })
    if (stamp(await lstat(path)) !== stamp(info)) return
    return target
  }
  if (!info.isFile()) return
  const noFollow =
    process.platform === "darwin" ? 0x20000000 : constants.O_NOFOLLOW
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | noFollow,
  )
  try {
    if (stamp(await handle.stat()) !== stamp(info)) return
    if (process.platform === "linux") {
      const actual = await readlink(`/proc/self/fd/${handle.fd}`, {
        encoding: "buffer",
      })
      if (!actual.equals(path)) return
    }
    const bytes = Buffer.allocUnsafe(
      hash ? Math.min(info.size, 128 * 1024) : info.size,
    )
    let at = 0
    while (at < info.size) {
      signal.throwIfAborted()
      const offset = hash ? 0 : at
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        Math.min(bytes.length, info.size - at),
        at,
      )
      if (!bytesRead) return
      hash?.update(bytes.subarray(0, bytesRead))
      at += bytesRead
    }
    if (
      stamp(await handle.stat()) === stamp(info) &&
      stamp(await lstat(path)) === stamp(info)
    )
      return hash ? hash.digest() : bytes
    return undefined
  } finally {
    await handle.close()
  }
}

function binary(bytes: Buffer) {
  return bytes.subarray(0, 8000).includes(0)
}

export function automatic(attr: Attributes, settings: Map<string, string>) {
  return (
    attr.text === "auto" ||
    (attr.text === "unspecified" &&
      !["lf", "crlf"].includes(attr.eol) &&
      flag(settings.get("core.autocrlf"), false))
  )
}

// Git's convert.c has a stricter binary check for automatic CRLF
// conversion than the NUL check used to mark a diff as binary.
function autoBinary(bytes: Buffer) {
  let printable = 0
  let controls = 0
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i] ?? 0
    if (c === 0 || (c === 13 && bytes[i + 1] !== 10)) return true
    if (c === 13 || c === 10) continue
    if (c === 127 || (c < 32 && c !== 8 && c !== 9 && c !== 12 && c !== 27))
      controls++
    else printable++
  }
  if (bytes.at(-1) === 26) controls--
  return controls > printable >>> 7
}

function normalize(
  bytes: Buffer,
  attr: Attributes,
  index: Buffer | undefined,
  settings: Map<string, string>,
) {
  if (attr.text === "unset" || !bytes.includes("\r\n")) return bytes
  if (automatic(attr, settings)) {
    if (index?.includes("\r\n") || autoBinary(bytes)) return bytes
  } else if (attr.text !== "set" && !["lf", "crlf"].includes(attr.eol))
    return bytes
  return Buffer.from(
    bytes.toString("latin1").replaceAll("\r\n", "\n"),
    "latin1",
  )
}

function lines(data: Buffer) {
  let n = data.length > 0 && data.at(-1) !== 10 ? 1 : 0
  for (let i = data.indexOf(10); i !== -1; i = data.indexOf(10, i + 1)) n++
  return n
}

const tokens = (data: Buffer) =>
  data.toString("latin1").match(/[^\n]*\n|[^\n]+$/g) ?? []

/** Whether git shows a file as binary, by its attribute or its bytes. */
export function binaryDiff(
  before: Buffer,
  after: Buffer,
  attr: Attributes,
  settings: Map<string, string>,
) {
  return (
    attr.diff === "unset" ||
    (attr.diff !== "set" &&
      flag(
        settings.get("diff." + attr.diff + ".binary"),
        binary(before) || binary(after),
      ))
  )
}

/** A file over this size takes a few ms to compare, so the list pauses first. */
const PAUSE_SIZE = 256 * 1024

let lastTurn = Promise.resolve()

/**
 * Lets the runner serve its other requests before a heavy step. Two reads
 * never get the same turn of the event loop.
 */
export async function pause(signal: AbortSignal) {
  lastTurn = lastTurn.then(
    () => new Promise<void>((resolve) => setImmediate(resolve)),
  )
  await lastTurn
  signal.throwIfAborted()
}

/**
 * The lines of both sides, with the ones that a shortest edit script keeps.
 * The nth kept old line is the nth kept new line. Null past a limit. It
 * yields between its heavy steps, so a caller can let the runner answer
 * another request there.
 */
export function* matchSteps(before: Buffer, after: Buffer) {
  // A file of just newlines can otherwise allocate millions of tokens.
  // Keep the newline on its line, including the distinction at EOF.
  if (lines(before) + lines(after) > 400_000) return null
  // A line present on just one side cannot be part of a common
  // subsequence. Drop it before the quadratic search, but count it.
  const ids = new Map<string, number>()
  const old = tokens(before)
  const oldIds = old.map((line) => {
    const id = ids.get(line) ?? ids.size
    if (id === ids.size) ids.set(line, id)
    return id
  })
  const seen = new Uint8Array(ids.size)
  yield
  const next = tokens(after)
  const b: number[] = []
  const bAt: number[] = []
  for (const [at, line] of next.entries()) {
    const id = ids.get(line)
    if (id === undefined) continue
    seen[id] = 1
    b.push(id)
    bAt.push(at)
  }
  const a: number[] = []
  const aAt: number[] = []
  for (const [at, id] of oldIds.entries()) {
    if (!seen[id]) continue
    a.push(id)
    aAt.push(at)
  }
  const oldKept = new Uint8Array(old.length)
  const nextKept = new Uint8Array(next.length)
  let common = 0
  yield
  let left = 2_000_000
  const limit = new Error("Too many line comparisons.")
  try {
    sequences.default(
      a.length,
      b.length,
      (i, j) => {
        if (--left < 0) throw limit
        return a[i] === b[j]
      },
      (length, i, j) => {
        common += length
        for (let n = 0; n < length; n++) {
          oldKept[aAt[i + n] ?? 0] = 1
          nextKept[bAt[j + n] ?? 0] = 1
        }
      },
    )
  } catch (error) {
    if (error === limit) return null
    throw error
  }
  return { old, next, oldKept, nextKept, common }
}

/** `matchSteps` with no stop. */
function matchLines(before: Buffer, after: Buffer) {
  const steps = matchSteps(before, after)
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

function count(
  before: Buffer,
  after: Buffer,
  attr: Attributes,
  settings: Map<string, string>,
): Count {
  if (binaryDiff(before, after, attr, settings))
    return { added: 0, removed: 0, binary: true }
  if (before.length === 0 || after.length === 0)
    return { added: lines(after), removed: lines(before) }
  if (before.equals(after)) return { added: 0, removed: 0 }
  const match = matchLines(before, after)
  if (match === null) return UNCOUNTED
  return {
    added: match.next.length - match.common,
    removed: match.old.length - match.common,
  }
}

type Work = {
  mode: string
  bytes?: Buffer
  id?: string
  retry?: boolean
} | null

function compare(
  file: Candidate,
  old: Blob | undefined,
  work: Work,
  data: Map<string, Buffer>,
  attr: Attributes,
  settings: Map<string, string>,
): PlaceFile | undefined {
  const { path } = file
  if (!old && !work) return
  const marks: PlaceFile = {
    path,
    ...UNCOUNTED,
    ...(!old ? { new: true } : {}),
    ...(!work ? { deleted: true } : {}),
  }
  if (old?.mode === GITLINK || work?.mode === GITLINK) {
    if ((old && old.mode !== GITLINK) || (work && work.mode !== GITLINK))
      return marks
    if (old?.id === work?.id) return
    return {
      path,
      added: work ? 1 : 0,
      removed: old ? 1 : 0,
      ...(!old ? { new: true } : {}),
      ...(!work ? { deleted: true } : {}),
    }
  }
  if (old && old.id === work?.id && old.mode === work.mode && !file.other)
    return
  const before = old ? data.get(old.id) : EMPTY
  const after = work ? work.bytes : EMPTY
  if (!before || !after) return marks
  if (old?.mode === work?.mode && before.equals(after) && !file.other) return
  const counts = count(before, after, attr, settings)
  return {
    path,
    ...counts,
    ...(!old ? { new: true } : {}),
    ...(!work ? { deleted: true } : {}),
  }
}

function results(
  file: Candidate,
  work: Work,
  data: Map<string, Buffer>,
  attr: Attributes,
  settings: Map<string, string>,
): Result {
  const head = compare(file, file.head, work, data, attr, settings)
  // Even if the work tree undoes a commit, a push would still send it.
  const branch = file.committed
    ? (compare(file, file.base, work, data, attr, settings) ?? {
        path: file.path,
        ...UNCOUNTED,
      })
    : head
  return { head, branch }
}

function closed(file: Candidate): Result {
  const row: PlaceFile = {
    path: file.path,
    ...UNCOUNTED,
    unsearchable: true,
    ...(file.staged && !file.index ? { stagedRemoval: true } : {}),
  }
  return {
    head: file.staged ? row : undefined,
    branch: file.committed || file.staged ? row : undefined,
  }
}

export async function inspect(top: string, file: Candidate) {
  const path = fullPath(top, file.path)
  try {
    for (
      let i = file.path.indexOf("/");
      i !== -1;
      i = file.path.indexOf("/", i + 1)
    ) {
      if (!(await lstat(fullPath(top, file.path.slice(0, i)))).isDirectory())
        return null
    }
    const info = await lstat(path)
    if (info.isDirectory() && file.index?.mode !== GITLINK) return null
    // A cached removal that is still ignored remains a deletion.
    if (!file.index && !file.other) return null
    return info
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null
      if (error.code === "EACCES" || error.code === "EPERM") return "closed"
    }
    throw error
  }
}

async function submodule(
  top: string,
  file: Candidate,
  git: Git,
  signal: AbortSignal,
) {
  const name = Buffer.from(file.path, "latin1").toString("utf8")
  const dir = join(top, name, ".git")
  // An uninitialized submodule has only its index entry. Do not descend
  // into its work tree, even to check whether it is dirty.
  if (
    !Buffer.from(name).equals(Buffer.from(file.path, "latin1")) ||
    !(await lstat(dir).catch(() => null))
  )
    return file.index?.id
  try {
    return (
      await git(["--git-dir=" + dir, "rev-parse", "--verify", "HEAD^{commit}"])
    ).trim()
  } catch {
    // An unborn or incomplete checkout has no usable HEAD. Keep the
    // staged gitlink and never forward a diagnostic with the git dir.
    signal.throwIfAborted()
    return file.index?.id
  }
}

export async function workFile(
  top: string,
  file: Candidate,
  attr: Attributes,
  info: Stats | null,
  read: boolean,
  sizes: Map<string, number>,
  data: Map<string, Buffer>,
  settings: Map<string, string>,
  git: Git,
  signal: AbortSignal,
): Promise<Work> {
  const { path, index } = file

  if (index?.useIndex) return { ...index, bytes: data.get(index.id) }
  if (!info) return null
  const mode = fileMode(
    info,
    index,
    flag(settings.get("core.filemode"), true),
    flag(settings.get("core.symlinks"), true),
  )
  if (mode === GITLINK)
    return { mode, id: await submodule(top, file, git, signal) }

  // Equality is independent of the line-count budget. Hash a possible
  // match in chunks, without allocating an oversized work-tree file.
  if (!read && !info.isSymbolicLink()) {
    const old = [file.head, file.base].find(
      (blob) => blob && sizes.get(blob.id) === info.size,
    )
    if (!old || !info.isFile()) return { mode }
    const hash = new Bun.CryptoHasher(old.id.length === 64 ? "sha256" : "sha1")
    hash.update("blob " + info.size + "\0")
    const digest = await contents(
      fullPath(top, path),
      info,
      signal,
      hash,
    ).catch(() => undefined)
    return { mode, id: digest?.toString("hex"), retry: !digest }
  }
  let bytes = await contents(fullPath(top, path), info, signal).catch(
    () => undefined,
  )
  if (bytes && mode !== LINK) {
    const cached = index ? data.get(index.id) : undefined
    if (index && !cached && automatic(attr, settings) && bytes.includes("\r\n"))
      bytes = undefined
    else bytes = normalize(bytes, attr, cached, settings)
  }
  return { mode, bytes, retry: !bytes }
}

async function readFiles(
  top: string,
  files: Candidate[],
  attrs: Map<string, Attributes>,
  settings: Map<string, string>,
  memo: FileMemo,
  git: Git,
  signal: AbortSignal,
) {
  const rows = new Map<string, Result>()
  const ids = new Set<string>()
  const queue: {
    file: Candidate
    attr: Attributes
    info: Stats | null
    key: string
    old: string[]
    plan: "count" | "large" | "later"
  }[] = []
  let budget = BUDGET
  const config = [
    settings.get("core.autocrlf"),
    settings.get("core.filemode"),
    settings.get("core.symlinks"),
  ]
  async function prepare(file: Candidate) {
    signal.throwIfAborted()
    const { index, path } = file
    const attr = attrs.get(path)
    if (!attr) throw new Error("Missing git attributes.")
    const info = index?.useIndex ? null : await inspect(top, file)
    if (info === "closed") {
      rows.set(path, closed(file))
      return
    }
    const key = JSON.stringify([
      file,
      attr,
      config,
      settings.get("diff." + attr.diff + ".binary"),
      info && stamp(info),
    ])
    const known = memo.rows.get(path)
    if (known?.key === key && index?.mode !== GITLINK) {
      rows.set(path, known.result)
      return
    }
    const old = new Set<string>()
    for (const blob of [
      file.head,
      file.base,
      index?.useIndex || automatic(attr, settings) ? index : undefined,
    ]) {
      if (blob && blob.mode !== GITLINK) {
        ids.add(blob.id)
        old.add(blob.id)
      }
    }
    queue.push({
      file,
      attr,
      info,
      key,
      old: [...old],
      plan: "large",
    })
  }

  for (let i = 0; i < files.length; i += 128) {
    await Promise.all(files.slice(i, i + 128).map(prepare))
  }

  // Reserve both sides together. Reserving all work-tree files first
  // could leave no room for even the first old blob, on every retry.
  const sizes = await blobSizes(git, ids)
  const wanted = new Set<string>()
  queue.sort((a, b) => (a.info?.size ?? 0) - (b.info?.size ?? 0))
  for (const task of queue) {
    const size = task.info?.size ?? 0
    if (size > LIMIT) continue
    const needed = task.old.filter(
      (id) => !wanted.has(id) && (sizes.get(id) ?? Infinity) <= LIMIT,
    )
    const cost = needed.reduce(
      (total, id) => total + (sizes.get(id) ?? 0),
      size,
    )
    if (cost > budget) {
      task.plan = "later"
      continue
    }
    budget -= cost
    task.plan = "count"
    for (const id of needed) wanted.add(id)
  }
  const data = await blobs(git, wanted)
  const pending = queue.values()
  async function worker() {
    for (const { file, attr, info, key, plan } of pending) {
      signal.throwIfAborted()
      const { path } = file
      const work = await workFile(
        top,
        file,
        attr,
        info,
        plan === "count",
        sizes,
        data,
        settings,
        git,
        signal,
      )
      signal.throwIfAborted()
      if (plan === "count" && (info?.size ?? 0) > PAUSE_SIZE)
        await pause(signal)
      const result = results(file, work, data, attr, settings)
      rows.set(path, result)
      // Save each completed comparison before the next deadline. Retry
      // deferred counts and files that changed or failed during the read.
      const uncounted = result.head?.uncounted || result.branch?.uncounted
      if (work?.retry || (uncounted && plan === "later")) continue
      memo.rows.set(path, { key, result })
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  for (const path of memo.rows.keys()) {
    if (!rows.has(path)) memo.rows.delete(path)
  }
  return rows
}

const RAW = [
  "--raw",
  "--no-abbrev",
  "--no-renames",
  "--no-ext-diff",
  "--no-textconv",
  "--ignore-submodules=dirty",
  "-z",
]

function parseConfig(config: string) {
  const settings = new Map<string, string>()
  for (const entry of config.split("\0")) {
    if (!entry) continue
    const at = entry.indexOf("\n")
    if (at < 0) settings.set(entry, "true")
    else settings.set(entry.slice(0, at), entry.slice(at + 1))
  }

  return settings
}

// Only the commit button needs to know whether a shown path has a clean
// command. Ask about those exact driver names after the comparison. A
// name that cannot go in an argument keeps the button disabled.
async function filteredPaths(
  head: PlaceFile[],
  attrs: Map<string, Attributes>,
  git: Git,
) {
  const paths = new Map<string, string>()
  const patterns = new Set<string>()
  for (const { path } of head.slice(0, PLACE_FILES_CAP)) {
    const name = attrs.get(path)?.filter
    if (name === undefined || name === "unspecified" || name === "unset")
      continue
    const text = Buffer.from(name, "latin1").toString("utf8")
    if (name === "set" || name.length > 256 || text.includes("\uFFFD")) {
      paths.set(path, "set")
      continue
    }
    paths.set(path, name)
    // git config takes a POSIX extended regular expression.
    const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    patterns.add("filter\\." + escaped + "\\.")
  }
  const commands =
    patterns.size === 0
      ? new Map<string, string>()
      : parseConfig(
          await git([
            "config",
            "--null",
            "--get-regexp",
            "^(" + [...patterns].join("|") + ")(clean|process)$",
          ]),
        )
  const filtered: string[] = []
  for (const [path, name] of paths) {
    if (
      name === "set" ||
      commands.get("filter." + name + ".clean") ||
      commands.get("filter." + name + ".process")
    )
      filtered.push(path)
  }
  return filtered
}

/**
 * Each path that can have a change, and the settings that a comparison
 * needs. With `only`, git lists those paths alone. The caller then runs git
 * with literal pathspecs.
 */
export async function listCandidates(
  top: string,
  gitDir: string,
  from: string,
  base: string | null,
  git: Git,
  memo: FileMemo,
  signal: AbortSignal,
  only: readonly string[] = [],
) {
  const [{ indexTime, entries }, staged, committed, other, config] =
    await Promise.all([
      readIndex(
        top,
        gitDir,
        git,
        memo,
        signal,
        only.length > 0 ? ["--", ...only] : [],
      ),
      git(["diff-index", "--cached", ...RAW, from, "--", ...only]),
      base && base !== from
        ? git([
            "diff-tree",
            "-r",
            "--no-commit-id",
            ...RAW,
            base,
            from,
            "--",
            ...only,
          ])
        : "",
      git(["ls-files", "--others", "--exclude-standard", "-z", "--", ...only]),
      git([
        "config",
        "--null",
        "--get-regexp",
        String.raw`^(core\.(filemode|autocrlf|trustctime|symlinks)|diff\..*\.binary)$`,
      ]),
    ])
  const settings = parseConfig(config)
  const files = await candidates(
    indexTime,
    entries,
    oldSides(staged),
    oldSides(committed),
    other,
    settings,
    signal,
  )
  return { files, settings }
}

export async function changedFiles(
  top: string,
  gitDir: string,
  from: string,
  base: string | null,
  git: Git,
  memo: FileMemo,
  signal: AbortSignal,
) {
  const { files, settings } = await listCandidates(
    top,
    gitDir,
    from,
    base,
    git,
    memo,
    signal,
  )
  // A genuinely new file always gets a row. Beyond the first cap of
  // those, only the total matters. A tracked candidate can still turn
  // out to be clean, so resolve every one before capping either view.
  let fresh = 0
  const shown = files.filter(
    (file) =>
      !file.other ||
      file.staged ||
      file.committed ||
      ++fresh <= PLACE_FILES_CAP,
  )
  const attrs = await attributes(git, shown)
  const rows = await readFiles(top, shown, attrs, settings, memo, git, signal)
  const head: PlaceFile[] = []
  const branch: PlaceFile[] = []
  for (const { path } of files) {
    const row = rows.get(path)
    if (!row) {
      const extra = { path, ...UNCOUNTED, new: true as const }
      head.push(extra)
      if (base) branch.push({ ...extra, uncommitted: true })
      continue
    }
    if (row.head) head.push(row.head)
    if (base && row.branch)
      branch.push(row.head ? { ...row.branch, uncommitted: true } : row.branch)
  }
  const filtered = await filteredPaths(head, attrs, git)
  return { head, branch, filtered }
}
