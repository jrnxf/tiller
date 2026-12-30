// The view model of the review screen (review screen spec, sections 3.2 to
// 3.8): the tree of the files and its order, the state of a file, the viewed
// marks, which files to read again, and the next and the previous file. The
// screen only draws what this file gives. No React and no DOM.
//
// These functions run on each `changes` frame of a list of at most 200
// files, so each one goes over its list once (the tree also sorts it).
import {
  classifyCall,
  parseHunks,
  splitPath,
  type ChangedFile,
  type ChangesView,
  type Hunks,
  type StoragePort,
  type StreamStep,
} from "@jrnxf/tiller/chat/client"

/* ------------------------------------------------------------------
   The answers
------------------------------------------------------------------ */

/** The answer of the runner for one file (review screen spec 3.3). */
export type FileDiff = {
  path: string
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
 * - failed: why the read failed, in one sentence.
 */
export type FileRead = FileDiff | "gone" | { failed: string } | null | undefined

/** The reads of a view, by path. */
export type FileReads = ReadonlyMap<string, FileRead>

function answerOf(read: FileRead): FileDiff | null {
  return typeof read === "object" && read !== null && "key" in read
    ? read
    : null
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
 * the same `key` and a new `commit`, the rows stay the same object.
 */
export function keepRead(previous: FileRead, next: FileRead): FileRead {
  const before = answerOf(previous)
  const after = answerOf(next)
  if (before === null || after === null || before.key !== after.key) return next
  if (sameFields(before, after)) return previous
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

function sameFields(a: object, b: object): boolean {
  const left = Object.entries(a)
  const right = new Map<string, unknown>(Object.entries(b))
  return (
    left.length === right.size &&
    left.every(([key, value]) => right.has(key) && right.get(key) === value)
  )
}

/**
 * The new list, with the objects of the last one where nothing changed: a
 * frame makes each row again. The same list gives the last array, so a memo
 * on the list or on a row holds.
 */
export function keepFiles(
  previous: readonly ChangedFile[],
  next: readonly ChangedFile[],
): readonly ChangedFile[] {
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

/** The files that the rail and the scroll show. */
export function shownFiles(
  files: readonly ChangedFile[],
  {
    filter,
    hidden,
  }: {
    /** The text of the filter field. */
    filter: string
    /** The viewed files, when "Hide viewed" is on. */
    hidden?: ReadonlySet<string>
  },
): readonly ChangedFile[] {
  const words = filter.trim().toLowerCase()
  const shown = files.filter(
    (file) =>
      hidden?.has(file.path) !== true &&
      file.path.toLowerCase().includes(words),
  )
  return shown.length === files.length ? files : shown
}

/* ------------------------------------------------------------------
   The tree and the order
------------------------------------------------------------------ */

export type ReviewFolder = {
  kind: "folder"
  /** The path of the folder: the id of its row. */
  path: string
  /** `src`, or `src/api` for a folder that joined its one child folder. */
  name: string
  children: readonly ReviewNode[]
}

export type ReviewNode =
  | ReviewFolder
  | { kind: "file"; name: string; file: ChangedFile }

type Branch = {
  folders: Map<string, Branch>
  files: { name: string; file: ChangedFile }[]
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
  files: readonly ChangedFile[],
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
      return { kind: "folder", path, name, children: nodesOf(at, `${path}/`) }
    })
  const files = branch.files
    .toSorted((a, b) => byName(a.name, b.name))
    .map((one): ReviewNode => ({ kind: "file", ...one }))
  return [...folders, ...files]
}

/** The files in the order of the tree: the scroll, `j` and `k` follow it. */
export function reviewOrder(tree: readonly ReviewNode[]): ChangedFile[] {
  const order: ChangedFile[] = []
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
  /** No answer yet: `bars` is the count of skeleton lines. */
  | { kind: "waiting"; bars: number }
  | { kind: "failed"; reason: string }
  /** `cut`: the rows are only the start of the diff. */
  | { kind: "text"; hunks: Hunks; cut: boolean }
  /** A change with no line, such as an empty new file or a new mode. */
  | { kind: "no_lines" }
  | { kind: "binary" }
  | { kind: "too_large" }
  /** `why`: the quoted name, the closed folder, or the file itself. */
  | { kind: "unreadable"; why: "name" | "folder" | "file" }
  /** The file has no change now. It leaves the page at the next list. */
  | { kind: "gone" }
  /** The source serves no diffs. */
  | { kind: "no_source" }

const MOST_BARS = 40

/**
 * The content of a file, from its row and its read. An answer wins over the
 * row, which can be older. A row with `uncounted` waits for its answer: the
 * mark also stands for a file that the runner had no time to count, and only
 * the answer says which files are too large.
 */
export function fileContent(file: ChangedFile, read: FileRead): FileContent {
  if (read === null) return { kind: "no_source" }
  if (read === "gone") return { kind: "gone" }
  if (read !== undefined && "failed" in read)
    return { kind: "failed", reason: read.failed }
  if (read === undefined) {
    if (file.unreadable || file.unsearchable) return unreadable(file)
    if (file.binary) return { kind: "binary" }
    const bars = Math.min(MOST_BARS, Math.max(1, file.added + file.removed))
    return { kind: "waiting", bars }
  }
  if (read.state === "unreadable") return unreadable(file)
  if (read.state !== "text") return { kind: read.state }
  const hunks = hunksOf(read)
  if (hunks === null) return { kind: "no_lines" }
  return { kind: "text", hunks, cut: read.cut === true || hunks.cut }
}

function unreadable(file: ChangedFile): FileContent {
  const why = file.unsearchable ? "folder" : file.unreadable ? "name" : "file"
  return { kind: "unreadable", why }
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
 * Whether a file starts folded. The fold control of the owner wins over it,
 * and the screen keeps that choice.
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

const NONE: ReadonlySet<string> = new Set()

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
  if (written.length === 0) return NONE
  return new Set(
    [...held].filter((path) => written.some((one) => samePath(path, one))),
  )
}

/**
 * The paths that a step can have written, as the call names them. A command
 * that is no plain read counts with each path it names, as `oxfmt a.ts`
 * does: one read too many costs little, and the same `key` changes nothing.
 */
function writtenPaths(step: StreamStep): string[] {
  if (step.kind !== "tool") return []
  const { kind, paths } = classifyCall(step, null)
  if (
    kind !== "edit" &&
    kind !== "delete" &&
    kind !== "run" &&
    kind !== "other"
  )
    return []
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

/**
 * Whether a call that names `written` can mean the file `path` of the list.
 * `path` starts at the root of the work tree. A call can name the file from
 * the root of the disk, or from a folder inside the work tree.
 */
function samePath(path: string, written: string): boolean {
  const name = written.replace(/^(?:\.{1,2}\/)+/, "")
  return name === path || name.endsWith(`/${path}`) || path.endsWith(`/${name}`)
}
