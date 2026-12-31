// Which deleted file a new file came from (thread protocol spec 5.32). The
// list of changes has no rename mark, so a moved file is one deleted row and
// one new row. The diff of the new row then names the old one.
//
// The pairs are made for the whole view, not for the file that is asked, so
// each file gets the same answer whichever comes first:
//
// 1. Files with equal content, by the id that git gives a blob. Their old
//    side is not read.
// 2. Then files with at least 50% equal lines, as the default of git, the
//    most equal first. A line with no letter and no digit does not count:
//    two small files share `}` and empty lines, and git weighs by bytes.
//
// Equal scores go by the longest equal end of the two paths, so a folder
// that moves keeps its files apart, then by the old path and the new one.
//
// No pair is made of an empty file, a link or a submodule. A binary file
// pairs by equal content alone. A new file pairs when the list has its row. A
// deleted file pairs when it has a row, or when the list is cut and hides its
// row. That is at most 200 files on each side, and the sizes below bound what
// is read. A pair table holds until
// a file of it, the index or a commit changes. One table is made at a time.
//
// The list of changes names the pairs too, with the counts of their diffs. So
// a review shows a moved file as one row before any diff comes. That read
// waits a short time only, and a list with no pair is still a good list.
import {
  type ChangesView,
  PLACE_FILES_CAP,
  type PlaceFile,
} from "@jrnxf/tiller/chat/protocol"
import { stat } from "node:fs/promises"

import {
  attributes,
  type Attributes,
  automatic,
  binaryDiff,
  type Blob,
  blobs,
  blobSizes,
  type Candidate,
  type Git,
  indexPath,
  inspect,
  LIMIT,
  LINK,
  listCandidates,
  matchSteps,
  pause,
  stamp,
  workFile,
} from "./change-files"
import { wirePath } from "./changes"

/** The most bytes of a file whose lines are compared. */
const LINES_SIZE = 1024 * 1024
/** The most bytes of all those files, on each side. The small ones first. */
const LINES_BUDGET = 16 * 1024 * 1024
/** The most bytes of the larger new files, which pair by equal content. */
const EQUAL_BUDGET = 32 * 1024 * 1024

/** The old blobs that one git call reads. */
const BLOBS_AT_ONCE = 2 * 1024 * 1024

/** The most files past the end of the list that are looked for on the disk. */
const HIDDEN_LOOKS = 2_000

/** The time for a table. A read that passes it shows the two files. */
const PAIRS_LIMIT_MS = 1_000

/** The longest list of names in the arguments of git. */
const NAMES_BYTES = 64 * 1024

/**
 * The time that a list of changes waits for the pairs of a view. The lines
 * that were read stay, so the next read goes on from there.
 */
const LIST_LIMIT_MS = 250

/** The tables that stay: each read of a list with a moved file uses its own. */
const TABLES = 16
/**
 * The most bytes of the lines and the scores of all tables. One table has at
 * most 2 bytes of lines for each byte that it reads, and one of normal code
 * has about 3 MB.
 */
const TABLES_BYTES = 64 * 1024 * 1024
/** About what one score holds in memory: a list of two numbers. */
const SCORE_BYTES = 48

/** Where a renamed file was. */
export type Renamed = {
  /** The old path, as the list writes it. */
  path: string
  blob: Blob
}

/** The counted lines of a file, as sorted hashes. Null: compare no lines. */
type Lines = Uint32Array | null

type Gone = { path: string; file: Candidate; blob: Blob }
type Fresh = { path: string; file: Candidate; attr: Attributes }
/** A new file on the disk now. */
type Came = Fresh & {
  info: NonNullable<Exclude<Awaited<ReturnType<typeof inspect>>, "closed">>
}
/** `id` is the blob id of the new content. */
type Pair = Renamed & { next: Came; id: string }
type Moved = NonNullable<PlaceFile["moved"]>
type Listed = {
  key: string
  gone: Gone[]
  fresh: Fresh[]
  settings: Map<string, string>
}
/** Null: too many lines to compare. The diff then shows two files. */
type Count = { added: number; removed: number } | null
type Table = {
  listed?: Listed
  key?: string
  pairs: Map<string, Pair>
  /** The line counts of a pair, by its two ids and its path. */
  counts: Map<string, Count>
  /** The last pairs of a list. A read that fails or is late gives them again. */
  moved: Map<string, Moved>
  /** By blob id. */
  old: Map<string, Lines>
  /** By path and stamp. */
  next: Map<string, { id: string; lines: Lines }>
  /**
   * The equal lines of the new files, by path and stamp: each old file with
   * enough of them, as its place in the sorted old files, and the score. They
   * hold for the old files of `scored`.
   */
  scored: string
  scores: Map<string, [at: number, score: number][]>
}

const tables = new Map<string, Table>()

/** How many threads watch a work tree, by its top folder. */
const watched = new Map<string, number>()

/**
 * Says that a thread watches a work tree. Call what it gives when the thread
 * closes: the last one takes the tables of the tree with it.
 */
export function holdTables(top: string): () => void {
  watched.set(top, (watched.get(top) ?? 0) + 1)
  let holds = true
  return () => {
    if (!holds) return
    holds = false
    const left = (watched.get(top) ?? 1) - 1
    if (left > 0) {
      watched.set(top, left)
      return
    }
    watched.delete(top)
    for (const key of tables.keys())
      if (key.startsWith(`${top}\0`)) tables.delete(key)
  }
}

/** The bytes of the lines and the scores in a table. */
function bytesOfTable({ old, next, scores }: Table): number {
  let bytes = 0
  for (const lines of old.values()) bytes += lines?.byteLength ?? 0
  for (const { lines } of next.values()) bytes += lines?.byteLength ?? 0
  for (const found of scores.values()) bytes += found.length * SCORE_BYTES
  return bytes
}

/**
 * Drops the oldest tables while there are too many. While there are too many
 * lines, drops the lines and the scores of the oldest ones. The pairs that a
 * table found are small and stay, so the list still names them.
 */
function dropTables() {
  const sizes = [...tables].map(([key, table]) => ({
    key,
    table,
    bytes: bytesOfTable(table),
  }))
  const last = sizes.at(-1)?.key
  let count = sizes.length
  let bytes = sizes.reduce((sum, one) => sum + one.bytes, 0)
  for (const one of sizes) {
    // The last one is the table of this read.
    if (one.key === last || (count <= TABLES && bytes <= TABLES_BYTES)) return
    if (count > TABLES) {
      tables.delete(one.key)
      count -= 1
    } else {
      one.table.old = new Map()
      one.table.next = new Map()
      one.table.scored = ""
      one.table.scores = new Map()
    }
    bytes -= one.bytes
  }
}

/** Drops what a stopped read left of files that are not in the list now. */
function keepOnly(held: Map<string, unknown>, names: ReadonlySet<string>) {
  for (const name of held.keys()) if (!names.has(name)) held.delete(name)
}

/** The place of the last waiting read: tables are made one after another. */
let lane = Promise.resolve()

export type View = {
  top: string
  gitDir: string
  view: ChangesView
  /** The files of the view, as the list has them. */
  rows: readonly PlaceFile[]
  /** The files past the end of the list. */
  more: number
  /** `HEAD`, and the merge-base for the branch view. */
  from: string
  mergeBase: string | null
  /** With literal pathspecs. */
  git: Git
}

/**
 * The deleted file of the view that the new file `path` came from, or null.
 * A table that fails or takes too long gives null too, and the review then
 * shows two files. It throws only when `signal` ends.
 */
export async function renamedFrom(
  view: View,
  path: string,
  signal: AbortSignal,
): Promise<Renamed | null> {
  if (view.more === 0 && !view.rows.some((row) => row.deleted)) return null
  try {
    return await inLane(signal, async () => {
      const limit = AbortSignal.any([
        signal,
        AbortSignal.timeout(PAIRS_LIMIT_MS),
      ])
      return (await pairsOf(view, limit)).get(path) ?? null
    })
  } catch {
    // The lines that were read stay in the table, so the next read of the
    // view goes on from there.
    signal.throwIfAborted()
    return null
  }
}

/**
 * The rows of a list, where each new row names the deleted row that it came
 * from. It never throws: a list with no such mark is a good list.
 */
export async function withMoves(
  place: Omit<View, "git">,
  gitOf: (signal: AbortSignal) => Git,
  signal: AbortSignal,
): Promise<PlaceFile[]> {
  const rows = [...place.rows]
  const gone = new Set(rows.flatMap((row) => (row.deleted ? [row.path] : [])))
  if (gone.size === 0 || !rows.some((row) => row.new)) return rows
  let moved: ReadonlyMap<string, Moved> = new Map()
  try {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(LIST_LIMIT_MS)])
    const view = { ...place, git: gitOf(limit) }
    moved = await inLane(limit, () => movesOf(view, limit))
  } catch {
    // A pair that comes and goes would move the rows of a review.
    moved = tables.get(tableKey(place))?.moved ?? moved
  }
  // An old path past the end of the list has no row to join.
  return rows.map((row) => {
    const one = row.new ? moved.get(row.path) : undefined
    return one !== undefined && gone.has(one.from)
      ? { ...row, moved: one }
      : row
  })
}

/** Does `work` when the tables before it are made, or throws at the signal. */
async function inLane<T>(
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T> {
  const before = lane
  const done = Promise.withResolvers<void>()
  // A read that gives up keeps its place: the one after it still waits.
  lane = before.then(() => done.promise)
  const ended = Promise.withResolvers<never>()
  const end = () => ended.reject(signal.reason)
  signal.addEventListener("abort", end, { once: true })
  try {
    signal.throwIfAborted()
    await Promise.race([before, ended.promise])
    return await work()
  } finally {
    signal.removeEventListener("abort", end)
    done.resolve()
  }
}

/** Lets the runner answer other requests, once in a few ms of work. */
function breaths(signal: AbortSignal) {
  let since = performance.now()
  return async () => {
    if (performance.now() - since < 4) return
    await pause(signal)
    since = performance.now()
  }
}

/** The commit that the view compares with. */
const oldOf = ({ view, from, mergeBase }: Omit<View, "git">) =>
  view === "branch" ? (mergeBase ?? from) : from

/** With no commit on the branch, both views are the same list. */
const tableKey = (view: Omit<View, "git">) =>
  `${view.top}\0${oldOf(view) === view.from ? "uncommitted" : "branch"}`

function tableOf(view: View): Table {
  const key = tableKey(view)
  const table = tables.get(key) ?? {
    pairs: new Map(),
    counts: new Map(),
    moved: new Map(),
    old: new Map(),
    next: new Map(),
    scored: "",
    scores: new Map(),
  }
  tables.delete(key)
  tables.set(key, table)
  return table
}

/** The pairs of a view as its list names them, with the counts of the diffs. */
async function movesOf(
  view: View,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, Moved>> {
  const table = tableOf(view)
  const pairs = await pairsOf(view, signal)
  const settings = table.listed?.settings ?? new Map<string, string>()
  const name = (path: string, { blob, id }: Pair) =>
    `${blob.id}\0${id}\0${path}`
  const counts = new Map<string, Count>()
  const left: [string, Pair][] = []
  for (const [path, pair] of pairs) {
    const key = name(path, pair)
    const known = table.counts.get(key)
    if (pair.blob.id === pair.id) counts.set(key, { added: 0, removed: 0 })
    else if (known !== undefined) counts.set(key, known)
    else left.push([path, pair])
  }
  // At once, so a read that ends here keeps what it has.
  table.counts = counts
  if (left.length > 0) {
    const breathe = breaths(signal)
    const olds = await blobs(
      view.git,
      new Set(left.map(([, { blob }]) => blob.id)),
    )
    const read = await reader(
      view,
      left.map(([, { next }]) => next),
      settings,
      signal,
    )
    for (const [path, pair] of left) {
      await breathe()
      const before = olds.get(pair.blob.id)
      const after = await read(pair.next)
      // It changed under the read: the next read has it.
      if (before === undefined || after === null) continue
      const count = await countOf(
        before,
        after,
        pair.next.attr,
        settings,
        signal,
      )
      counts.set(name(path, pair), count)
    }
  }
  table.moved = new Map(
    [...pairs].flatMap(([path, pair]): [string, Moved][] => {
      const count = counts.get(name(path, pair))
      return count ? [[path, { from: pair.path, ...count }]] : []
    }),
  )
  return table.moved
}

async function countOf(
  before: Buffer,
  after: Buffer,
  attr: Attributes,
  settings: Map<string, string>,
  signal: AbortSignal,
): Promise<Count> {
  if (binaryDiff(before, after, attr, settings)) return { added: 0, removed: 0 }
  const steps = matchSteps(before, after)
  let step = steps.next()
  while (!step.done) {
    await pause(signal)
    step = steps.next()
  }
  if (step.value === null) return null
  const { old, next, common } = step.value
  return { added: next.length - common, removed: old.length - common }
}

/** Reads new files as git stores them. Null for a file that changed. */
async function reader(
  { top, git }: View,
  files: readonly Came[],
  settings: Map<string, string>,
  signal: AbortSignal,
) {
  // The index copy says which line ends a file with automatic ones keeps.
  const copies = new Set(
    files.flatMap(({ file: { index }, attr, info }) =>
      index && info.size <= LINES_SIZE && automatic(attr, settings)
        ? [index.id]
        : [],
    ),
  )
  const sizes = await blobSizes(git, copies)
  let room = LINES_BUDGET
  const copied = await blobs(
    git,
    new Set([...copies].filter((id) => (room -= sizes.get(id) ?? 0) > 0)),
  )
  return async ({ file, attr, info }: Came): Promise<Buffer | null> => {
    const work = await workFile(
      top,
      file,
      attr,
      info,
      true,
      sizes,
      copied,
      settings,
      git,
      signal,
    )
    return work?.bytes && work.mode !== LINK ? work.bytes : null
  }
}

async function pairsOf(
  view: View,
  signal: AbortSignal,
): Promise<Map<string, Pair>> {
  const table = tableOf(view)
  try {
    return await makePairs(view, table, signal)
  } finally {
    dropTables()
  }
}

async function makePairs(
  view: View,
  table: Table,
  signal: AbortSignal,
): Promise<Map<string, Pair>> {
  const { gone, fresh, settings, key } = await listedOf(view, table, signal)
  const { top } = view

  // --- What is on the disk now ------------------------------------------------
  const left: Gone[] = []
  const came: Came[] = []
  for (let i = 0; i < Math.max(gone.length, fresh.length); i += 64) {
    signal.throwIfAborted()
    const [olds, nexts] = await Promise.all([
      Promise.all(gone.slice(i, i + 64).map(({ file }) => inspect(top, file))),
      Promise.all(fresh.slice(i, i + 64).map(({ file }) => inspect(top, file))),
    ])
    for (const [at, info] of olds.entries()) {
      const one = gone[i + at]
      if (one !== undefined && info === null) left.push(one)
    }
    for (const [at, info] of nexts.entries()) {
      const one = fresh[i + at]
      if (one === undefined || info === null || info === "closed") continue
      if (info.isFile() && info.size > 0) came.push({ ...one, info })
    }
  }
  const now = JSON.stringify([
    key,
    left.map(({ path }) => path),
    came.map(({ path, info }) => [path, stamp(info)]),
  ])
  if (table.key === now) return table.pairs

  const breathe = breaths(signal)
  const pairs = new Map<string, Pair>()
  const known = { old: table.old, next: table.next }
  const used = { old: new Map<string, Lines>(), next: new Map() }
  const nameOf = ({ path, info }: Came) => `${path}\0${stamp(info)}`
  const names = new Set(came.map(nameOf))
  keepOnly(known.old, new Set(left.map(({ blob }) => blob.id)))
  keepOnly(known.next, names)
  keepOnly(table.scores, names)
  const oldSizes = await blobSizes(
    view.git,
    new Set(left.map(({ blob }) => blob.id)),
  )
  const sizeOf = ({ blob }: Gone) => oldSizes.get(blob.id) ?? 0
  const olds = left.filter((one) => sizeOf(one) > 0 && sizeOf(one) <= LIMIT)

  // --- The new files ----------------------------------------------------------
  const sizes = new Set(olds.map(sizeOf))
  const read: { file: Came; id: string; lines: Lines }[] = []
  let room = LINES_BUDGET
  let equalRoom = EQUAL_BUDGET
  if (olds.length > 0) {
    const bytesOf = await reader(view, came, settings, signal)
    for (const one of came.toSorted(
      (a, b) => a.info.size - b.info.size || order(a.path, b.path),
    )) {
      const { size } = one.info
      const small = size <= LINES_SIZE && size <= room
      if (small) room -= size
      else if (sizes.has(size) && size <= equalRoom) equalRoom -= size
      else continue
      const name = nameOf(one)
      let said = known.next.get(name)
      if (said === undefined) {
        await breathe()
        const bytes = await bytesOf(one)
        // It changed under the read: the next table has it.
        if (bytes === null) continue
        said = {
          id: blobId(bytes, view.from),
          lines: small ? linesOf(bytes) : null,
        }
        known.next.set(name, said)
      }
      used.next.set(name, said)
      read.push({ file: one, ...said })
    }
  }

  // --- Equal content ----------------------------------------------------------
  const taken = new Set<string>()
  const byPath = new Map(read.map((one) => [one.file.path, one]))
  const pair = (old: Gone, path: string) => {
    const next = byPath.get(path)
    if (next === undefined || taken.has(old.path) || pairs.has(path)) return
    taken.add(old.path)
    const { file, id } = next
    pairs.set(path, { path: old.path, blob: old.blob, next: file, id })
  }
  const byId = new Map<string, Gone[]>()
  for (const one of olds) {
    const same = byId.get(one.blob.id)
    if (same === undefined) byId.set(one.blob.id, [one])
    else same.push(one)
  }
  const equal: Edge[] = []
  for (const { file, id } of read) {
    for (const old of byId.get(id) ?? []) equal.push(edge(old, file.path, 1))
    await breathe()
  }
  for (const { old, next } of equal.toSorted(better)) pair(old, next)
  await breathe()

  // --- Equal lines ------------------------------------------------------------
  const nexts = read.filter(
    ({ file, lines }) => !pairs.has(file.path) && lines !== null,
  )
  const near: { old: Gone; lines: Uint32Array }[] = []
  if (nexts.length > 0) {
    let oldRoom = LINES_BUDGET
    const wanted = olds
      .filter((one) => !taken.has(one.path) && sizeOf(one) <= LINES_SIZE)
      .toSorted((a, b) => sizeOf(a) - sizeOf(b) || order(a.path, b.path))
      .filter((one) => (oldRoom -= sizeOf(one)) >= 0)
    const missing = [...new Set(wanted.map(({ blob }) => blob.id))].filter(
      (id) => !known.old.has(id),
    )
    for (let at = 0; at < missing.length;) {
      const part = new Set<string>()
      let bytes = 0
      while (
        at < missing.length &&
        (part.size === 0 || bytes < BLOBS_AT_ONCE)
      ) {
        const id = missing[at++] ?? ""
        part.add(id)
        bytes += oldSizes.get(id) ?? 0
      }
      for (const [id, data] of await blobs(view.git, part)) {
        await breathe()
        known.old.set(id, linesOf(data))
      }
    }
    for (const old of wanted) {
      const lines = known.old.get(old.blob.id) ?? null
      used.old.set(old.blob.id, lines)
      if (lines !== null) near.push({ old, lines })
    }
  }
  const equalLines: Edge[] = []
  // The files with no change since a read, also one that ended early, keep
  // their scores.
  const scored = JSON.stringify(near.map(({ old }) => [old.path, old.blob.id]))
  if (table.scored !== scored) table.scores = new Map()
  table.scored = scored
  const { scores } = table
  for (const { file, lines } of nexts) {
    if (lines === null || scores.has(nameOf(file))) continue
    const found: [number, number][] = []
    for (const [at, { lines: before }] of near.entries()) {
      const most = Math.max(before.length, lines.length)
      if (Math.min(before.length, lines.length) * 2 < most) continue
      const both = sharedLines(before, lines)
      if (both * 2 >= most) found.push([at, both / most])
      await breathe()
    }
    scores.set(nameOf(file), found)
  }
  for (const { file } of nexts) {
    for (const [at, score] of scores.get(nameOf(file)) ?? []) {
      const old = near[at]?.old
      if (old !== undefined) equalLines.push(edge(old, file.path, score))
    }
  }
  for (const { old, next } of equalLines.toSorted(better)) pair(old, next)

  table.old = used.old
  table.next = used.next
  table.pairs = pairs
  table.key = now
  return pairs
}

/** The rows that can pair, with what git says of them. */
async function listedOf(
  shown: View,
  table: Table,
  signal: AbortSignal,
): Promise<Listed> {
  const { top, gitDir, view, rows, more, from, mergeBase, git } = shown
  const readable = rows.filter((row) => !row.unsearchable)
  const gone = readable.filter((row) => row.deleted).map((row) => row.path)
  const fresh = readable.filter((row) => row.new).map((row) => row.path)
  const index = await stat(indexPath(top, gitDir), { bigint: true }).catch(
    () => null,
  )
  const key = JSON.stringify([
    oldOf(shown),
    index && [index.ino, index.size, index.mtimeNs, index.ctimeNs].map(String),
    more,
    gone,
    fresh,
  ])
  if (table.listed?.key === key) return table.listed
  const names = [...gone, ...fresh]
  const short =
    more === 0 &&
    names.every(plainName) &&
    names.join("\0").length <= NAMES_BYTES
  const { files, settings } = await listCandidates(
    top,
    gitDir,
    from,
    mergeBase,
    git,
    { rows: new Map() },
    signal,
    short ? names : [],
  )
  const goneSet = new Set(gone)
  const freshSet = new Set(fresh)
  const listed: Omit<Listed, "key"> = { gone: [], fresh: [], settings }
  const news: Candidate[] = []
  const hidden: Gone[] = []
  const rowPaths = new Set(more > 0 ? rows.map((row) => row.path) : [])
  for (const file of files) {
    const { path } = wirePath(file.path)
    const blob = view === "branch" ? file.base : file.head
    if (blob === undefined) {
      if (!freshSet.has(path)) continue
      // A staged file with no later edit reads from the index. Here the disk
      // says what is read and when it changed.
      const { index } = file
      news.push(
        index ? { ...file, index: { ...index, useIndex: false } } : file,
      )
    } else if (goneSet.has(path) && blob.mode.startsWith("100")) {
      listed.gone.push({ path, file, blob })
    } else if (
      more > 0 &&
      !rowPaths.has(path) &&
      !file.index?.useIndex &&
      blob.mode.startsWith("100")
    ) {
      hidden.push({ path, file, blob })
    }
  }
  // Most hidden files are edits, so the look at the disk has an end too.
  for (let at = 0; at < Math.min(hidden.length, HIDDEN_LOOKS); at += 64) {
    const room = PLACE_FILES_CAP - listed.gone.length
    if (room <= 0) break
    signal.throwIfAborted()
    const part = hidden.slice(at, at + 64)
    const infos = await Promise.all(part.map(({ file }) => inspect(top, file)))
    listed.gone.push(...part.filter((_, i) => infos[i] === null).slice(0, room))
  }
  const attrs = await attributes(git, news)
  for (const file of news) {
    const attr = attrs.get(file.path)
    if (attr === undefined) continue
    listed.fresh.push({ path: wirePath(file.path).path, file, attr })
  }
  table.listed = { key, ...listed }
  return table.listed
}

/**
 * A name that git takes as an argument on each system: macOS can change the
 * form of another character, and a quoted name is not the name.
 */
export function plainName(path: string): boolean {
  return /^[ !#-~][ -~]*$/.test(path)
}

/** The id that git gives these bytes. `like` is an id of the repository. */
function blobId(bytes: Buffer, like: string): string {
  return new Bun.CryptoHasher(like.length === 64 ? "sha256" : "sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex")
}

/** The most lines of a file that is compared by its lines. */
const LINES_MOST = 50_000

/**
 * A hash of each line that has a letter or a digit, sorted. Null for a file
 * that is binary, too long, or has no such line.
 */
function linesOf(bytes: Buffer): Lines {
  if (bytes.subarray(0, 8000).includes(0)) return null
  const out: number[] = []
  let hash = 0x811c9dc5
  let counts = false
  for (let at = 0; at <= bytes.length; at++) {
    const byte = bytes[at] ?? 10
    if (byte !== 10) {
      hash = Math.imul(hash ^ byte, 0x01000193)
      counts ||= byte > 127 || isWord(byte)
      continue
    }
    if (counts) out.push(hash >>> 0)
    if (out.length > LINES_MOST) return null
    hash = 0x811c9dc5
    counts = false
  }
  return out.length === 0 ? null : Uint32Array.from(out).toSorted()
}

/** How many lines two files share. Each list is sorted. */
function sharedLines(one: Uint32Array, two: Uint32Array): number {
  let both = 0
  for (let i = 0, n = 0; i < one.length && n < two.length;) {
    const a = one[i] ?? 0
    const b = two[n] ?? 0
    if (a === b) both++
    if (a <= b) i++
    if (b <= a) n++
  }
  return both
}

function isWord(byte: number): boolean {
  const lower = byte | 32
  return (lower >= 97 && lower <= 122) || (byte >= 48 && byte <= 57)
}

type Edge = { old: Gone; next: string; score: number; end: number }

function edge(old: Gone, next: string, score: number): Edge {
  return { old, next, score, end: sameEnd(old.path, next) }
}

/** The equal parts at the end of two paths: 1 for the same file name. */
function sameEnd(a: string, b: string): number {
  const one = a.split("/")
  const two = b.split("/")
  let same = 0
  while (
    same < one.length &&
    same < two.length &&
    one[one.length - 1 - same] === two[two.length - 1 - same]
  )
    same++
  return same
}

const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function better(a: Edge, b: Edge): number {
  return (
    b.score - a.score ||
    b.end - a.end ||
    order(a.old.path, b.old.path) ||
    order(a.next, b.next)
  )
}
