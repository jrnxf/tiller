// The diff of one changed file (thread protocol spec 5.32), for the review
// screen.
//
// The path that a reader asks for is only compared as text with the list of
// changes. It reaches git and the file system after a match alone, so it is
// then a name that git gave. As in `change-files.ts`, git never compares a
// file on disk: a filter of the agent could run. The runner reads both sides
// and makes the hunks here. Nothing here throws, because an uncaught error
// of a changes read ends the runner.
import {
  type ChangesView,
  type FileDiff,
  type PlaceChanges,
  type PlaceFileList,
} from "@jrnxf/tiller/chat/protocol"
import { realpath } from "node:fs/promises"

import {
  attributes,
  automatic,
  binaryDiff,
  blobs,
  blobSizes,
  EMPTY,
  GITLINK,
  inspect,
  LIMIT,
  LINK,
  listCandidates,
  matchSteps,
  pause,
  stamp,
  workFile,
} from "./change-files"
import {
  bytesGit,
  CHANGES_LIMIT_MS,
  ChangesTimeout,
  comparedCommits,
  locate,
  readChanges,
  readFailure,
  refsOf,
  runnerRoots,
  wirePath,
} from "./changes"
import { plainName, renamedFrom } from "./renames"

/** The most rows and bytes of one diff. A longer one is cut. */
export const DIFF_ROWS = 20_000
export const DIFF_BYTES = 1024 * 1024

/** The unchanged lines around a change. */
const CONTEXT = 3

/** Room for the `@@` line of a hunk, which comes after its rows are known. */
const HEADER_BYTES = 64

/** The reads of a file that changes while the runner reads it. */
const TRIES = 3

/**
 * The reads at one time in the whole runner. The others wait: each read holds
 * both sides of a file in memory, and compares them on the one thread that
 * also serves every request.
 */
const READS = 2

let reading = 0
/** Each read that waits, the first one first. */
const waiting: (() => void)[] = []

/** Waits for a place among the reads. A dropped request leaves the queue. */
function takePlace(signal: AbortSignal | undefined): Promise<void> {
  signal?.throwIfAborted()
  if (reading < READS) {
    reading++
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const enter = () => {
      signal?.removeEventListener("abort", leave)
      resolve()
    }
    const leave = () => {
      waiting.splice(waiting.indexOf(enter), 1)
      reject(new ChangesTimeout())
    }
    waiting.push(enter)
    signal?.addEventListener("abort", leave, { once: true })
  })
}

/** Gives the place to the next read, or back. */
function leavePlace() {
  const next = waiting.shift()
  if (next === undefined) reading--
  else next()
}

/** A name is no pattern. An inherited setting of another kind fails git. */
const LITERAL = {
  GIT_LITERAL_PATHSPECS: "1",
  GIT_GLOB_PATHSPECS: "0",
  GIT_NOGLOB_PATHSPECS: "0",
  GIT_ICASE_PATHSPECS: "0",
}

export type FileDiffResult =
  | { kind: "diff"; diff: FileDiff }
  /** The list of the view does not hold the path. */
  | { kind: "gone" }
  | { kind: "failed"; reason: string }

/** The first lines of one side, at most as many as a diff can show. */
function firstLines(data: Buffer): string[] {
  const out: string[] = []
  for (let at = 0; at < data.length && out.length < DIFF_ROWS;) {
    const end = data.indexOf(10, at)
    const next = end === -1 ? data.length : end + 1
    out.push(data.toString("latin1", at, next))
    at = next
  }
  return out
}

/** How many changed lines stand before each kept line, and after the last. */
function gapsOf(kept: Uint8Array, common: number): number[] {
  const gaps = Array.from({ length: common + 1 }, () => 0)
  let at = 0
  for (const keep of kept) {
    if (keep) at++
    else gaps[at] = (gaps[at] ?? 0) + 1
  }
  return gaps
}

/**
 * Moves each group of changed lines as git does with no indent heuristic: a
 * group that can stand at more than one place joins the groups that it
 * meets, then stands beside a change of the other side, else at the last
 * place. The kept lines keep their text and their order.
 */
function slide(lines: string[], gaps: number[], other: number[]) {
  const last = gaps.length - 1
  /** The index of the first line of the group. */
  let at = 0
  for (let gap = 0; gap <= last; gap++) {
    let size = gaps[gap] ?? 0
    if (size > 0) {
      let was: number
      let beside: number
      do {
        was = size
        while (gap > 0 && lines[at - 1] === lines[at + size - 1]) {
          gaps[gap--] = 0
          const met = gaps[gap] ?? 0
          at -= met + 1
          size += met
          gaps[gap] = size
        }
        beside = (other[gap] ?? 0) > 0 ? gap : -1
        while (gap < last && lines[at] === lines[at + size]) {
          gaps[gap++] = 0
          at++
          size += gaps[gap] ?? 0
          gaps[gap] = size
          if ((other[gap] ?? 0) > 0) beside = gap
        }
      } while (size !== was)
      while (beside !== -1 && gap > beside) {
        gaps[gap--] = 0
        at--
        gaps[gap] = size
      }
    }
    at += size + 1
  }
}

/** `matchSteps` with a pause between two steps. */
async function matched(before: Buffer, after: Buffer, signal: AbortSignal) {
  const steps = matchSteps(before, after)
  let step = steps.next()
  while (!step.done) {
    await pause(signal)
    step = steps.next()
  }
  return step.value
}

/** The start and the count of one side in an `@@` line, as git writes them. */
function range(at: number, count: number): string {
  // With no line of this side, the number is that of the line before.
  if (count === 0) return `${at},0`
  return count === 1 ? String(at + 1) : `${at + 1},${count}`
}

/**
 * The hunks between two texts, or null past the limits of the list, and for
 * a diff that is cut before its first changed row. A text is one char for
 * each byte, so a line that is not UTF-8 compares by its bytes. A cut diff
 * stops at a whole row, and its last `@@` line counts only the rows that
 * show.
 */
async function hunksOf(
  before: Buffer,
  after: Buffer,
  signal: AbortSignal,
): Promise<{ bytes: Buffer; cut: boolean } | null> {
  if (before.equals(after)) return { bytes: EMPTY, cut: false }
  await pause(signal)
  // One side has no lines: the first rows say all that can show.
  const oneSide = before.length === 0 || after.length === 0
  const match = oneSide
    ? {
        old: firstLines(before),
        next: firstLines(after),
        oldKept: new Uint8Array(0),
        nextKept: new Uint8Array(0),
        common: 0,
      }
    : await matched(before, after, signal)
  if (match === null) return null
  await pause(signal)
  const { old, next, common } = match
  const removed = oneSide ? [old.length] : gapsOf(match.oldKept, common)
  const added = oneSide ? [next.length] : gapsOf(match.nextKept, common)
  slide(old, removed, added)
  slide(next, added, removed)
  await pause(signal)

  const parts: string[] = []
  let rows = 0
  let bytes = 0
  /** The next line of each side, and the next gap. */
  let a = 0
  let b = 0
  let gap = 0
  const changed = (at: number) => (removed[at] ?? 0) > 0 || (added[at] ?? 0) > 0

  for (;;) {
    let first = gap
    while (first <= common && !changed(first)) first++
    if (first > common) break
    // Each gap with no change is one kept line. Skip to the context.
    const start = Math.max(gap, first - CONTEXT)
    a += start - gap
    b += start - gap
    gap = start
    const from = { a, b }
    const body: string[] = []
    /** The hunk shows a changed row, not its context alone. */
    let shows = false
    rows++
    bytes += HEADER_BYTES
    const put = (mark: string, line: string) => {
      const ends = line.endsWith("\n")
      const row = ends
        ? mark + line
        : `${mark}${line}\n\\ No newline at end of file\n`
      const height = ends ? 1 : 2
      if (rows + height > DIFF_ROWS || bytes + row.length > DIFF_BYTES)
        return false
      rows += height
      bytes += row.length
      body.push(row)
      if (mark !== " ") shows = true
      return true
    }
    /** The gap after the last change of the hunk so far. */
    let end = first
    let full = false
    while (!full) {
      for (let n = removed[gap] ?? 0; n > 0 && !full; n--) {
        if (put("-", old[a] ?? "")) a++
        else full = true
      }
      for (let n = added[gap] ?? 0; n > 0 && !full; n--) {
        if (put("+", next[b] ?? "")) b++
        else full = true
      }
      if (full) break
      // Two changes with at most twice the context between share a hunk.
      if (gap === end) {
        let near = gap + 1
        const far = Math.min(common, gap + 2 * CONTEXT)
        while (near <= far && !changed(near)) near++
        if (near <= far) end = near
      }
      if (gap === common) {
        // The end of both files.
        gap++
        break
      }
      if (gap === end + CONTEXT) break
      if (!put(" ", next[b] ?? "")) {
        full = true
        break
      }
      a++
      b++
      gap++
    }
    if (shows) {
      parts.push(
        `@@ -${range(from.a, a - from.a)} +${range(from.b, b - from.b)} @@\n`,
        ...body,
      )
    }
    if (full && parts.length === 0) return null
    if (full) return { bytes: bytesOf(parts), cut: true }
  }
  return { bytes: bytesOf(parts), cut: false }
}

function bytesOf(parts: string[]): Buffer {
  return Buffer.from(parts.join(""), "latin1")
}

function keyOf(...parts: (string | Buffer | undefined)[]): string {
  const hash = new Bun.CryptoHasher("sha256")
  for (const part of parts) hash.update(part ?? "").update("\0")
  return hash.digest("hex").slice(0, 16)
}

/** The text that git shows for a submodule. */
function submodule(id: string | undefined): Buffer | undefined {
  return id === undefined ? undefined : Buffer.from(`Subproject commit ${id}\n`)
}

async function readDiff(
  folder: string,
  view: ChangesView,
  path: string,
  { files: rows, more }: PlaceFileList,
  signal: AbortSignal,
): Promise<FileDiff | null> {
  const place = await locate(folder, signal)
  if (place === null) return null
  const { top, gitDir } = place
  const base = view === "branch" ? (await refsOf(top, signal)).base : null
  const { from, mergeBase } = await comparedCommits(top, base, signal)
  if (view === "branch" && mergeBase === null) return null
  const git = bytesGit(top, signal, LITERAL)
  const { files, settings } = await listCandidates(
    top,
    gitDir,
    from,
    mergeBase,
    git,
    { rows: new Map() },
    signal,
    plainName(path) ? [path] : [],
  )
  const file = files.find((each) => wirePath(each.path).path === path)
  if (file === undefined) return null
  const attr = (await attributes(git, [file])).get(file.path)
  if (attr === undefined) throw new Error("Missing git attributes.")

  const old = view === "branch" ? file.base : file.head
  const { index } = file
  const said = { path, commit: mergeBase ?? from, head: from, cut: false }
  const noText = (
    state: "binary" | "too_large" | "unreadable",
    ...content: (string | Buffer | undefined)[]
  ): FileDiff => ({ ...said, state, key: keyOf(state, old?.id, ...content) })

  /** The diff against the deleted file that this new one came from. */
  const movedDiff = async (
    after: Buffer,
    mode: string,
  ): Promise<FileDiff | null> => {
    const shown = { top, gitDir, view, rows, more, from, mergeBase, git }
    const renamed = await renamedFrom(shown, path, signal)
    if (renamed === null) return null
    const { id, mode: was } = renamed.blob
    const before = (await blobs(git, new Set([id]))).get(id)
    if (before === undefined) return null
    const same = before.equals(after)
    const key = (...content: (string | Buffer)[]) =>
      keyOf("renamed", renamed.path, was, mode, ...content)
    // A file with a `-diff` attribute can pair by its lines.
    if (!same && binaryDiff(before, after, attr, settings))
      return {
        ...said,
        from: renamed.path,
        state: "binary",
        key: key(id, after),
      }
    const hunks = await hunksOf(before, after, signal)
    // Past a limit, the new file alone can still show its start.
    if (hunks === null) return null
    return {
      ...said,
      from: renamed.path,
      state: "text",
      diff: hunks.bytes.toString("utf8"),
      key: key(hunks.bytes, ...(hunks.cut || same ? [id, after] : [])),
      cut: hunks.cut,
    }
  }

  const ids = new Set<string>()
  for (const blob of [
    old,
    index?.useIndex || automatic(attr, settings) ? index : undefined,
  ]) {
    if (blob && blob.mode !== GITLINK) ids.add(blob.id)
  }
  const sizes = await blobSizes(git, ids)
  const large = [...sizes.values()].some((size) => size > LIMIT)
  const data = large ? new Map<string, Buffer>() : await blobs(git, ids)

  for (let tries = 1; ; tries++) {
    const info = index?.useIndex ? null : await inspect(top, file)
    if (info === "closed") return noText("unreadable")
    const seen = info === null ? index?.id : stamp(info)
    if (large || (info?.isFile() && info.size > LIMIT))
      return noText("too_large", seen)
    const work = await workFile(
      top,
      file,
      attr,
      info,
      true,
      sizes,
      data,
      settings,
      git,
      signal,
    )
    signal.throwIfAborted()
    if (work?.retry && tries < TRIES) continue
    const before =
      old?.mode === GITLINK ? submodule(old.id) : old ? data.get(old.id) : EMPTY
    const after =
      work?.mode === GITLINK ? submodule(work.id) : work ? work.bytes : EMPTY
    if (!before || !after) return noText("unreadable", seen)
    // A push still sends a commit that the work tree undoes, so the branch
    // view lists its file, with no line to show.
    const listed = file.other || (view === "branch" && file.committed)
    if (!listed && old?.mode === work?.mode && before.equals(after)) return null
    const link = old?.mode === GITLINK || work?.mode === GITLINK
    if (!old && work && work.mode !== LINK && !link && after.length > 0) {
      const moved = await movedDiff(after, work.mode)
      if (moved !== null) return moved
    }
    if (!link && binaryDiff(before, after, attr, settings))
      return noText("binary", after)
    const hunks = await hunksOf(before, after, signal)
    if (hunks === null) return noText("too_large", seen)
    return {
      ...said,
      state: "text",
      diff: hunks.bytes.toString("utf8"),
      key: keyOf(
        old?.mode,
        work?.mode,
        // Not the text: two bytes that are not UTF-8 can read the same.
        hunks.bytes,
        ...(hunks.cut ? [old?.id, after] : []),
      ),
      cut: hunks.cut,
    }
  }
}

/**
 * Reads the diff of `path` in a view of the changes of `folder`. `list` is
 * the list of the live watch, or null to read one now. The time limit starts
 * when the read gets its place in the queue. `signal` is that of the
 * request: a dropped one leaves the queue, and a read of it stops at its
 * next step. It never throws.
 */
export async function readFileDiff(
  folder: string,
  view: ChangesView,
  path: string,
  list: PlaceChanges | null,
  {
    limitMs = CHANGES_LIMIT_MS,
    signal: dropped,
  }: { limitMs?: number; signal?: AbortSignal | undefined } = {},
): Promise<FileDiffResult> {
  let placed = false
  try {
    await takePlace(dropped)
    placed = true
    const limit = AbortSignal.timeout(limitMs)
    const signal =
      dropped === undefined ? limit : AbortSignal.any([limit, dropped])
    const changes = list ?? (await readChanges(folder, { signal }))
    const listed = changes?.[view]
    if (!listed?.files.some((file) => file.path === path))
      return { kind: "gone" }
    const diff = await readDiff(folder, view, path, listed, signal)
    return diff === null ? { kind: "gone" } : { kind: "diff", diff }
  } catch (error) {
    const ended =
      error instanceof DOMException &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    const real = await realpath(folder).catch(() => folder)
    return {
      kind: "failed",
      reason: readFailure(
        ended ? new ChangesTimeout() : error,
        runnerRoots([folder, real]),
      ),
    }
  } finally {
    if (placed) leavePlace()
  }
}
