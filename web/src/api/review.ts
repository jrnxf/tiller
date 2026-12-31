// The view model of the review screen (review screen spec, sections 3.2 to
// 3.8): the tree of the files and its order, the state of a file, the viewed
// marks, which files to read again, and the next and the previous file. The
// screen only draws what this file gives. No React and no DOM.
//
// These functions run on each `changes` frame of a list of at most 200
// files, so each one goes over its list once (the tree also sorts it).
import {
  classifyCall,
  commandOf,
  parseHunks,
  splitPath,
  type ChangedFile,
  type ChangesView,
  type Hunks,
  type StoragePort,
  type StreamStep,
  type ThreadChanges,
} from "@jrnxf/tiller/chat/client"

/* ------------------------------------------------------------------
   The answers
------------------------------------------------------------------ */

/** The answer of the runner for one file (review screen spec 3.3). */
export type FileDiff = {
  path: string
  /** The old path of a renamed file. The diff is against that file. */
  from?: string
  state: "text" | "binary" | "too_large" | "unreadable"
  /** The unified diff. Left out for a file with no text diff. */
  diff?: string
  /** A hash of the diff. The viewed mark and the stale check compare it. */
  key: string
  /** The commit that the view compares against: the source of a diff note. */
  commit: string
  /** `HEAD` at the read. */
  head: string
  /** The diff is over the limit and holds only its start. */
  cut?: boolean
}

/**
 * What the review knows of the diff of one file.
 * - undefined: no answer yet.
 * - "gone": the file left the view (404 `file_unknown`).
 * - null: the source has no diff path (any other 404).
 * - failed: why the read failed, in one sentence. `last` is the answer from
 *   before it, which `keepRead` fills: one failed read again takes away no
 *   diff and no viewed mark.
 */
export type FileRead =
  | FileDiff
  | "gone"
  | { failed: string; last?: FileDiff }
  | null
  | undefined

/** The reads of a view, by path. */
export type FileReads = ReadonlyMap<string, FileRead>

/** The last good answer of a read, also of one that failed since. */
function answerOf(read: FileRead): FileDiff | null {
  if (typeof read !== "object" || read === null) return null
  return "failed" in read ? (read.last ?? null) : read
}

/** The last good answer of a read, when its diff has rows. */
export function rowsAnswer(read: FileRead): FileDiff | null {
  const answer = answerOf(read)
  return answer?.state === "text" && hunksOf(answer) !== null ? answer : null
}

/**
 * The read to draw for a file whose last rows stay. `last` is the answer with
 * those rows. They stay until another answer with rows comes, also when a read
 * fails.
 */
export function readOver(read: FileRead, last: FileDiff | null): FileRead {
  if (last === null || rowsAnswer(read) !== null) return read
  return typeof read === "object" && read !== null && "failed" in read
    ? { failed: read.failed, last }
    : last
}

/** The commit that the rows of a file show against, for a note on them. */
export function commitOf(read: FileRead): string | null {
  return answerOf(read)?.commit ?? null
}

// The parsed rows of each answer. An answer is never changed in place, so
// the rows of one object hold, and a frame does not parse a long diff again.
const parsed = new WeakMap<FileDiff, Hunks | null>()

/** The rows of an answer, or null when its diff has none. */
function hunksOf(answer: FileDiff): Hunks | null {
  const known = parsed.get(answer)
  if (known !== undefined) return known
  const rows = (answer.diff ?? "").replace(/\n$/, "").split("\n")
  // The `---` and `+++` lines come before the first changed part.
  const start = rows.findIndex((row) => row.startsWith("@@ "))
  const hunks = start < 0 ? null : parseHunks(rows.slice(start))
  parsed.set(answer, hunks)
  return hunks
}

/**
 * The read to keep after a new one came. An answer that says the same as the
 * last one gives the last object, so the screen does not draw again. With
 * the same `key` and a new `commit`, the rows stay the same object. A failure
 * keeps the last answer.
 */
export function keepRead(previous: FileRead, next: FileRead): FileRead {
  const before = answerOf(previous)
  if (before === null) return next
  if (typeof next === "object" && next !== null && "failed" in next) {
    const failure = { failed: next.failed, last: before }
    return typeof previous === "object" &&
      previous !== null &&
      sameFields(previous, failure)
      ? previous
      : failure
  }
  const after = answerOf(next)
  if (after === null || before.key !== after.key) return next
  if (sameFields(before, after)) return before
  if (before.diff === after.diff) parsed.set(after, hunksOf(before))
  return after
}

/** The content of a file changed between two answers: the "Updated" mark. */
export function wasUpdated(previous: FileRead, next: FileRead): boolean {
  const before = answerOf(previous)
  const after = answerOf(next)
  return before !== null && after !== null && before.key !== after.key
}

/* ------------------------------------------------------------------
   The list
------------------------------------------------------------------ */

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null

function sameFields(a: object, b: object): boolean {
  const left = Object.entries(a)
  const right = new Map<string, unknown>(Object.entries(b))
  return (
    left.length === right.size &&
    left.every(([key, value]) => {
      const other = right.get(key)
      if (value === other) return right.has(key)
      return isObject(value) && isObject(other) && sameFields(value, other)
    })
  )
}

/**
 * The new list, with the objects of the last one where nothing changed: a
 * frame makes each row again. The same list gives the last array, so a memo
 * on the list or on a row holds.
 */
export function keepFiles(
  previous: readonly ReviewFile[],
  next: readonly ReviewFile[],
): readonly ReviewFile[] {
  const known = new Map(previous.map((file) => [file.path, file]))
  const files = next.map((file) => {
    const last = known.get(file.path)
    return last !== undefined && sameFields(last, file) ? last : file
  })
  return files.length === previous.length &&
    files.every((file, at) => file === previous[at])
    ? previous
    : files
}

/**
 * A file of the review. The list has a renamed file as a deleted row and a
 * new row. The review has it as one file, with the old path in `from`.
 */
export type ReviewFile = ChangedFile & { from?: string }

export type Renames = {
  files: readonly ReviewFile[]
  /** The files past the limit of the list. */
  more: number
  /** The new path of each old path that has no row of its own now. */
  moved: ReadonlyMap<string, string>
  /**
   * The reads to draw. A row whose answer names an old path that it does not
   * have waits: that answer is a diff against a file that the row does not
   * show. A row with a late answer waits too.
   */
  reads: FileReads
  /**
   * The files to read again, because their answers do not agree, each with a
   * stamp of those answers. The same stamp after a read asks no more.
   */
  claims: ReadonlyMap<string, string>
}

/**
 * The answer says that the path has no change, and the list names it as the
 * new path of a pair. The agent moved the file on after the list came, so the
 * answer is late: the next list has the path of now.
 */
function isLate(file: ChangedFile, read: FileRead): boolean {
  if (file.moved === undefined) return false
  if (read === "gone") return true
  const answer = answerOf(read)
  return (
    answer?.state === "text" &&
    answer.from === undefined &&
    hunksOf(answer) === null
  )
}

/** The old path of a file, by its answer, or by the list before one comes. */
type Claim = { path: string; from?: string; answer: FileDiff | null }

const NONE: ReadonlySet<string> = new Set()
const NO_PATHS: ReadonlyMap<string, string> = new Map()

/**
 * The files of a list with each renamed file as one. The list names the pairs
 * that the runner found in time, so they show as one row before any diff
 * comes. Then the answer of the new file rules: it can tell of a pair that
 * the list does not have, and the two rows come back when it has no `from`.
 * The counts of a renamed file are those of its diff.
 *
 * An answer is as old as its read. So two answers can name one old path,
 * when a better match came after the first one. The runner gives an old path
 * to one file only, so one of them is wrong. The first file keeps the pair
 * for now, and each of them reads again. An answer whose last read failed is
 * the older one, so it gives way.
 */
export function pairRenames(
  list: { files: readonly ChangedFile[]; more: number },
  answers: FileReads,
): Renames {
  const late = list.files.filter((file) => isLate(file, answers.get(file.path)))
  const reads: FileReads =
    late.length === 0
      ? answers
      : new Map(
          [...answers].filter(
            ([path]) => !late.some((one) => one.path === path),
          ),
        )
  const rows = new Map(list.files.map((file) => [file.path, file]))
  const moved = new Map<string, string>()
  const claimOf = (file: ChangedFile): Claim => {
    const answer = answerOf(reads.get(file.path))
    const from = answer === null ? file.moved?.from : answer.from
    return { path: file.path, from, answer }
  }
  /** The files that name an old path, by that path. */
  const named = new Map<string, Claim[]>()
  for (const file of list.files) {
    const claim = claimOf(file)
    if (claim.from === undefined) continue
    named.set(claim.from, [...(named.get(claim.from) ?? []), claim])
  }
  const refused = new Set<string>()
  let { more } = list
  const paired = list.files.map((file): ReviewFile => {
    const { from, answer } = claimOf(file)
    if (from === undefined) return file
    // The list is newer than the answer: the old path is a file again. A
    // list over its limit can hold the old path past its end.
    const old = rows.get(from)
    const free = old === undefined ? more > 0 : old.isDeleted
    const rivals = named.get(from) ?? []
    // The list is newer than each answer, and names an old path one time.
    const first =
      rivals.find((one) => one.answer === null) ??
      rivals.find((one) => reads.get(one.path) === one.answer) ??
      rivals[0]
    if (!file.isNew || first?.path !== file.path || !free) {
      refused.add(file.path)
      return file
    }
    if (old === undefined) more -= 1
    moved.set(from, file.path)
    const { moved: said, ...row } = file
    const counts =
      answer === null ? said : answer.state === "text" ? hunksOf(answer) : null
    return {
      ...row,
      from,
      isNew: false,
      added: counts?.added ?? 0,
      removed: counts?.removed ?? 0,
      uncounted: answer?.cut === true || answer?.state === "too_large",
    }
  })
  const files =
    moved.size === 0
      ? list.files
      : paired.filter((file) => !moved.has(file.path))
  if (refused.size === 0) return { files, more, moved, reads, claims: NO_PATHS }
  const drawn = new Map(reads)
  for (const path of refused) {
    const read = reads.get(path)
    if (typeof read === "object" && read !== null && "failed" in read)
      drawn.set(path, { failed: read.failed })
    else drawn.delete(path)
  }
  const claims = new Map<string, string>()
  for (const [from, rivals] of named) {
    if (!rivals.some(({ path }) => refused.has(path))) continue
    const stamp = JSON.stringify([
      from,
      rivals.map(({ path, answer }) => [path, answer?.key]),
    ])
    for (const { path } of rivals) claims.set(path, stamp)
  }
  return { files, more, moved, reads: drawn, claims }
}

/**
 * The old path of each new path that a pair had, with the pairs of now. A file
 * that the agent renames two times leaves its middle path, and this says where
 * that path came from.
 */
export function keepOrigins(
  known: ReadonlyMap<string, string>,
  moved: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const fresh = [...moved].filter(([from, path]) => known.get(path) !== from)
  if (fresh.length === 0) return known
  return new Map([
    ...known,
    ...fresh.map(([from, path]) => [path, from] as const),
  ])
}

/**
 * The path that stands for a path now: the new one of a renamed file. A path
 * with no row of its own goes on with the file that it came from.
 */
export function pathNow(
  path: string,
  { files, moved }: Pick<Renames, "files" | "moved">,
  origins: ReadonlyMap<string, string>,
): string {
  const next = moved.get(path)
  if (next !== undefined) return next
  const from = origins.get(path)
  if (from === undefined) return path
  const has = (one: string) => files.some((file) => file.path === one)
  if (has(path)) return path
  return moved.get(from) ?? (has(from) ? from : path)
}

/** The box of a file on the page. A rename changes the path, not the box. */
export type FileBoxState = {
  id: number
  /** The answer with the rows that the box shows, or null with no rows. */
  rows: FileDiff | null
}

/** The boxes, by path. A path that left the list keeps its box. */
export type FileBoxes = ReadonlyMap<string, FileBoxState>

/**
 * The boxes for the files of now. A renamed file takes the box of its old
 * path, so the rows, the focus and a selection stay. A new file at the old
 * path gets another box. The rows of a box stay until its file has an answer
 * to draw: it has none just after a rename began or ended.
 *
 * The two paths of a pair can each have a box: the agent wrote the new file
 * some time before it deleted the old one. The box of the owner stays then,
 * and else the old one, when it has rows.
 */
export function keepBoxes(
  known: FileBoxes,
  {
    files,
    at,
    mine,
    reads,
  }: {
    files: readonly ReviewFile[]
    /** The path that stands for a path now. */
    at: (path: string) => string
    /** The file that the owner writes a note on, or else reads. */
    mine: string | null
    reads: FileReads
  },
): FileBoxes {
  const listed = new Set(files.map(({ path }) => path))
  const next = new Map(known)
  let changed = false
  // The boxes of the old paths go first, so no file takes one of them twice.
  for (const [path, box] of known) {
    if (listed.has(path)) continue
    const to = at(path)
    const other = next.get(to)
    const goes =
      other === undefined || mine === path || (mine !== to && box.rows !== null)
    if (to !== path && listed.has(to) && goes) {
      next.delete(path)
      next.set(to, { id: box.id, rows: box.rows ?? other?.rows ?? null })
      changed = true
    } else if (box.rows !== null) {
      // Its rows are those of a change that is not there now.
      next.set(path, { id: box.id, rows: null })
      changed = true
    }
  }
  // Also past the id of a box that went in this step: React would give its
  // state to another file.
  let free = Math.max(-1, ...[...known.values()].map(({ id }) => id)) + 1
  for (const { path } of files) {
    const box = next.get(path)
    const read = reads.get(path)
    const waits =
      read === undefined ||
      (typeof read === "object" && read !== null && answerOf(read) === null)
    const rows = rowsAnswer(read) ?? (waits ? (box?.rows ?? null) : null)
    if (box !== undefined && box.rows === rows) continue
    next.set(path, { id: box?.id ?? free++, rows })
    changed = true
  }
  return changed ? next : known
}

/** The reads to draw: a file with no answer yet shows the rows of its box. */
export function readsOfBoxes(reads: FileReads, boxes: FileBoxes): FileReads {
  const kept = [...boxes].flatMap(([path, { rows }]) => {
    const read = reads.get(path)
    return rows === null || rowsAnswer(read) === rows
      ? []
      : [[path, readOver(read, rows)] as const]
  })
  return kept.length === 0 ? reads : new Map([...reads, ...kept])
}

/**
 * The new files that can be renamed ones, each with a stamp. The review reads
 * them all, also far from the view, so the pairs do not come one by one in a
 * scroll. It reads one again when its stamp changes: its own lines, its pair
 * in the list, or the deleted files, are others now.
 */
export function maybeRenamed(list: {
  files: readonly ChangedFile[]
  more: number
}): ReadonlyMap<string, string> {
  const gone = list.files.filter((file) => file.isDeleted)
  if (list.more === 0 && gone.length === 0) return NO_PATHS
  let hash = list.more
  for (const letter of gone.map((file) => file.path).join("\n"))
    hash = (Math.imul(hash, 31) + (letter.codePointAt(0) ?? 0)) | 0
  return new Map(
    list.files
      .filter((file) => file.isNew)
      .map((file) => [
        file.path,
        `${file.added} ${hash} ${file.moved?.from ?? ""}`,
      ]),
  )
}

/** The files that the rail and the scroll show. */
export function shownFiles(
  files: readonly ReviewFile[],
  {
    filter,
    hidden,
  }: {
    /** The text of the filter field. */
    filter: string
    /** The viewed files, when "Hide viewed" is on. */
    hidden?: ReadonlySet<string>
  },
): readonly ReviewFile[] {
  const words = filter.trim().toLowerCase()
  const shown = files.filter(
    (file) =>
      hidden?.has(file.path) !== true &&
      (file.path.toLowerCase().includes(words) ||
        file.from?.toLowerCase().includes(words) === true),
  )
  return shown.length === files.length ? files : shown
}

/* ------------------------------------------------------------------
   The tree and the order
------------------------------------------------------------------ */

export type ReviewFolder = {
  kind: "folder"
  /**
   * The id of the row. It names the kind, because a deleted file `a` and a
   * new file `a/b.ts` give a file and a folder with one path.
   */
  id: string
  path: string
  /** `src`, or `src/api` for a folder that joined its one child folder. */
  name: string
  children: readonly ReviewNode[]
}

export type ReviewNode =
  | ReviewFolder
  | { kind: "file"; id: string; name: string; file: ReviewFile }

type Branch = {
  folders: Map<string, Branch>
  files: { name: string; file: ReviewFile }[]
}

const names = new Intl.Collator("en", { numeric: true })

// Two names that the collator takes as equal still have one order.
function byName(a: string, b: string): number {
  return names.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)
}

/**
 * The files as a tree: folders first, then files, each by name. The folders
 * sort by their own name, before a folder joins its child, so a filter never
 * changes the order of the files that stay.
 */
export function reviewTree(
  files: readonly ReviewFile[],
): readonly ReviewNode[] {
  const root: Branch = { folders: new Map(), files: [] }
  for (const file of files) {
    // A quoted name is one piece: its quotes wrap the folder too.
    const { name, folder } = file.unreadable
      ? { name: file.path, folder: "" }
      : splitPath(file.path)
    let at = root
    for (const part of folder === "" ? [] : folder.split("/")) {
      let next = at.folders.get(part)
      if (next === undefined) {
        next = { folders: new Map(), files: [] }
        at.folders.set(part, next)
      }
      at = next
    }
    at.files.push({ name, file })
  }
  return nodesOf(root, "")
}

function nodesOf(branch: Branch, above: string): readonly ReviewNode[] {
  const folders = [...branch.folders]
    .toSorted(([a], [b]) => byName(a, b))
    .map(([first, child]): ReviewNode => {
      let name = first
      let at = child
      let [only] = at.folders
      while (
        only !== undefined &&
        at.folders.size === 1 &&
        at.files.length === 0
      ) {
        name = `${name}/${only[0]}`
        at = only[1]
        ;[only] = at.folders
      }
      const path = `${above}${name}`
      return {
        kind: "folder",
        id: `folder:${path}`,
        path,
        name,
        children: nodesOf(at, `${path}/`),
      }
    })
  const files = branch.files
    .toSorted((a, b) => byName(a.name, b.name))
    .map((one): ReviewNode => ({
      kind: "file",
      id: `file:${one.file.path}`,
      ...one,
    }))
  return [...folders, ...files]
}

/** The files in the order of the tree: the scroll, `j` and `k` follow it. */
export function reviewOrder(tree: readonly ReviewNode[]): ReviewFile[] {
  const order: ReviewFile[] = []
  const walk = (nodes: readonly ReviewNode[]) => {
    for (const node of nodes) {
      if (node.kind === "file") order.push(node.file)
      else walk(node.children)
    }
  }
  walk(tree)
  return order
}

/* ------------------------------------------------------------------
   The next and the previous file
------------------------------------------------------------------ */

/**
 * The file that `j` (`by: 1`) or `k` (`by: -1`) goes to, or null at the end.
 * `order` is the order of the whole list, so a file that the filter or "Hide
 * viewed" just took away still has its place. `shown` holds the files that
 * the screen shows. A key passes over a file in `folded`. The phone shows
 * one file at a time, so it gives no `folded`.
 */
export function stepFile({
  order,
  shown,
  folded,
  from,
  by,
}: {
  order: readonly ChangedFile[]
  shown: readonly ChangedFile[]
  folded?: ReadonlySet<string>
  from: string
  by: 1 | -1
}): string | null {
  const start = order.findIndex((file) => file.path === from)
  if (start < 0) return null
  const stops = new Set(shown.map((file) => file.path))
  for (let at = start + by; ; at += by) {
    const path = order[at]?.path
    if (path === undefined) return null
    if (stops.has(path) && folded?.has(path) !== true) return path
  }
}

/**
 * The file to stay at after the list changed: the same file, or the nearest
 * one of the old order that stays. The next file wins over the previous one
 * at the same distance. A file that the old order lacks (an old link) gives
 * the first file. Null for an empty list.
 */
export function nearestFile(
  before: readonly ChangedFile[],
  after: readonly ChangedFile[],
  current: string,
): string | null {
  const stays = new Set(after.map((file) => file.path))
  if (stays.has(current)) return current
  const start = before.findIndex((file) => file.path === current)
  if (start >= 0) {
    for (let far = 1; far < before.length; far += 1) {
      const near = [before[start + far], before[start - far]].find(
        (file) => file !== undefined && stays.has(file.path),
      )
      if (near !== undefined) return near.path
    }
  }
  return after[0]?.path ?? null
}

/* ------------------------------------------------------------------
   The state of a file
------------------------------------------------------------------ */

/** What the box of a file shows (review screen spec 3.4). */
export type FileContent =
  /**
   * No answer yet: `bars` is the count of skeleton lines, and `rows` is the
   * likely height of the diff in each layout, so the box holds its place.
   * No rows: one sentence is more likely than a diff.
   */
  | {
      kind: "waiting"
      bars: number
      rows: { unified: number; split: number }
    }
  /** `last`: what the last good answer shows, under the reason. */
  | { kind: "failed"; reason: string; last: FileContent | null }
  /** `cut`: the rows are only the start of the diff. */
  | { kind: "text"; hunks: Hunks; cut: boolean }
  /** A change with no line, such as an empty new file or a new mode. */
  | { kind: "no_lines" }
  /** A renamed file with the content of the old one. */
  | { kind: "moved" }
  | { kind: "binary" }
  | { kind: "too_large" }
  /** `why`: the closed folder, or the file itself. */
  | { kind: "unreadable"; why: "folder" | "file" }
  /** The file has no change now. It leaves the page at the next list. */
  | { kind: "gone" }
  /** The source serves no diffs. */
  | { kind: "no_source" }

const MOST_BARS = 40
/** The rows round one change: 3 lines before it and 3 after it. */
const CONTEXT_ROWS = 6

/**
 * The content of a file, from its row and its read. An answer wins over the
 * row, which can be older. A row with `uncounted` waits for its answer: the
 * mark also stands for a file that the runner had no time to count, and only
 * the answer says which files are too large. A row with `unreadable` waits
 * too: the mark is for its quoted name, and the runner still has its diff.
 */
export function fileContent(file: ReviewFile, read: FileRead): FileContent {
  if (read === null) return { kind: "no_source" }
  if (read === "gone") return { kind: "gone" }
  if (read !== undefined && "failed" in read)
    return {
      kind: "failed",
      reason: read.failed,
      last: read.last === undefined ? null : fileContent(file, read.last),
    }
  if (read === undefined) {
    if (file.unsearchable) return unreadable(file)
    if (file.binary) return { kind: "binary" }
    const { added, removed } = file
    const whole = file.isNew || file.isDeleted || added + removed === 0
    const round = whole ? 0 : CONTEXT_ROWS
    const unified = added + removed + round
    const split = Math.max(added, removed) + round
    return {
      kind: "waiting",
      bars: Math.min(MOST_BARS, Math.max(1, unified)),
      rows: { unified, split },
    }
  }
  if (read.state === "unreadable") return unreadable(file)
  if (read.state !== "text") return { kind: read.state }
  const hunks = hunksOf(read)
  if (hunks === null)
    return { kind: read.from === undefined ? "no_lines" : "moved" }
  return { kind: "text", hunks, cut: read.cut === true || hunks.cut }
}

/**
 * The box has rows to show, or a diff on its way. With none, a sentence
 * stands for the diff: there is nothing to fold away behind "Show diff". So
 * a deleted file whose first read failed is open, and its "Try again" reads.
 */
export function hasRows(content: FileContent): boolean {
  if (content.kind === "failed")
    return content.last !== null && hasRows(content.last)
  return content.kind === "waiting" || content.kind === "text"
}

function unreadable(file: ChangedFile): FileContent {
  return { kind: "unreadable", why: file.unsearchable ? "folder" : "file" }
}

/** A diff with more changed lines than this starts folded. */
export const FOLD_LINES = 2000

const GENERATED =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|packages\.lock\.json|pnpm-lock\.yaml|go\.sum|Package\.resolved|[^/]+\.(?:lock|lockb|lockfile)|[^/]+\.min\.(?:js|mjs|cjs|css)|[^/]+\.(?:js|mjs|cjs|css)\.map)$/

/** A lock file or a minified file, by its name. */
export function isGenerated(path: string): boolean {
  return GENERATED.test(path)
}

/**
 * Whether a file starts folded. This can turn true later, when the agent
 * adds lines to a file that the owner reads. So the screen keeps the first
 * value for each file, from its first answer, and does not ask again. Only
 * the fold control and the viewed mark change the fold after that.
 */
export function startsFolded(
  file: ChangedFile,
  read: FileRead,
  viewed: boolean,
): boolean {
  if (viewed || file.isDeleted || isGenerated(file.path)) return true
  if (file.added + file.removed > FOLD_LINES) return true
  // The row of an uncounted file has no counts, and its answer can.
  const answer = answerOf(read)
  const hunks = answer?.state === "text" ? hunksOf(answer) : null
  return hunks !== null && hunks.added + hunks.removed > FOLD_LINES
}

/* ------------------------------------------------------------------
   The viewed marks
------------------------------------------------------------------ */

/** The `key` of the diff that the owner marked as viewed, by path. */
export type ViewedMarks = ReadonlyMap<string, string>

/** A file is viewed only while its last answer has the `key` of its mark. */
export function isViewed(
  marks: ViewedMarks,
  path: string,
  read: FileRead,
): boolean {
  const key = answerOf(read)?.key
  return key !== undefined && marks.get(path) === key
}

/** The viewed files of a list, for "n of m viewed" and "Hide viewed". */
export function viewedFiles(
  files: readonly ChangedFile[],
  marks: ViewedMarks,
  reads: FileReads,
): ReadonlySet<string> {
  return new Set(
    files
      .map((file) => file.path)
      .filter((path) => isViewed(marks, path, reads.get(path))),
  )
}

/**
 * The marks after the owner marks a file or takes its mark off. A file with
 * no answer has no `key`, so it takes no mark.
 */
export function markViewed(
  marks: ViewedMarks,
  path: string,
  read: FileRead,
  viewed: boolean,
): ViewedMarks {
  const key = viewed ? answerOf(read)?.key : undefined
  if (viewed && key === undefined) return marks
  if (marks.get(path) === key) return marks
  const next = new Map(marks)
  if (key === undefined) next.delete(path)
  else next.set(path, key)
  return next
}

/**
 * The marks without those of files that left the view. `list` is a list that
 * the runner read, not the empty one that stands in for it. A list with
 * `more` does not name each file, so it drops no mark.
 */
export function pruneMarks(
  marks: ViewedMarks,
  list: ThreadChanges,
): ViewedMarks {
  if (list.more > 0) return marks
  const paths = new Set(list.files.map((file) => file.path))
  const kept = new Map([...marks].filter(([path]) => paths.has(path)))
  return kept.size === marks.size ? marks : kept
}

const marksKey = (thread: string, view: ChangesView) =>
  `review-viewed:${view}:${thread}`

/** The marks of a thread and a view. A store that fails gives no marks. */
export function loadMarks(
  store: StoragePort,
  thread: string,
  view: ChangesView,
): ViewedMarks {
  try {
    const held: unknown = JSON.parse(store.get(marksKey(thread, view)) ?? "[]")
    return new Map(Array.isArray(held) ? held.filter(isMark) : [])
  } catch {
    return new Map()
  }
}

function isMark(row: unknown): row is [string, string] {
  return (
    Array.isArray(row) &&
    row.length === 2 &&
    row.every((part) => typeof part === "string")
  )
}

/** Keeps the marks. A store that fails leaves them in the memory of the page. */
export function saveMarks(
  store: StoragePort,
  thread: string,
  view: ChangesView,
  marks: ViewedMarks,
): void {
  try {
    store.set(marksKey(thread, view), JSON.stringify([...marks]))
  } catch {
    // Blocked or full storage: the marks hold until the page closes.
  }
}

/* ------------------------------------------------------------------
   The files to read again
------------------------------------------------------------------ */

/** What can change a diff that the review shows (review screen spec 3.5). */
export type ReviewEvent =
  | {
      kind: "list"
      before: readonly ChangedFile[]
      after: readonly ChangedFile[]
    }
  /** The end of a tool step. */
  | { kind: "step"; step: StreamStep }
  | { kind: "turn_end" }
  | { kind: "focus" }
  | { kind: "refresh" }

/**
 * The files to read again after an event. `held` names the files that have a
 * read, also those that the owner scrolled away from: their diffs are old
 * too when they come back.
 *
 * A new list marks each held file that it still has, and not only the rows
 * that changed: an edit that keeps the counts of a file changes no row.
 */
export function staleFiles(
  event: ReviewEvent,
  held: ReadonlySet<string>,
): ReadonlySet<string> {
  if (event.kind === "list") {
    if (keepFiles(event.before, event.after) === event.before) return NONE
    return new Set(
      event.after.map((file) => file.path).filter((path) => held.has(path)),
    )
  }
  if (event.kind !== "step") return held
  const written = writtenPaths(event.step)
  // A long script has many words. Only a word that ends in the name of a
  // held file can name it.
  const named = new Set([...held].map(lastPart))
  const near = written.filter((one) => named.has(lastPart(one)))
  if (near.length === 0) return NONE
  return new Set(
    [...held].filter((path) => near.some((one) => samePath(path, one))),
  )
}

const lastPart = (path: string) => path.slice(path.lastIndexOf("/") + 1)

/**
 * The paths that a step can have written, as the call names them. One read
 * too many costs little, and the same `key` changes nothing. So a command
 * that is no plain read counts with each word that it holds.
 */
function writtenPaths(step: StreamStep): string[] {
  if (step.kind !== "tool") return []
  if (step.toolName === "Bash") {
    const command = commandOf(step.input)
    return isPlainRead(command)
      ? []
      : command.split(/[\s"'`\\=(){}[\];|&<>,:]+/).filter(Boolean)
  }
  const { kind, paths } = classifyCall(step, null)
  if (kind !== "edit" && kind !== "other") return []
  // Codex names the files of one edit in `changes`, and an ACP agent can
  // name the file of a call that `classifyCall` does not know.
  const { file_path: file, changes } = step.input ?? {}
  const more = Array.isArray(changes)
    ? changes.map((change) =>
        typeof change === "object" && change !== null && "path" in change
          ? change.path
          : null,
      )
    : []
  return [...paths, file, ...more].filter(
    (path): path is string => typeof path === "string" && path !== "",
  )
}

// The commands that write no file, whatever their options.
const READERS = new Set(
  "cat cd cut diff echo file grep head jq ls nl pwd stat tail true wc which".split(
    " ",
  ),
)
const GIT_READ = /^git (?:blame|diff|grep|log|ls-files|show|status)(?: |$)/

/**
 * Whether each part of each line of a command only reads. A command with
 * something that this check does not follow (a substitution, an escape, a
 * comment, a redirect to a file) is no plain read.
 */
function isPlainRead(command: string): boolean {
  if (/[`\\#]|[$<>]\(/.test(command)) return false
  const bare = command
    // A quoted word stays when it is plain, so `"-delete"` still shows.
    .replace(/'([^']*)'|"([^"]*)"/g, (_, one?: string, two?: string) => {
      const text = one ?? two ?? ""
      return /^[\w,$./-]+$/.test(text) ? text : '""'
    })
    .replace(/\d?>&\d|[\d&]?>\s*\/dev\/null(?!\S)/g, "")
  if (/[<>'(){}]/.test(bare)) return false
  return bare
    .split(/[\n;&|]+/)
    .map((part) => part.trim().replace(/\s+/g, " "))
    .filter((part) => part !== "")
    .every(readsOnly)
}

function readsOnly(part: string): boolean {
  const [word = ""] = part.split(" ")
  if (READERS.has(word)) return true
  if (word === "git") return GIT_READ.test(part) && !part.includes(" --output")
  // `sed -n 1,40p a.ts`: another script of sed can write a file.
  if (word === "sed") return /^sed -n [\d,$p]+(?: [^\s-]\S*)*$/.test(part)
  if (word === "find") return !/ -(?:delete|exec|ok|fprint|fls)/.test(part)
  if (word === "rg") return !part.includes(" --pre")
  return word === "sort" && !/ -(?:\w*o|-o)/.test(part)
}

/**
 * Whether a call that names `written` can mean the file `path` of the list.
 * `path` starts at the root of the work tree. A call can name the file from
 * the root of the disk, or from a folder inside the work tree.
 */
function samePath(path: string, written: string): boolean {
  const name = written.replace(/^(?:\.{1,2}\/)+/, "")
  return name === path || name.endsWith(`/${path}`) || path.endsWith(`/${name}`)
}
